import { useEffect, useRef, useState } from "react";
import { apiRequest } from "../api";

/**
 * Automatically captures discrete, complete WebM speech clips while a call is CONNECTED
 * and dual consent is GRANTED, gating on RMS speech energy so silence is not uploaded,
 * and sending each speech turn exclusively to Sarvam AI via the portal's audio-turn route.
 */
export function useAutoSpeechCapture({
  enabled,
  visitId,
  role,
  targetLanguage,
  sharedStream,
  isMuted,
  onTurnProcessed,
  onError,
}) {
  const [isListening, setIsListening] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [speechLevel, setSpeechLevel] = useState(0);

  const onTurnRef = useRef(onTurnProcessed);
  const onErrorRef = useRef(onError);
  const targetLangRef = useRef(targetLanguage);
  const isMutedRef = useRef(isMuted);

  onTurnRef.current = onTurnProcessed;
  onErrorRef.current = onError;
  targetLangRef.current = targetLanguage;
  isMutedRef.current = isMuted;

  useEffect(() => {
    if (!enabled || !visitId) {
      setIsListening(false);
      setSpeechLevel(0);
      return;
    }

    let cancelled = false;
    let ownsStream = false;
    let captureStream = null;
    let audioCtx = null;
    let analyser = null;
    let rafId = null;
    let activeRecorder = null;
    let cycleTimer = null;
    let uploadChain = Promise.resolve();
    let pendingUploads = 0;

    const endpoint =
      role === "doctor"
        ? `/api/visits/${visitId}/audio-turn`
        : `/api/patient-portal/visits/${visitId}/audio-turn`;

    async function startLoop() {
      try {
        if (sharedStream && sharedStream.getAudioTracks().length > 0) {
          const clonedTrack = sharedStream.getAudioTracks()[0].clone();
          captureStream = new MediaStream([clonedTrack]);
          ownsStream = true;
        } else {
          captureStream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            video: false,
          });
          ownsStream = true;
        }

        if (cancelled) {
          captureStream.getTracks().forEach((t) => t.stop());
          return;
        }

        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (AudioContextClass) {
          audioCtx = new AudioContextClass();
          const source = audioCtx.createMediaStreamSource(captureStream);
          analyser = audioCtx.createAnalyser();
          analyser.fftSize = 512;
          source.connect(analyser);
        }

        setIsListening(true);

        const recordOneTurn = () => {
          if (cancelled || !captureStream) return;

          const preferredMime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
            ? "audio/webm;codecs=opus"
            : MediaRecorder.isTypeSupported("audio/webm")
            ? "audio/webm"
            : "";

          const recorder = preferredMime
            ? new MediaRecorder(captureStream, { mimeType: preferredMime })
            : new MediaRecorder(captureStream);

          activeRecorder = recorder;
          const chunks = [];
          let peakRms = 0;
          let lastVoiceAt = 0;
          let stoppedBySilence = false;
          const startedAt = Date.now();
          const dataArr = analyser ? new Uint8Array(analyser.fftSize) : null;

          const sampleMeter = () => {
            if (cancelled || recorder.state !== "recording") return;
            if (analyser && dataArr) {
              analyser.getByteTimeDomainData(dataArr);
              let sumSq = 0;
              for (let i = 0; i < dataArr.length; i += 1) {
                const v = (dataArr[i] - 128) / 128;
                sumSq += v * v;
              }
              const rms = Math.sqrt(sumSq / dataArr.length);
              if (!isMutedRef.current) {
                if (rms > peakRms) peakRms = rms;
                if (rms > 0.015) {
                  lastVoiceAt = Date.now();
                }
                setSpeechLevel(Math.min(100, Math.round(rms * 400)));

                // Fast Q&A turn segmentation: stop ~500ms after speaker pauses
                if (
                  !stoppedBySilence &&
                  lastVoiceAt > 0 &&
                  Date.now() - startedAt > 700 &&
                  Date.now() - lastVoiceAt > 500
                ) {
                  stoppedBySilence = true;
                  if (cycleTimer) clearTimeout(cycleTimer);
                  if (recorder.state === "recording") {
                    recorder.stop();
                    return;
                  }
                }
              } else {
                setSpeechLevel(0);
              }
            }
            rafId = requestAnimationFrame(sampleMeter);
          };

          recorder.ondataavailable = (e) => {
            if (e.data && e.data.size > 0) {
              chunks.push(e.data);
            }
          };

          recorder.onstop = () => {
            if (rafId) cancelAnimationFrame(rafId);
            const blob = new Blob(chunks, {
              type: (recorder.mimeType || "audio/webm").split(";")[0],
            });

            // Immediately start recording the next segment so speech is never missed & lag stays <3s
            if (!cancelled) {
              cycleTimer = setTimeout(recordOneTurn, 30);
            }

            // Queue upload in strict chronological order without blocking microphone recording
            const hasSpeech = !analyser || peakRms > 0.012;
            if (!cancelled && !isMutedRef.current && hasSpeech && blob.size > 600) {
              pendingUploads += 1;
              setIsUploading(true);
              const form = new FormData();
              form.append("audio", blob, `${role}-live.webm`);
              form.append("targetLanguage", targetLangRef.current || "auto");
              uploadChain = uploadChain
                .then(() => {
                  if (cancelled) return null;
                  return apiRequest(endpoint, { method: "POST", body: form });
                })
                .then((res) => {
                  if (!cancelled && res) {
                    onTurnRef.current?.(res);
                  }
                })
                .catch((err) => {
                  if (!cancelled) {
                    onErrorRef.current?.(err.message || "Sarvam AI live caption error.");
                  }
                })
                .finally(() => {
                  pendingUploads = Math.max(0, pendingUploads - 1);
                  if (!cancelled && pendingUploads === 0) {
                    setIsUploading(false);
                  }
                });
            }
          };

          recorder.start();
          if (analyser) {
            rafId = requestAnimationFrame(sampleMeter);
          }

          // Finalize valid standalone WebM clip every 2.2s max while speaking continuously
          cycleTimer = setTimeout(() => {
            if (recorder.state === "recording") {
              recorder.stop();
            }
          }, 2200);
        };

        recordOneTurn();
      } catch (err) {
        if (!cancelled) {
          onErrorRef.current?.(err.message || "Auto live caption microphone unavailable.");
        }
      }
    }

    startLoop();

    return () => {
      cancelled = true;
      setIsListening(false);
      setSpeechLevel(0);
      if (cycleTimer) clearTimeout(cycleTimer);
      if (rafId) cancelAnimationFrame(rafId);
      if (activeRecorder && activeRecorder.state === "recording") {
        try {
          activeRecorder.stop();
        } catch {
          // ignore
        }
      }
      if (audioCtx) {
        audioCtx.close().catch(() => {});
      }
      if (ownsStream && captureStream) {
        captureStream.getTracks().forEach((t) => t.stop());
      }
    };
  }, [enabled, visitId, role, sharedStream]);

  return { isListening, isUploading, speechLevel };
}
