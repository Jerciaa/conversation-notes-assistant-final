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
} from "lucide-react";
import { apiRequest, downloadPatientSoapArchive } from "../api";
import { useWebRTCCall } from "../hooks/useWebRTCCall";

const LANGUAGES = [
  { code: "en-IN", label: "English (en-IN)" },
  { code: "hi-IN", label: "Hindi (hi-IN)" },
  { code: "ta-IN", label: "Tamil (ta-IN)" },
  { code: "te-IN", label: "Telugu (te-IN)" },
  { code: "kn-IN", label: "Kannada (kn-IN)" },
  { code: "ml-IN", label: "Malayalam (ml-IN)" },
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
  const [targetLanguage, setTargetLanguage] = useState("en-IN");
  const [displayMode, setDisplayMode] = useState("both");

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
        // Prioritize any ringing visit so incoming calls surface immediately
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
    isMuted,
    peerState,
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

  useEffect(() => {
    if (!selectedVisitId) return;
    loadSelectedVisit(selectedVisitId);

    const timer = setInterval(async () => {
      try {
        const [listRes, detailRes] = await Promise.all([
          apiRequest("/api/patient-portal/visits"),
          apiRequest(
            `/api/patient-portal/visits/${selectedVisitId}?targetLanguage=${encodeURIComponent(
              targetLanguage
            )}`
          ),
        ]);
        if (listRes?.visits) {
          setVisits(listRes.visits);
          const ringing = listRes.visits.find((v) => v.callState?.status === "RINGING");
          if (ringing && ringing._id !== selectedVisitId) {
            setSelectedVisitId(ringing._id);
          }
        }
        if (detailRes?.visit) {
          setActiveVisit(detailRes.visit);
          syncFromPolledVisit(detailRes.visit);
        }
      } catch {
        // ignore transient poll errors
      }
    }, 1500);

    return () => clearInterval(timer);
  }, [selectedVisitId, targetLanguage, loadSelectedVisit, syncFromPolledVisit]);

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
          ? "Patient consent granted. Sarvam AI transcription & live subtitles are enabled when doctor consent is also active."
          : "Consent revoked. All unapproved transcripts, subtitles, and SOAP drafts were immediately purged (zero storage), while any active voice call remains connected."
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
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      micStreamRef.current = stream;
      micChunksRef.current = [];

      const recorder = new MediaRecorder(stream);
      micRecorderRef.current = recorder;

      recorder.ondataavailable = (evt) => {
        if (evt.data && evt.data.size > 0) micChunksRef.current.push(evt.data);
      };

      recorder.onstop = async () => {
        const blob = new Blob(micChunksRef.current, { type: recorder.mimeType || "audio/webm" });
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
      setNotice("Recording patient speech turn... Click again to process with Sarvam AI.");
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

  const callStatus = activeVisit?.callState?.status || "DISCONNECTED";

  return (
    <div>
      {/* Hidden audio element for two-way WebRTC voice playback */}
      <audio ref={remoteAudioRef} autoPlay playsInline style={{ display: "none" }} />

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
                  No consultations found yet.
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

          {!activeVisit ? (
            <div className="card">
              <p style={{ margin: 0, color: "var(--text-secondary)" }}>
                Select a consultation to join voice calls, manage consent, or review your approved
                English summary.
              </p>
            </div>
          ) : (
            <>
              {/* Incoming / Active WebRTC Call Banner */}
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

              {/* Consultation Status & Dual Consent Card */}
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
                    {peerState === "CONNECTED" ? " (LIVE AUDIO)" : ""}
                  </span>
                  <span
                    className={`pill ${
                      activeVisit.doctorConsent ? "pill-purple" : "pill-red"
                    }`}
                  >
                    Doctor Consent: {activeVisit.doctorConsent ? "GRANTED" : "REVOKED"}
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
                      activeVisit.consentStatus === "GRANTED" ? "pill-green" : "pill-red"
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
                      <ShieldCheck size={15} /> Grant / Re-Consent to Live Transcription
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={() => handlePatientConsent(false)}
                      disabled={loadingAction}
                    >
                      <ShieldAlert size={15} /> Revoke Consent &amp; Purge Unapproved Data
                    </button>
                  )}
                </div>
              </div>

              {/* Live Subtitles */}
              <div className="card">
                <div className="card-title-row">
                  <h3 className="card-title">
                    <Languages size={17} color="#6d28d9" />
                    <span className="live-badge">Live</span>
                    Subtitles &amp; Speech Turn (Sarvam AI)
                  </h3>
                </div>

                <div className="subtitle-controls">
                  <select
                    className="select-control"
                    style={{ width: "auto", minWidth: 210 }}
                    value={targetLanguage}
                    onChange={(e) => setTargetLanguage(e.target.value)}
                  >
                    {LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        Read subtitles in: {l.label}
                      </option>
                    ))}
                  </select>

                  <select
                    className="select-control"
                    style={{ width: "auto", minWidth: 170 }}
                    value={displayMode}
                    onChange={(e) => setDisplayMode(e.target.value)}
                  >
                    <option value="both">Original + Translated</option>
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
                    {isCapturingMic ? "Stop & Send Turn" : "Live Mic Capture"}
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
                    Zero-storage mode active: grant consent above to enable Sarvam AI subtitles.
                    Revoking consent immediately deletes unapproved transcripts and SOAP drafts.
                  </div>
                ) : (
                  <>
                    <div className="subtitle-box">
                      {(activeVisit.subtitles || []).length === 0 ? (
                        <div style={{ color: "var(--text-muted)", fontSize: 13 }}>
                          Dual consent granted. Speak in any Indian language or English—Sarvam AI
                          detects and switches languages automatically per turn.
                        </div>
                      ) : (
                        (activeVisit.subtitles || []).map((sub) => (
                          <div key={sub.id} className="subtitle-turn">
                            <div className="subtitle-turn-head">
                              <span style={{ fontWeight: 700, color: "var(--purple-700)" }}>
                                {sub.speakerLabel}
                              </span>
                              <div style={{ display: "flex", gap: 6 }}>
                                <span className="pill pill-purple">
                                  Detected: {sub.detectedLanguage}
                                </span>
                                {sub.switchedFromLanguage && (
                                  <span className="pill pill-amber">
                                    Switched: {sub.switchedFromLanguage} → {sub.detectedLanguage}
                                  </span>
                                )}
                              </div>
                            </div>
                            {(displayMode === "both" || displayMode === "original") && (
                              <div style={{ fontSize: 13.5 }}>{sub.originalText}</div>
                            )}
                            {(displayMode === "both" || displayMode === "translated") && (
                              <div
                                style={{
                                  fontSize: 13,
                                  color: "var(--text-secondary)",
                                  marginTop: displayMode === "both" ? 4 : 0,
                                }}
                              >
                                [{sub.targetLanguage}] {sub.translatedText}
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
                        placeholder="Speak or type in Hindi, Tamil, Telugu, Malayalam, English..."
                        value={turnText}
                        onChange={(e) => setTurnText(e.target.value)}
                      />
                      <button
                        type="submit"
                        className="btn btn-primary"
                        disabled={loadingAction || !turnText.trim()}
                      >
                        <Send size={14} /> Send
                      </button>
                    </form>
                  </>
                )}
              </div>

              {/* Role-Labeled Dialogue Summary */}
              <div className="card">
                <div className="card-title-row">
                  <h3 className="card-title">
                    <FileText size={17} color="#6d28d9" />
                    Role-Labeled Dialogue Summary (Read-Only)
                  </h3>
                  <span className="pill pill-purple">Non-Editable</span>
                </div>
                <div className="dialogue-box">
                  {activeVisit.consentStatus === "GRANTED" && activeVisit.dialogueSummary
                    ? activeVisit.dialogueSummary
                    : "Doctor: ...\nPatient: ..."}
                </div>
              </div>

              {/* Approved English SOAP & Patient Summary */}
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
