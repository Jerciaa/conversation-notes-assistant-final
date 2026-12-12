import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Download,
  FileText,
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

const BILINGUAL_PAIRS = [
  { code: "auto", label: "Auto Bilingual (English ⇄ Detected Language)" },
  { code: "ta-IN", label: "English ⇄ Tamil (ta-IN)" },
  { code: "hi-IN", label: "English ⇄ Hindi (hi-IN)" },
  { code: "ml-IN", label: "English ⇄ Malayalam (ml-IN)" },
  { code: "te-IN", label: "English ⇄ Telugu (te-IN)" },
  { code: "kn-IN", label: "English ⇄ Kannada (kn-IN)" },
  { code: "bn-IN", label: "English ⇄ Bengali (bn-IN)" },
  { code: "mr-IN", label: "English ⇄ Marathi (mr-IN)" },
  { code: "gu-IN", label: "English ⇄ Gujarati (gu-IN)" },
  { code: "pa-IN", label: "English ⇄ Punjabi (pa-IN)" },
  { code: "od-IN", label: "English ⇄ Odia (od-IN)" },
];

export default function PatientPortal({ user, onLogout }) {
  const [visits, setVisits] = useState([]);
  const [selectedVisitId, setSelectedVisitId] = useState("");
  const [activeVisit, setActiveVisit] = useState(null);
  const [targetLanguage, setTargetLanguage] = useState("auto");
  const [displayMode, setDisplayMode] = useState("both");
  const [autoCaptionsEnabled, setAutoCaptionsEnabled] = useState(true);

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

  // Always poll patient visits every 1.2s (even when 0 visits initially) so incoming doctor calls ring immediately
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
    }, 1200);

    return () => clearInterval(timer);
  }, [selectedVisitId, targetLanguage, syncFromPolledVisit]);

  useEffect(() => {
    if (selectedVisitId) {
      loadSelectedVisit(selectedVisitId);
    }
  }, [selectedVisitId, targetLanguage, loadSelectedVisit]);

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

      <main className="workspace-shell">
        <aside className="sidebar-stack">
          <section className="card">
            <h2 className="card-title" style={{ marginBottom: 12 }}>
              My Consultations
            </h2>
            <div className="visit-list">
              {visits.length === 0 ? (
                <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)" }}>
                  Waiting for your doctor to start a consultation session and call you...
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
                        {v.doctorId?.name || "Dr. Anjali Rao"}
                      </span>
                      <span
                        className={`pill ${
                          v.status === "APPROVED"
                            ? "pill-green"
                            : v.status === "PURGED"
                            ? "pill-red"
                            : "pill-purple"
                        }`}
                      >
                        {v.status}
                      </span>
                    </div>
                    <div className="visit-item-meta">
                      {v.visitType} · Call: {v.callState?.status || "DISCONNECTED"}
                    </div>
                  </button>
                ))
              )}
            </div>
          </section>
        </aside>

        <section className="main-stack">
          {notice && <div className="banner banner-purple">{notice}</div>}
          {errorMsg && <div className="banner banner-error">{errorMsg}</div>}

          {audioPlaybackBlocked && (
            <div className="banner banner-error" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <span>Browser blocked remote doctor audio autoplay. Click to hear voice:</span>
              <button type="button" className="btn btn-primary btn-sm" onClick={retryPlayRemoteAudio}>
                <Volume2 size={14} /> Enable Doctor Audio
              </button>
            </div>
          )}

          {!activeVisit ? (
            <div className="card">
              <p style={{ margin: 0, color: "var(--text-secondary)" }}>
                Stay on this page—when your doctor starts a visit session and clicks Call, your
                incoming call will ring here automatically.
              </p>
            </div>
          ) : (
            <>
              {callStatus === "RINGING" && (
                <div
                  className="card"
                  style={{
                    borderColor: "var(--purple-400)",
                    background: "var(--bg-soft-purple)",
                  }}
                >
                  <div className="card-title-row" style={{ marginBottom: 8 }}>
                    <h2 className="card-title">
                      <PhoneIncoming size={18} color="#6d28d9" />
                      Incoming Voice Call from {activeVisit.doctorId?.name || "Doctor"}
                    </h2>
                    <span className="pill pill-purple">RINGING</span>
                  </div>
                  <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn btn-success"
                      onClick={() => answerCall(activeVisit)}
                    >
                      <PhoneCall size={15} /> Answer Call
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={() =>
                        declineCall(activeVisit._id, activeVisit.callState?.callId)
                      }
                    >
                      <PhoneOff size={15} /> Decline
                    </button>
                  </div>
                </div>
              )}

              <div className="card">
                <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
                  {activeVisit.visitType} · {activeVisit.doctorId?.name || "Dr. Anjali Rao"}
                </h2>

                <div className="pill-row">
                  <span
                    className={`pill ${
                      callStatus === "CONNECTED" ? "pill-green" : "pill-purple"
                    }`}
                  >
                    Call: {callStatus}
                    {peerState === "CONNECTED" && remoteStreamReady ? " · TWO-WAY VOICE LIVE" : ""}
                  </span>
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
                  {callStatus === "CONNECTED" && (
                    <>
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
                    </>
                  )}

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
              </div>

              <div className="card">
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
                    style={{ width: "auto", minWidth: 270 }}
                    value={targetLanguage}
                    onChange={(e) => setTargetLanguage(e.target.value)}
                    aria-label="Bilingual subtitle language pair"
                  >
                    {BILINGUAL_PAIRS.map((l) => (
                      <option key={l.code} value={l.code}>
                        Bilingual Pair: {l.label}
                      </option>
                    ))}
                  </select>

                  <select
                    className="select-control"
                    style={{ width: "auto", minWidth: 190 }}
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
                    Zero-storage mode active: grant consent above (along with your doctor) to enable
                    Sarvam AI subtitles. Revoking consent immediately erases unapproved notes while
                    keeping your voice call connected.
                  </div>
                ) : (
                  <>
                    <div className="subtitle-box">
                      {(activeVisit.subtitles || []).length === 0 ? (
                        <div style={{ color: "var(--text-muted)", fontSize: 13 }}>
                          Dual consent granted. Speak in any Indian language or English—Sarvam AI
                          detects languages automatically and shows live subtitles in your chosen
                          language.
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
              </div>

              <div className="card">
                <div className="card-title-row">
                  <h3 className="card-title">
                    <FileText size={17} color="#6d28d9" />
                    Role-Labeled Dialogue Summary (English Only · Read-Only)
                  </h3>
                  <span className="pill pill-purple">Non-Editable</span>
                </div>
                <div className="dialogue-box">
                  {activeVisit.consentStatus === "GRANTED" && activeVisit.dialogueSummary
                    ? activeVisit.dialogueSummary
                    : "Doctor: ...\nPatient: ..."}
                </div>
              </div>

              <div className="card">
                <div className="card-title-row">
                  <h3 className="card-title">
                    <CheckCircle2 size={17} color="#6d28d9" />
                    Approved English Summary &amp; SOAP Note
                  </h3>
                  <button
                    type="button"
                    className="btn btn-outline-purple btn-sm"
                    onClick={handleDownloadApprovedSoap}
                    disabled={activeVisit.status !== "APPROVED"}
                  >
                    <Download size={13} /> Download Approved SOAP
                  </button>
                </div>

                {activeVisit.status !== "APPROVED" ? (
                  <p style={{ margin: 0, fontSize: 13.5, color: "var(--text-secondary)" }}>
                    Your English SOAP note and plain-language summary will appear here once approved
                    by your doctor.
                  </p>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    <div className="banner banner-green">
                      <strong>Patient Instructions:</strong>{" "}
                      {activeVisit.approvedSoap?.patientSummary || activeVisit.approvedSoap?.plan}
                    </div>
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
                )}
              </div>
            </>
          )}
        </section>
      </main>
    </div>
  );
}
