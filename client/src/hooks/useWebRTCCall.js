import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest } from "../api";

const DEFAULT_ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun2.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
];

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
  const activeVisitIdRef = useRef(null);
  const isNegotiatingRef = useRef(false);
  const signalingReadyRef = useRef(false);
  const outgoingIceQueueRef = useRef([]);
  const appliedAnswerCallIdRef = useRef(null);
  const appliedIceCountRef = useRef(0);
  const pendingIceRef = useRef([]);
  const lastTerminalBannerCallIdRef = useRef(null);
  const iceServersRef = useRef(DEFAULT_ICE_SERVERS);

  const [isMuted, setIsMuted] = useState(false);
  const [peerState, setPeerState] = useState("IDLE");
  const [hasLocalCall, setHasLocalCall] = useState(false);
  const [remoteStreamReady, setRemoteStreamReady] = useState(false);
  const [audioPlaybackBlocked, setAudioPlaybackBlocked] = useState(false);
  const [localStream, setLocalStream] = useState(null);

  const basePath = role === "doctor" ? "/api/visits" : "/api/patient-portal/visits";
  const iceEndpoint =
    role === "doctor" ? "/api/visits/ice-servers" : "/api/patient-portal/ice-servers";

  useEffect(() => {
    apiRequest(iceEndpoint)
      .then((res) => {
        if (Array.isArray(res?.iceServers) && res.iceServers.length > 0) {
          iceServersRef.current = res.iceServers;
        }
      })
      .catch(() => {});
  }, [iceEndpoint]);

  const cleanupLocalMediaAndPeer = useCallback(() => {
    isNegotiatingRef.current = false;
    signalingReadyRef.current = false;
    outgoingIceQueueRef.current = [];

    if (pcRef.current) {
      try {
        pcRef.current.onicecandidate = null;
        pcRef.current.ontrack = null;
        pcRef.current.oniceconnectionstatechange = null;
        pcRef.current.onconnectionstatechange = null;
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
    activeVisitIdRef.current = null;
    appliedAnswerCallIdRef.current = null;
    appliedIceCountRef.current = 0;
    pendingIceRef.current = [];
    setLocalStream(null);
    setIsMuted(false);
    setHasLocalCall(false);
    setRemoteStreamReady(false);
    setAudioPlaybackBlocked(false);
    setPeerState("IDLE");
  }, []);

  useEffect(() => {
    return () => {
      cleanupLocalMediaAndPeer();
    };
  }, [cleanupLocalMediaAndPeer]);

  const retryPlayRemoteAudio = useCallback(async () => {
    const audioEl = remoteAudioRef.current;
    if (!audioEl) return;
    try {
      audioEl.muted = false;
      audioEl.volume = 1;
      await audioEl.play();
      setAudioPlaybackBlocked(false);
    } catch {
      setAudioPlaybackBlocked(true);
    }
  }, []);

  const flushOutgoingIce = useCallback(
    async (visitId, callId) => {
      if (!signalingReadyRef.current || activeCallIdRef.current !== callId) return;
      while (outgoingIceQueueRef.current.length > 0) {
        const candidate = outgoingIceQueueRef.current.shift();
        try {
          await apiRequest(`${basePath}/${visitId}/call/ice-candidate`, {
            method: "POST",
            body: JSON.stringify({ callId, candidate }),
          });
        } catch {
          // ignore transient ICE send error
        }
      }
    },
    [basePath]
  );

  const flushPendingRemoteIce = useCallback(async (pc) => {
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
        throw new Error("Microphone access requires HTTPS or localhost.");
      }

      // Prime audio element synchronously while inside user click gesture
      if (remoteAudioRef.current) {
        remoteAudioRef.current.muted = false;
        remoteAudioRef.current.volume = 1;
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
      setLocalStream(stream);

      const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
      pcRef.current = pc;
      activeCallIdRef.current = callId;
      activeVisitIdRef.current = visitId;
      appliedIceCountRef.current = 0;
      pendingIceRef.current = [];
      outgoingIceQueueRef.current = [];
      signalingReadyRef.current = false;
      setHasLocalCall(true);

      stream.getAudioTracks().forEach((track) => {
        track.enabled = true;
        pc.addTrack(track, stream);
      });

      pc.ontrack = (event) => {
        const audioEl = remoteAudioRef.current;
        if (!audioEl) return;
        const streamToPlay =
          event.streams && event.streams[0]
            ? event.streams[0]
            : new MediaStream([event.track]);
        audioEl.srcObject = streamToPlay;
        audioEl.muted = false;
        audioEl.volume = 1;
        setRemoteStreamReady(true);
        audioEl
          .play()
          .then(() => setAudioPlaybackBlocked(false))
          .catch(() => setAudioPlaybackBlocked(true));
      };

      pc.onicecandidate = (event) => {
        if (!event.candidate || activeCallIdRef.current !== callId) return;
        const candObj = event.candidate.toJSON ? event.candidate.toJSON() : event.candidate;
        if (signalingReadyRef.current) {
          apiRequest(`${basePath}/${visitId}/call/ice-candidate`, {
            method: "POST",
            body: JSON.stringify({ callId, candidate: candObj }),
          }).catch(() => {});
        } else {
          outgoingIceQueueRef.current.push(candObj);
        }
      };

      const handleStateChange = () => {
        const iceState = pc.iceConnectionState;
        const connState = pc.connectionState;
        if (
          iceState === "connected" ||
          iceState === "completed" ||
          connState === "connected"
        ) {
          setPeerState("CONNECTED");
        } else if (iceState === "checking" || connState === "connecting") {
          setPeerState("CONNECTING");
        } else if (iceState === "failed" || connState === "failed") {
          setPeerState("FAILED");
          onCallError?.(
            "WebRTC peer connection failed across networks. Ensure microphone permission is granted or configure TURN credentials."
          );
        }
      };

      pc.oniceconnectionstatechange = handleStateChange;
      pc.onconnectionstatechange = handleStateChange;

      return pc;
    },
    [basePath, onCallError]
  );

  const initiateCall = useCallback(
    async (visitId) => {
      if (!visitId) return;
      try {
        cleanupLocalMediaAndPeer();
        isNegotiatingRef.current = true;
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

        signalingReadyRef.current = true;
        isNegotiatingRef.current = false;
        await flushOutgoingIce(visitId, callId);
        onRefreshVisit?.();
      } catch (err) {
        cleanupLocalMediaAndPeer();
        onCallError?.(err.message || "Unable to start WebRTC call.");
      }
    },
    [
      basePath,
      cleanupLocalMediaAndPeer,
      createPeerConnection,
      flushOutgoingIce,
      onCallError,
      onCallNotice,
      onRefreshVisit,
    ]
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
        isNegotiatingRef.current = true;
        const callId = callState.callId;
        setPeerState("CONNECTING");
        onCallNotice?.("Answering call and connecting two-way audio...");

        const pc = await createPeerConnection(visit._id, callId);
        await pc.setRemoteDescription(new RTCSessionDescription(callState.offer));

        const initialCandidates = callState.doctorIceCandidates || [];
        for (const cand of initialCandidates) {
          try {
            await pc.addIceCandidate(new RTCIceCandidate(cand));
          } catch {
            // ignore candidate warning
          }
        }
        appliedIceCountRef.current = initialCandidates.length;

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        await apiRequest(`${basePath}/${visit._id}/call/answer`, {
          method: "POST",
          body: JSON.stringify({
            callId,
            answer: { type: answer.type, sdp: answer.sdp },
          }),
        });

        signalingReadyRef.current = true;
        isNegotiatingRef.current = false;
        await flushOutgoingIce(visit._id, callId);
        setPeerState("CONNECTED");
        onCallNotice?.("Two-way voice call connected.");
        onRefreshVisit?.();
      } catch (err) {
        cleanupLocalMediaAndPeer();
        onCallError?.(err.message || "Failed to answer WebRTC call.");
      }
    },
    [
      basePath,
      cleanupLocalMediaAndPeer,
      createPeerConnection,
      flushOutgoingIce,
      onCallError,
      onCallNotice,
      onRefreshVisit,
    ]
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

      // Never let stale in-flight polls kill a handshake currently in progress
      if (isNegotiatingRef.current) return;

      if (
        callState.status === "ENDED" ||
        callState.status === "DECLINED" ||
        callState.status === "DISCONNECTED"
      ) {
        const sameCall =
          !callState.callId ||
          !activeCallIdRef.current ||
          callState.callId === activeCallIdRef.current;

        if (sameCall && (pcRef.current || localStreamRef.current || activeCallIdRef.current)) {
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
          await flushPendingRemoteIce(pc);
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
    [cleanupLocalMediaAndPeer, flushPendingRemoteIce, onCallNotice, role]
  );

  return {
    remoteAudioRef,
    localStream,
    isMuted,
    peerState,
    hasLocalCall,
    remoteStreamReady,
    audioPlaybackBlocked,
    retryPlayRemoteAudio,
    initiateCall,
    answerCall,
    hangUp,
    declineCall,
    toggleMute,
    syncFromPolledVisit,
    cleanupLocalMediaAndPeer,
  };
}
