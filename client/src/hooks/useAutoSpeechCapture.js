import { useEffect, useRef, useState } from "react";
import { apiRequest } from "../api";

/**
 * Automatically captures discrete, complete WebM speech clips while a call is CONNECTED
 * and dual consent is GRANTED.
 * Fixes AudioContext suspended-state silent-drop bug, uses adaptive noise-floor VAD so
 * silence/background noise does not waste Sarvam AI quota, and backs off on 429/402.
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
  const cooldownUntilRef = useRef(0);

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
    let noiseFloor = 0.01;

    const endpoint =
      role === "doctor"
        ? `/api/visits/${visitId}/audio-turn`
        : `/api/patient-portal/visits/${visitId}/audio-turn`;

    const resumeAudioCtx = () => {
      if (audioCtx && audioCtx.state === "suspended") {
        audioCtx.resume().catch(() => {});
      }
    };
    window.addEventListener("pointerdown", resumeAudioCtx, { passive: true });
    window.addEventListener("keydown", resumeAudioCtx, { passive: true });

    async function startLoop() {
      try {
        const liveTrack = sharedStream
          ?.getAudioTracks()
          .find((t) => t.readyState === "live");

        if (liveTrack) {
          const clonedTrack = liveTrack.clone();
          clonedTrack.enabled = true;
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
          if (audioCtx.state === "suspended") {
            await audioCtx.resume().catch(() => {});
          }
          const source = audioCtx.createMediaStreamSource(captureStream);
          analyser = audioCtx.createAnalyser();
          analyser.fftSize = 512;
          source.connect(analyser);
        }

        setIsListening(true);

        const recordOneTurn = () => {
          if (cancelled || !captureStream) return;

          const activeTrack = captureStream
            .getAudioTracks()
            .find((t) => t.readyState === "live");
          if (!activeTrack) {
            return;
          }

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
          let voicedFrames = 0;
          let lastVoiceAt = 0;
          let stoppedBySilence = false;
          const startedAt = Date.now();
          const dataArr = analyser ? new Uint8Array(analyser.fftSize) : null;

          const sampleMeter = () => {
            if (cancelled || recorder.state !== "recording") return;
            if (analyser && dataArr) {
              if (audioCtx && audioCtx.state === "suspended") {
                audioCtx.resume().catch(() => {});
              }
              if (!audioCtx || audioCtx.state === "running") {
                analyser.getByteTimeDomainData(dataArr);
                let sumSq = 0;
                for (let i = 0; i < dataArr.length; i += 1) {
                  const v = (dataArr[i] - 128) / 128;
                  sumSq += v * v;
                }
                const rms = Math.sqrt(sumSq / dataArr.length);

                if (!isMutedRef.current) {
                  // Track quiet ambient floor smoothly
                  if (rms < noiseFloor) {
                    noiseFloor = noiseFloor * 0.9 + rms * 0.1;
                  } else if (rms < noiseFloor * 1.4) {
                    noiseFloor = noiseFloor * 0.98 + rms * 0.02;
                  }

                  const speechThreshold = Math.max(0.022, noiseFloor * 2.2);
                  if (rms > peakRms) peakRms = rms;
                  if (rms > speechThreshold) {
                    voicedFrames += 1;
                    lastVoiceAt = Date.now();
                  }
                  setSpeechLevel(Math.min(100, Math.round(rms * 420)));

                  // Fast Q&A turn segmentation: stop ~450ms after speaker finishes a phrase
                  if (
                    !stoppedBySilence &&
                    voicedFrames >= 3 &&
                    lastVoiceAt > 0 &&
                    Date.now() - startedAt > 750 &&
                    Date.now() - lastVoiceAt > 450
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

            // Immediately start recording next segment so speech is never missed
            if (!cancelled) {
              cycleTimer = setTimeout(recordOneTurn, 30);
            }

            // If AudioContext is running, gate on voiced speech frames to save Sarvam quota;
            // if AudioContext stayed suspended in browser, do NOT silently drop audio!
            const analyserRunning = Boolean(analyser && audioCtx && audioCtx.state === "running");
            const speechThreshold = Math.max(0.022, noiseFloor * 2.2);
            const hasSpeech = analyserRunning
              ? voicedFrames >= 3 && peakRms > speechThreshold
              : true;

            const inCooldown = Date.now() < cooldownUntilRef.current;

            if (!cancelled && !isMutedRef.current && !inCooldown && hasSpeech && blob.size > 900) {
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
                  if (cancelled) return;
                  if (err?.status === 429 || err?.status === 402) {
                    cooldownUntilRef.current = Date.now() + 20000;
                  }
                  onErrorRef.current?.(err.message || "Sarvam AI live caption error.");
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

          // Finalize standalone WebM clip every 3.0s max while speaking continuously
          cycleTimer = setTimeout(() => {
            if (recorder.state === "recording") {
              recorder.stop();
            }
          }, 3000);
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
      window.removeEventListener("pointerdown", resumeAudioCtx);
      window.removeEventListener("keydown", resumeAudioCtx);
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
