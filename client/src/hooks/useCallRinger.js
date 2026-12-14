import { useEffect, useRef, useState } from "react";

/**
 * Plays a gentle two-tone chime via Web Audio API while `ringing` is true.
 * Stops immediately when answered, declined, or muted.
 */
export function useCallRinger(ringing) {
  const [ringerMuted, setRingerMuted] = useState(false);
  const audioCtxRef = useRef(null);

  // Unlock AudioContext on first user interaction so incoming calls can chime
  useEffect(() => {
    const unlock = () => {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!audioCtxRef.current) {
        audioCtxRef.current = new AudioCtx();
      }
      if (audioCtxRef.current.state === "suspended") {
        audioCtxRef.current.resume().catch(() => {});
      }
    };
    window.addEventListener("pointerdown", unlock, { passive: true });
    window.addEventListener("keydown", unlock, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  useEffect(() => {
    if (!ringing) {
      setRingerMuted(false);
      return;
    }
    if (ringerMuted) return;

    const playChime = () => {
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        if (!audioCtxRef.current) {
          audioCtxRef.current = new AudioCtx();
        }
        const ctx = audioCtxRef.current;
        if (ctx.state === "suspended") {
          ctx.resume().catch(() => {});
        }
        const now = ctx.currentTime;

        const playTone = (freq, startOffset, duration) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(freq, now + startOffset);
          gain.gain.setValueAtTime(0.0001, now + startOffset);
          gain.gain.exponentialRampToValueAtTime(0.14, now + startOffset + 0.04);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + startOffset);
          osc.stop(now + startOffset + duration + 0.02);
        };

        playTone(659.25, 0, 0.25); // E5
        playTone(880.0, 0.22, 0.35); // A5
      } catch {
        // Ignore if browser blocks audio before gesture
      }
    };

    playChime();
    const timer = setInterval(playChime, 1900);
    return () => clearInterval(timer);
  }, [ringing, ringerMuted]);

  return { ringerMuted, setRingerMuted };
}
