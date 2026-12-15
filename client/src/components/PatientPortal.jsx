import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bell,
  BellOff,
  Calendar,
  CheckCircle2,
  Download,
  FileText,
  History,
  Languages,
  LogOut,
  Mic,
  MicOff,
  PhoneCall,
  PhoneIncoming,
  PhoneOff,
  Send,
  ShieldAlert,
  ShieldCheck,
  Upload,
  Volume2,
} from "lucide-react";
import { apiRequest, downloadPatientSoapArchive } from "../api";
import { useWebRTCCall } from "../hooks/useWebRTCCall";
import { useAutoSpeechCapture } from "../hooks/useAutoSpeechCapture";
import { useCallRinger } from "../hooks/useCallRinger";

const PREFERRED_LANGUAGES = [
  { code: "auto", label: "Auto (Detect from Speech)" },
  { code: "en-IN", label: "English (en-IN)" },
  { code: "ta-IN", label: "Tamil (ta-IN)" },
  { code: "hi-IN", label: "Hindi (hi-IN)" },
  { code: "ml-IN", label: "Malayalam (ml-IN)" },
  { code: "te-IN", label: "Telugu (te-IN)" },
  { code: "kn-IN", label: "Kannada (kn-IN)" },
  { code: "bn-IN", label: "Bengali (bn-IN)" },
  { code: "mr-IN", label: "Marathi (mr-IN)" },
  { code: "gu-IN", label: "Gujarati (gu-IN)" },
  { code: "pa-IN", label: "Punjabi (pa-IN)" },
  { code: "od-IN", label: "Odia (od-IN)" },
];

