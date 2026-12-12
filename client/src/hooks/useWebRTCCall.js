import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest } from "../api";

const ICE_CONFIG = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
  ],
};

function generateCallId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `call-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function useWebRTCCall({ role, onCallNotice, onCallError, onRefreshVisit }) {
  const pcRef = useRef(null);
  const localStreamRef = useRef(null);
  const remoteAudioRef = useRef(null);
  const activeCallIdRef = useRef(null);
  const appliedAnswerCallIdRef = useRef(null);
  const appliedIceCountRef = useRef(0);
  const pendingIceRef = useRef([]);
  const lastTerminalBannerCallIdRef = useRef(null);

  const [isMuted, setIsMuted] = useState(false);
  const [peerState, setPeerState] = useState("IDLE");
  const [hasLocalCall, setHasLocalCall] = useState(false);

  const basePath = role === "doctor" ? "/api/visits" : "/api/patient-portal/visits";

  const cleanupLocalMediaAndPeer = useCallback(() => {
    if (pcRef.current) {
      try {
        pcRef.current.onicecandidate = null;
        pcRef.current.ontrack = null;
        pcRef.current.oniceconnectionstatechange = null;
        pcRef.current.close();
      } catch {
        // ignore close error
      }
      pcRef.current = null;
    }

    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore stop error
        }
      });
      localStreamRef.current = null;
    }

    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = null;
    }

    activeCallIdRef.current = null;
    appliedAnswerCallIdRef.current = null;
    appliedIceCountRef.current = 0;
    pendingIceRef.current = [];
    setIsMuted(false);
    setHasLocalCall(false);
    setPeerState("IDLE");
  }, []);

  useEffect(() => {
    return () => {
      cleanupLocalMediaAndPeer();
    };
  }, [cleanupLocalMediaAndPeer]);

  const flushPendingIce = useCallback(async (pc) => {
    if (!pc || !pc.remoteDescription) return;
    while (pendingIceRef.current.length > 0) {
      const candidate = pendingIceRef.current.shift();
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (err) {
        console.warn("ICE flush warning:", err.message);
      }
    }
  }, []);

  const createPeerConnection = useCallback(
    async (visitId, callId) => {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error("Browser microphone access (getUserMedia) is unavailable.");
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });

      localStreamRef.current = stream;
      const pc = new RTCPeerConnection(ICE_CONFIG);
      pcRef.current = pc;
      activeCallIdRef.current = callId;
      appliedIceCountRef.current = 0;
      pendingIceRef.current = [];
      setHasLocalCall(true);

      stream.getTracks().forEach((track) => pc.addTrack(track, stream));

      pc.ontrack = (event) => {
        if (remoteAudioRef.current) {
          const [remoteStream] = event.streams;
          remoteAudioRef.current.srcObject = remoteStream || new MediaStream([event.track]);
          remoteAudioRef.current.play().catch(() => {});
        }
      };

      pc.onicecandidate = (event) => {
        if (!event.candidate || activeCallIdRef.current !== callId) return;
        apiRequest(`${basePath}/${visitId}/call/ice-candidate`, {
          method: "POST",
          body: JSON.stringify({
            callId,
            candidate: event.candidate.toJSON ? event.candidate.toJSON() : event.candidate,
          }),
        }).catch(() => {});
      };

      pc.oniceconnectionstatechange = () => {
        const state = pc.iceConnectionState;
        if (state === "connected" || state === "completed") {
          setPeerState("CONNECTED");
        } else if (state === "checking") {
          setPeerState("CONNECTING");
        } else if (state === "failed") {
          setPeerState("FAILED");
          onCallError?.("WebRTC audio connection failed. Check network/STUN connectivity.");
        }
      };

      return pc;
    },
    [basePath, onCallError]
  );

  const initiateCall = useCallback(
    async (visitId) => {
      if (!visitId) return;
      try {
        cleanupLocalMediaAndPeer();
        const callId = generateCallId();
        setPeerState("RINGING");
        onCallNotice?.("Calling patient portal...");

        const pc = await createPeerConnection(visitId, callId);
        const offer = await pc.createOffer({ offerToReceiveAudio: true });
        await pc.setLocalDescription(offer);

        await apiRequest(`${basePath}/${visitId}/call/offer`, {
          method: "POST",
          body: JSON.stringify({
            callId,
            offer: { type: offer.type, sdp: offer.sdp },
          }),
        });

        onRefreshVisit?.();
      } catch (err) {
        cleanupLocalMediaAndPeer();
        onCallError?.(err.message || "Unable to start WebRTC call.");
      }
    },
    [basePath, cleanupLocalMediaAndPeer, createPeerConnection, onCallError, onCallNotice, onRefreshVisit]
  );

  const answerCall = useCallback(
    async (visit) => {
      const callState = visit?.callState;
      if (!visit?._id || !callState?.offer || !callState?.callId) {
        onCallError?.("No active incoming call offer to answer.");
        return;
      }

      try {
        cleanupLocalMediaAndPeer();
        const callId = callState.callId;
        setPeerState("CONNECTING");
        onCallNotice?.("Connecting two-way voice audio...");

        const pc = await createPeerConnection(visit._id, callId);
        await pc.setRemoteDescription(new RTCSessionDescription(callState.offer));

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        const initialCandidates = callState.doctorIceCandidates || [];
        for (const cand of initialCandidates) {
          try {
            await pc.addIceCandidate(new RTCIceCandidate(cand));
          } catch {
            // ignore duplicate/invalid candidate
          }
        }
        appliedIceCountRef.current = initialCandidates.length;

        await apiRequest(`${basePath}/${visit._id}/call/answer`, {
          method: "POST",
          body: JSON.stringify({
            callId,
            answer: { type: answer.type, sdp: answer.sdp },
          }),
        });

        setPeerState("CONNECTED");
        onCallNotice?.("Two-way voice call connected.");
        onRefreshVisit?.();
      } catch (err) {
        cleanupLocalMediaAndPeer();
        onCallError?.(err.message || "Failed to answer WebRTC call.");
      }
    },
    [basePath, cleanupLocalMediaAndPeer, createPeerConnection, onCallError, onCallNotice, onRefreshVisit]
  );

  const hangUp = useCallback(
    async (visitId, callIdOverride = null) => {
      const targetCallId = callIdOverride || activeCallIdRef.current;
      cleanupLocalMediaAndPeer();
      if (!visitId) return;
      try {
        await apiRequest(`${basePath}/${visitId}/call/hangup`, {
          method: "POST",
          body: JSON.stringify({ callId: targetCallId }),
        });
        if (targetCallId) {
          lastTerminalBannerCallIdRef.current = targetCallId;
        }
        onCallNotice?.("Call cut for both Doctor and Patient portals.");
        onRefreshVisit?.();
      } catch (err) {
        onCallError?.(err.message || "Failed to hang up call.");
      }
    },
    [basePath, cleanupLocalMediaAndPeer, onCallError, onCallNotice, onRefreshVisit]
  );

  const declineCall = useCallback(
    async (visitId, callId) => {
      cleanupLocalMediaAndPeer();
      if (!visitId) return;
      try {
        await apiRequest(`/api/patient-portal/visits/${visitId}/call/decline`, {
          method: "POST",
          body: JSON.stringify({ callId }),
        });
        if (callId) {
          lastTerminalBannerCallIdRef.current = callId;
        }
        onCallNotice?.("Incoming call declined.");
        onRefreshVisit?.();
      } catch (err) {
        onCallError?.(err.message || "Failed to decline call.");
      }
    },
    [cleanupLocalMediaAndPeer, onCallError, onCallNotice, onRefreshVisit]
  );

  const toggleMute = useCallback(() => {
    if (!localStreamRef.current) return;
    const nextMuted = !isMuted;
    localStreamRef.current.getAudioTracks().forEach((t) => {
      t.enabled = !nextMuted;
    });
    setIsMuted(nextMuted);
  }, [isMuted]);

  const syncFromPolledVisit = useCallback(
    async (visit) => {
      const callState = visit?.callState;
      if (!callState) return;

      if (
        callState.status === "ENDED" ||
        callState.status === "DECLINED" ||
        callState.status === "DISCONNECTED"
      ) {
        if (pcRef.current || localStreamRef.current || activeCallIdRef.current) {
          cleanupLocalMediaAndPeer();
        }
        if (
          (callState.status === "ENDED" || callState.status === "DECLINED") &&
          callState.callId &&
          lastTerminalBannerCallIdRef.current !== callState.callId
        ) {
          lastTerminalBannerCallIdRef.current = callState.callId;
          onCallNotice?.(
            callState.status === "DECLINED"
              ? "Call declined on Patient portal."
              : "Call cut for both Doctor and Patient portals."
          );
        }
        return;
      }

      const pc = pcRef.current;
      if (!pc || !activeCallIdRef.current || activeCallIdRef.current !== callState.callId) {
        return;
      }

      if (
        role === "doctor" &&
        callState.status === "CONNECTED" &&
        callState.answer &&
        appliedAnswerCallIdRef.current !== callState.callId
      ) {
        try {
          appliedAnswerCallIdRef.current = callState.callId;
          await pc.setRemoteDescription(new RTCSessionDescription(callState.answer));
          await flushPendingIce(pc);
          setPeerState("CONNECTED");
          onCallNotice?.("Two-way voice call connected.");
        } catch (err) {
          console.warn("Apply answer warning:", err.message);
        }
      }

      const remoteCandidates =
        role === "doctor"
          ? callState.patientIceCandidates || []
          : callState.doctorIceCandidates || [];

      if (remoteCandidates.length > appliedIceCountRef.current) {
        const fresh = remoteCandidates.slice(appliedIceCountRef.current);
        appliedIceCountRef.current = remoteCandidates.length;

        for (const cand of fresh) {
          if (pc.remoteDescription) {
            try {
              await pc.addIceCandidate(new RTCIceCandidate(cand));
            } catch {
              // ignore candidate error
            }
          } else {
            pendingIceRef.current.push(cand);
          }
        }
      }
    },
    [cleanupLocalMediaAndPeer, flushPendingIce, onCallNotice, role]
  );

  return {
    remoteAudioRef,
    isMuted,
    peerState,
    hasLocalCall,
    initiateCall,
    answerCall,
    hangUp,
    declineCall,
    toggleMute,
    syncFromPolledVisit,
    cleanupLocalMediaAndPeer,
  };
}