export default function PatientPortal({ user, onLogout }) {
  const [visits, setVisits] = useState([]);
  const [selectedVisitId, setSelectedVisitId] = useState("");
  const [activeVisit, setActiveVisit] = useState(null);
  const [targetLanguage, setTargetLanguage] = useState("auto");
  const [displayMode, setDisplayMode] = useState("both");
  const [autoCaptionsEnabled, setAutoCaptionsEnabled] = useState(true);
  const [bottomTab, setBottomTab] = useState("past");

  const [notice, setNotice] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [loadingAction, setLoadingAction] = useState(false);

  const [isCapturingMic, setIsCapturingMic] = useState(false);
  const micRecorderRef = useRef(null);
  const micStreamRef = useRef(null);
  const micChunksRef = useRef([]);
  const fileInputRef = useRef(null);
  const [turnText, setTurnText] = useState("");

  const loadVisits = useCallback(async () => {
    try {
      const data = await apiRequest("/api/patient-portal/visits");
      const list = data.visits || [];
      setVisits(list);

      if (list.length > 0) {
        const ringingVisit = list.find((v) => v.callState?.status === "RINGING");
        if (ringingVisit) {
          setSelectedVisitId(ringingVisit._id);
          return;
        }
        const current =
          selectedVisitId && list.some((v) => v._id === selectedVisitId)
            ? selectedVisitId
            : list[0]._id;
        setSelectedVisitId(current);
      }
    } catch (err) {
      setErrorMsg(err.message || "Failed to load patient visits.");
    }
  }, [selectedVisitId]);

  const loadSelectedVisit = useCallback(
    async (visitId) => {
      if (!visitId) return;
      try {
        const data = await apiRequest(
          `/api/patient-portal/visits/${visitId}?targetLanguage=${encodeURIComponent(
            targetLanguage
          )}`
        );
        if (data?.visit) setActiveVisit(data.visit);
      } catch (err) {
        setErrorMsg(err.message);
      }
    },
    [targetLanguage]
  );

  useEffect(() => {
    loadVisits();
  }, [loadVisits]);

  const {
    remoteAudioRef,
    localStream,
    isMuted,
    peerState,
    remoteStreamReady,
    audioPlaybackBlocked,
    retryPlayRemoteAudio,
    answerCall,
    hangUp,
    declineCall,
    toggleMute,
    syncFromPolledVisit,
  } = useWebRTCCall({
    role: "patient",
    onCallNotice: (msg) => {
      setNotice(msg);
      setErrorMsg("");
    },
    onCallError: (err) => setErrorMsg(err),
    onRefreshVisit: () => {
      if (selectedVisitId) loadSelectedVisit(selectedVisitId);
    },
  });

  const callStatus = activeVisit?.callState?.status || "DISCONNECTED";
  const incomingRingingVisit = useMemo(
    () => visits.find((v) => v.callState?.status === "RINGING") || null,
    [visits]
  );
  const isRinging = Boolean(incomingRingingVisit || callStatus === "RINGING");
  const { ringerMuted, setRingerMuted } = useCallRinger(isRinging);

  const { isListening: isAutoListening, isUploading: isAutoUploading, speechLevel } =
    useAutoSpeechCapture({
      enabled:
        autoCaptionsEnabled &&
        callStatus === "CONNECTED" &&
        activeVisit?.consentStatus === "GRANTED" &&
        !isCapturingMic,
      visitId: activeVisit?._id,
      role: "patient",
      targetLanguage,
      sharedStream: localStream,
      isMuted,
      onTurnProcessed: (res) => {
        if (res?.visit) setActiveVisit(res.visit);
        if (res?.turn?.switchedFromLanguage) {
          setNotice(
            `Sarvam AI detected language switch: ${res.turn.switchedFromLanguage} -> ${res.turn.detectedLanguage}`
          );
        }
      },
      onError: (msg) => setErrorMsg(msg),
    });

  // Always poll patient visits every 800ms for low-latency ringing & live subtitles
  useEffect(() => {
    const timer = setInterval(async () => {
      try {
        const listRes = await apiRequest("/api/patient-portal/visits");
        const list = listRes?.visits || [];
        setVisits(list);

        const ringing = list.find((v) => v.callState?.status === "RINGING");
        const targetId = ringing ? ringing._id : selectedVisitId || list[0]?._id || "";

        if (targetId && targetId !== selectedVisitId) {
          setSelectedVisitId(targetId);
        }

        if (targetId) {
          const detailRes = await apiRequest(
            `/api/patient-portal/visits/${targetId}?targetLanguage=${encodeURIComponent(
              targetLanguage
            )}`
          );
          if (detailRes?.visit) {
            setActiveVisit(detailRes.visit);
            syncFromPolledVisit(detailRes.visit);
          }
        }
      } catch {
        // ignore transient poll errors
      }
    }, isRinging || callStatus === "CONNECTED" ? 750 : 1500);

    return () => clearInterval(timer);
  }, [selectedVisitId, targetLanguage, isRinging, callStatus, syncFromPolledVisit]);

  useEffect(() => {
    if (selectedVisitId) {
      loadSelectedVisit(selectedVisitId);
    }
  }, [selectedVisitId, targetLanguage, loadSelectedVisit]);

  const handlePreferredLanguageChange = async (nextLang) => {
    setTargetLanguage(nextLang);
    if (!activeVisit?._id) return;
    try {
      const res = await apiRequest(
        `/api/patient-portal/visits/${activeVisit._id}/preferred-language`,
        {
          method: "POST",
          body: JSON.stringify({ language: nextLang }),
        }
      );
      if (res?.visit) setActiveVisit(res.visit);
    } catch {
      // non-fatal
    }
  };

  const handlePatientConsent = async (granted) => {
    if (!activeVisit) return;
    setLoadingAction(true);
    setErrorMsg("");
    try {
      const res = await apiRequest(`/api/patient-portal/visits/${activeVisit._id}/consent`, {
        method: "POST",
        body: JSON.stringify({ granted }),
      });
      setActiveVisit(res.visit);
      setNotice(
        granted
          ? res.visit.consentStatus === "GRANTED"
            ? "Dual consent GRANTED. Live Sarvam AI subtitles and English SOAP note recording are now active."
            : "Your consent is granted. Waiting for doctor to grant consent."
          : "Consent revoked. All unapproved notes, subtitles, and SOAP drafts vanished (zero storage); your voice call remains connected."
      );
      loadVisits();
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setLoadingAction(false);
    }
  };

  const uploadAudioBlob = async (blob, filename = "patient-turn.webm") => {
    if (!activeVisit) return;
    setLoadingAction(true);
    setErrorMsg("");
    try {
      const formData = new FormData();
      formData.append("audio", blob, filename);
      formData.append("targetLanguage", targetLanguage);

      const res = await apiRequest(`/api/patient-portal/visits/${activeVisit._id}/audio-turn`, {
        method: "POST",
        body: formData,
      });
      if (res?.visit) setActiveVisit(res.visit);
      if (res?.turn?.switchedFromLanguage) {
        setNotice(
          `Sarvam AI detected language switch: ${res.turn.switchedFromLanguage} -> ${res.turn.detectedLanguage}`
        );
      }
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setLoadingAction(false);
    }
  };

  const toggleLiveMicCapture = async () => {
    if (!activeVisit) return;
    if (activeVisit.consentStatus !== "GRANTED") {
      setErrorMsg("Dual consent must be GRANTED before recording speech.");
      return;
    }

    if (isCapturingMic && micRecorderRef.current) {
      micRecorderRef.current.stop();
      setIsCapturingMic(false);
      return;
    }

    try {
      setErrorMsg("");
      const stream = localStream
        ? new MediaStream([localStream.getAudioTracks()[0].clone()])
        : await navigator.mediaDevices.getUserMedia({ audio: true });
      micStreamRef.current = stream;
      micChunksRef.current = [];

      const recorder = new MediaRecorder(stream);
      micRecorderRef.current = recorder;

      recorder.ondataavailable = (evt) => {
        if (evt.data && evt.data.size > 0) micChunksRef.current.push(evt.data);
      };

      recorder.onstop = async () => {
        const blob = new Blob(micChunksRef.current, {
          type: (recorder.mimeType || "audio/webm").split(";")[0],
        });
        micChunksRef.current = [];
        if (micStreamRef.current) {
          micStreamRef.current.getTracks().forEach((t) => t.stop());
          micStreamRef.current = null;
        }
        if (blob.size > 0) {
          await uploadAudioBlob(blob, "patient-live-mic.webm");
        }
      };

      recorder.start();
      setIsCapturingMic(true);
      setNotice("Recording Patient voice turn... Click again to send to Sarvam AI.");
    } catch (err) {
      setErrorMsg(err.message || "Microphone access denied.");
    }
  };

  const handleFileUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await uploadAudioBlob(file, file.name);
  };

  const handleSendTextTurn = async (e) => {
    e.preventDefault();
    if (!activeVisit || !turnText.trim()) return;
    setLoadingAction(true);
    setErrorMsg("");
    try {
      const res = await apiRequest(`/api/patient-portal/visits/${activeVisit._id}/text-turn`, {
        method: "POST",
        body: JSON.stringify({ text: turnText.trim(), targetLanguage }),
      });
      setTurnText("");
      if (res?.visit) setActiveVisit(res.visit);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setLoadingAction(false);
    }
  };

  const handleDownloadApprovedSoap = async () => {
    if (!activeVisit) return;
    try {
      await downloadPatientSoapArchive(
        activeVisit._id,
        `Patient_SOAP_${user.patientCode || activeVisit._id}.txt`
      );
    } catch (err) {
      setErrorMsg(err.message);
    }
  };

  const futureConsultations = useMemo(
    () =>
      visits.filter(
        (v) => v.status === "APPROVED" && Boolean(v.followUpDate && v.followUpDate.trim())
      ),
    [visits]
  );

  const ringingTarget = incomingRingingVisit || (callStatus === "RINGING" ? activeVisit : null);
  const isCallConnected = callStatus === "CONNECTED";

  return (
    <div>
      {/* Keep audio element mounted & non-hidden so browsers allow WebRTC remote playback */}
      <audio
        ref={remoteAudioRef}
        autoPlay
        playsInline
        style={{ position: "fixed", width: 1, height: 1, opacity: 0, pointerEvents: "none" }}
      />

      <header className="topbar">
        <div className="topbar-brand">
          <h1>Convo Assistant · Patient Portal</h1>
          <p>
            {user.name} · {user.patientCode || "Patient"}
          </p>
        </div>

        <div className="topbar-tabs">
          <span className="pill pill-purple">Autonomous Language Detection (Sarvam AI)</span>
          <span className="pill pill-purple">Zero Raw Audio Storage</span>
        </div>

        <button type="button" className="btn btn-outline" onClick={onLogout}>
          <LogOut size={15} /> Sign Out
        </button>
      </header>

      {/* Single-column top-to-bottom layout: Call answering at TOP, Past & Future Consultations at BOTTOM */}
      <main className="patient-shell">
        {notice && <div className="banner banner-purple">{notice}</div>}
        {errorMsg && <div className="banner banner-error">{errorMsg}</div>}

        {/* 1. TOP OF PAGE: Incoming Ringing Call Alert & Ringer */}
        {ringingTarget && (
          <section
            className="card"
            style={{
              border: "2px solid var(--purple-500)",
              background: "linear-gradient(135deg, #f5f0ff 0%, #ffffff 100%)",
              boxShadow: "0 6px 24px rgba(109, 40, 217, 0.16)",
            }}
          >
            <div className="card-title-row" style={{ marginBottom: 10 }}>
              <h2 className="card-title" style={{ fontSize: 18 }}>
                <PhoneIncoming size={20} color="#6d28d9" />
                Incoming Voice Call from {ringingTarget.doctorId?.name || "Dr. Anjali Rao"}
              </h2>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <span className="pill pill-purple">RINGING</span>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => setRingerMuted((m) => !m)}
                >
                  {ringerMuted ? <BellOff size={14} /> : <Bell size={14} />}
                  {ringerMuted ? "Ringer Muted" : "Mute Ringer"}
                </button>
              </div>
            </div>
            <p style={{ margin: "0 0 12px", fontSize: 13.5, color: "var(--text-secondary)" }}>
              {ringingTarget.visitType} · Answer to connect live two-way voice audio.
            </p>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn btn-success"
                onClick={() => answerCall(ringingTarget)}
              >
                <PhoneCall size={16} /> Answer Call
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() =>
                  declineCall(ringingTarget._id, ringingTarget.callState?.callId)
                }
              >
                <PhoneOff size={16} /> Decline
              </button>
            </div>
          </section>
        )}

        {audioPlaybackBlocked && (
          <div
            className="banner banner-error"
            style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}
          >
            <span>Browser blocked remote doctor audio autoplay. Click to hear voice:</span>
            <button type="button" className="btn btn-primary btn-sm" onClick={retryPlayRemoteAudio}>
              <Volume2 size={14} /> Enable Doctor Audio
            </button>
          </div>
        )}

        {!activeVisit && !ringingTarget ? (
          <section className="card">
            <h2 className="card-title" style={{ marginBottom: 6 }}>
              <PhoneCall size={17} color="#6d28d9" /> Ready for Consultation Call
            </h2>
            <p style={{ margin: 0, color: "var(--text-secondary)", fontSize: 13.5 }}>
              Stay on this page—when your doctor starts a visit session and clicks Call, the
              incoming call banner and ringer will appear right here at the top.
            </p>
          </section>
        ) : (
          <>
            {/* 2. TOP CALL CONTROLS & CONSENT — shown ONLY after patient attends/connects the call */}
            {isCallConnected && activeVisit && (
              <>
                <section className="card">
                  <div className="card-title-row" style={{ marginBottom: 6 }}>
                    <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
                      {activeVisit.visitType} · {activeVisit.doctorId?.name || "Dr. Anjali Rao"}
                    </h2>
                    <span className="pill pill-green">
                      Call: CONNECTED
                      {peerState === "CONNECTED" && remoteStreamReady ? " · TWO-WAY VOICE LIVE" : ""}
                    </span>
                  </div>

                  <div className="pill-row">
                    <span
                      className={`pill ${
                        activeVisit.doctorConsent ? "pill-green" : "pill-amber"
                      }`}
                    >
                      Doctor Consent: {activeVisit.doctorConsent ? "GRANTED" : "PENDING"}
                    </span>
                    <span
                      className={`pill ${
                        activeVisit.patientConsent ? "pill-green" : "pill-amber"
                      }`}
                    >
                      My Consent: {activeVisit.patientConsent ? "GRANTED" : "NOT GRANTED"}
                    </span>
                    <span
                      className={`pill ${
                        activeVisit.consentStatus === "GRANTED" ? "pill-green" : "pill-purple"
                      }`}
                    >
                      Dual Consent: {activeVisit.consentStatus}
                    </span>
                  </div>

                  <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                    <button
                      type="button"
                      className="btn btn-outline-purple"
                      onClick={toggleMute}
                    >
                      {isMuted ? <MicOff size={15} /> : <Mic size={15} />}
                      {isMuted ? "Unmute Mic" : "Mute Mic"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={() =>
                        hangUp(activeVisit._id, activeVisit.callState?.callId)
                      }
                    >
                      <PhoneOff size={15} /> End Call
                    </button>

                    {!activeVisit.patientConsent ? (
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => handlePatientConsent(true)}
                        disabled={loadingAction}
                      >
                        <ShieldCheck size={15} />{" "}
                        {activeVisit.consentStatus === "REVOKED"
                          ? "Re-Consent (Grant)"
                          : "Grant Consent"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-danger"
                        onClick={() => handlePatientConsent(false)}
                        disabled={loadingAction}
                      >
                        <ShieldAlert size={15} /> Revoke Consent &amp; Purge Notes
                      </button>
                    )}
                  </div>
                </section>

                {/* 3. LIVE CONTINUOUS MULTILINGUAL SUBTITLES DURING CONNECTED CALL */}
                <section className="card">
                  <div className="card-title-row">
                    <h3 className="card-title">
                      <Languages size={17} color="#6d28d9" />
                      <span className="live-badge">Live</span>
                      Continuous Bilingual Q&amp;A Subtitles (Doctor &amp; Patient)
                    </h3>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      {isAutoListening && (
                        <span className="pill pill-green">
                          Auto Sarvam Captions ON · Mic {speechLevel}%
                          {isAutoUploading ? " · Processing..." : ""}
                        </span>
                      )}
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={() => setAutoCaptionsEnabled((v) => !v)}
                      >
                        Auto Subtitles: {autoCaptionsEnabled ? "ON" : "OFF"}
                      </button>
                    </div>
                  </div>

                  <div className="subtitle-controls">
                    <select
                      className="select-control"
                      style={{ width: "auto", minWidth: 250 }}
                      value={targetLanguage}
                      onChange={(e) => handlePreferredLanguageChange(e.target.value)}
                      aria-label="Patient preferred language"
                    >
                      {PREFERRED_LANGUAGES.map((l) => (
                        <option key={l.code} value={l.code}>
                          My Language: {l.label}
                        </option>
                      ))}
                    </select>

                    <select
                      className="select-control"
                      style={{ width: "auto", minWidth: 200 }}
                      value={displayMode}
                      onChange={(e) => setDisplayMode(e.target.value)}
                      aria-label="Subtitle display mode"
                    >
                      <option value="both">Bilingual (Both in Same Subtitle)</option>
                      <option value="translated">Translated Only</option>
                      <option value="original">Original Only</option>
                    </select>

                    <button
                      type="button"
                      className={`btn ${isCapturingMic ? "btn-danger" : "btn-soft-purple"}`}
                      onClick={toggleLiveMicCapture}
                      disabled={activeVisit.consentStatus !== "GRANTED"}
                    >
                      <Mic size={15} />
                      {isCapturingMic ? "Stop & Send Turn" : "Record Single Turn"}
                    </button>

                    <button
                      type="button"
                      className="btn btn-outline-purple"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={activeVisit.consentStatus !== "GRANTED" || loadingAction}
                    >
                      <Upload size={15} /> Upload Audio
                    </button>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="audio/*"
                      style={{ display: "none" }}
                      onChange={handleFileUpload}
                    />
                  </div>

                  {activeVisit.consentStatus !== "GRANTED" ? (
                    <div className="subtitle-box" style={{ color: "var(--text-secondary)", fontSize: 13 }}>
                      Zero-storage mode active: click <strong>Grant Consent</strong> above (along
                      with your doctor) to start live Sarvam AI subtitles.
                    </div>
                  ) : (
                    <>
                      <div className="subtitle-box">
                        {(activeVisit.subtitles || []).length === 0 ? (
                          <div style={{ color: "var(--text-muted)", fontSize: 13 }}>
                            Dual consent granted. Speak in Tamil, Hindi, Malayalam, English, or any
                            supported Indian language—Sarvam AI detects both speakers&apos;
                            languages and translates continuously.
                          </div>
                        ) : (
                          (activeVisit.subtitles || []).map((sub) => (
                            <div
                              key={sub.id}
                              className={`subtitle-turn ${
                                sub.speakerRole === "doctor" ? "doctor-turn" : "patient-turn"
                              }`}
                            >
                              <div className="subtitle-turn-head">
                                <span style={{ fontWeight: 700, color: "var(--purple-700)" }}>
                                  {sub.speakerLabel}
                                </span>
                                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                                  <span className="pill pill-purple">
                                    Spoken: {sub.detectedLanguage}
                                  </span>
                                  {sub.targetLanguage && (
                                    <span className="pill pill-green">
                                      Translated: {sub.targetLanguage}
                                    </span>
                                  )}
                                  {sub.switchedFromLanguage && (
                                    <span className="pill pill-amber">
                                      Switched: {sub.switchedFromLanguage} → {sub.detectedLanguage}
                                    </span>
                                  )}
                                </div>
                              </div>
                              {(displayMode === "both" || displayMode === "original") && (
                                <div style={{ fontSize: 13.5, color: "var(--text-primary)" }}>
                                  <strong>[{sub.detectedLanguage}]</strong> {sub.originalText}
                                </div>
                              )}
                              {(displayMode === "both" || displayMode === "translated") &&
                                sub.translatedText &&
                                sub.targetLanguage && (
                                  <div
                                    style={{
                                      fontSize: 13.5,
                                      color: "var(--purple-700)",
                                      fontWeight: 500,
                                      marginTop: displayMode === "both" ? 4 : 0,
                                    }}
                                  >
                                    <strong>[{sub.targetLanguage}]</strong> {sub.translatedText}
                                  </div>
                                )}
                            </div>
                          ))
                        )}
                      </div>

                      <form
                        onSubmit={handleSendTextTurn}
                        style={{ display: "flex", gap: 8, marginTop: 10 }}
                      >
                        <input
                          type="text"
                          className="input-control"
                          placeholder="Optional: type a Patient message in any language (labeled Patient:)..."
                          value={turnText}
                          onChange={(e) => setTurnText(e.target.value)}
                        />
                        <button
                          type="submit"
                          className="btn btn-primary"
                          disabled={loadingAction || !turnText.trim()}
                        >
                          <Send size={14} /> Send as Patient
                        </button>
                      </form>
                    </>
                  )}
                </section>

                {/* 4. LIVE ROLE-LABELED DIALOGUE SUMMARY (ENGLISH ONLY) DURING CONSENTED CALL */}
                {activeVisit.consentStatus === "GRANTED" && (
                  <section className="card">
                    <div className="card-title-row">
                      <h3 className="card-title">
                        <FileText size={17} color="#6d28d9" />
                        Role-Labeled Dialogue Summary (English Only · Read-Only)
                      </h3>
                      <span className="pill pill-purple">Non-Editable</span>
                    </div>
                    <div className="dialogue-box">
                      {activeVisit.dialogueSummary
                        ? activeVisit.dialogueSummary
                        : "Doctor: ...\nPatient: ..."}
                    </div>
                  </section>
                )}
              </>
            )}

            {/* 5. APPROVED ENGLISH SUMMARY & SOAP NOTE (ONLY WHEN DOCTOR APPROVED) */}
            {activeVisit && activeVisit.status === "APPROVED" && (
              <section className="card">
                <div className="card-title-row">
                  <h3 className="card-title">
                    <CheckCircle2 size={17} color="#6d28d9" />
                    Approved English Summary &amp; SOAP Note
                  </h3>
                  <button
                    type="button"
                    className="btn btn-outline-purple btn-sm"
                    onClick={handleDownloadApprovedSoap}
                  >
                    <Download size={13} /> Download Approved SOAP
                  </button>
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <div className="banner banner-green">
                    <strong>Patient Instructions (English):</strong>{" "}
                    {activeVisit.approvedSoap?.patientSummary || activeVisit.approvedSoap?.plan}
                  </div>
                  {activeVisit.followUpDate && (
                    <div className="banner banner-purple">
                      <strong>Next Consultation Date:</strong> {activeVisit.followUpDate}
                    </div>
                  )}
                  <div className="soap-grid">
                    <div className="subtitle-turn">
                      <strong>Subjective</strong>
                      <p style={{ margin: "6px 0 0", fontSize: 13 }}>
                        {activeVisit.approvedSoap?.subjective}
                      </p>
                    </div>
                    <div className="subtitle-turn">
                      <strong>Objective</strong>
                      <p style={{ margin: "6px 0 0", fontSize: 13 }}>
                        {activeVisit.approvedSoap?.objective}
                      </p>
                    </div>
                    <div className="subtitle-turn">
                      <strong>Assessment</strong>
                      <p style={{ margin: "6px 0 0", fontSize: 13 }}>
                        {activeVisit.approvedSoap?.assessment}
                      </p>
                    </div>
                    <div className="subtitle-turn">
                      <strong>Plan</strong>
                      <p style={{ margin: "6px 0 0", fontSize: 13 }}>
                        {activeVisit.approvedSoap?.plan}
                      </p>
                    </div>
                  </div>
                </div>
              </section>
            )}
          </>
        )}

        {/* 6. LAST SECTION AT BOTTOM OF PAGE: Call History & Future Consultation Dates */}
        <section className="card">
          <div className="card-title-row" style={{ flexWrap: "wrap" }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button
                type="button"
                className={`tab-btn ${bottomTab === "past" ? "active" : ""}`}
                onClick={() => setBottomTab("past")}
              >
                <History size={15} /> Consultation Call History ({visits.length})
              </button>
              <button
                type="button"
                className={`tab-btn ${bottomTab === "future" ? "active" : ""}`}
                onClick={() => setBottomTab("future")}
              >
                <Calendar size={15} /> Future Consultation Dates ({futureConsultations.length})
              </button>
            </div>
          </div>

          {bottomTab === "past" ? (
            <div className="visit-list">
              {visits.length === 0 ? (
                <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)" }}>
                  No consultations recorded yet.
                </p>
              ) : (
                visits.map((v) => (
                  <button
                    key={v._id}
                    type="button"
                    className={`visit-item ${v._id === selectedVisitId ? "active" : ""}`}
                    onClick={() => setSelectedVisitId(v._id)}
                  >
                    <div className="visit-item-top">
                      <span className="visit-item-name">
                        {v.doctorId?.name || "Dr. Anjali Rao"} · {v.visitType}
                      </span>
                      <span
                        className={`pill ${
                          v.status === "APPROVED"
                            ? "pill-green"
                            : v.status === "REJECTED" || v.status === "PURGED"
                            ? "pill-red"
                            : "pill-purple"
                        }`}
                      >
                        {v.status === "APPROVED" ? "NOTE APPROVED" : "CALL RECORDED"}
                      </span>
                    </div>
                    <div className="visit-item-meta">
                      {new Date(v.createdAt).toLocaleString()}
                      {v.status === "APPROVED"
                        ? " · Click to view approved English SOAP note"
                        : " · Consultation call occurred (no unapproved note stored)"}
                    </div>
                  </button>
                ))
              )}
            </div>
          ) : (
            <div className="visit-list">
              {futureConsultations.length === 0 ? (
                <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)" }}>
                  No upcoming follow-up consultation dates scheduled yet. When your doctor sets a
                  follow-up date in your SOAP plan, it will appear here.
                </p>
              ) : (
                futureConsultations.map((v) => (
                  <div key={v._id} className="subtitle-turn doctor-turn">
                    <div className="subtitle-turn-head">
                      <span style={{ fontWeight: 700, color: "var(--purple-700)" }}>
                        <Calendar size={14} style={{ verticalAlign: "middle", marginRight: 5 }} />
                        Next Consultation: {v.followUpDate}
                      </span>
                      <span className="pill pill-purple">{v.visitType}</span>
                    </div>
                    <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                      <strong>Doctor:</strong> {v.doctorId?.name || "Dr. Anjali Rao"}
                    </div>
                    {(v.followUpNotes || v.approvedSoap?.plan || v.soapDraft?.plan) && (
                      <div style={{ fontSize: 13, color: "var(--text-primary)", marginTop: 4 }}>
                        <strong>Plan:</strong>{" "}
                        {v.followUpNotes || v.approvedSoap?.plan || v.soapDraft?.plan}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
