import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Download,
  FileText,
  Languages,
  LogOut,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  Users,
} from "lucide-react";

import { apiRequest, downloadDoctorSoapArchive } from "../api";
import { useWebRTCCall } from "../hooks/useWebRTCCall";

const VISIT_TYPES = [
  "Primary Care Follow-up",
  "Urgent Teleconsultation",
  "Chronic Care Review",
  "Medication Check",
];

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

export default function DoctorWorkspace({ user, onLogout }) {
  const [activeTab, setActiveTab] = useState("consultation");
  const [patients, setPatients] = useState([]);
  const [visits, setVisits] = useState([]);
  const [selectedVisitId, setSelectedVisitId] = useState("");
  const [activeVisit, setActiveVisit] = useState(null);

  const [newPatientId, setNewPatientId] = useState("");
  const [newVisitType, setNewVisitType] = useState(VISIT_TYPES[0]);

  const [targetLanguage, setTargetLanguage] = useState("en-IN");
  const [displayMode, setDisplayMode] = useState("both");

  const [notice, setNotice] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [loadingAction, setLoadingAction] = useState(false);

  // SOAP draft editor state synced from activeVisit
  const [soapFields, setSoapFields] = useState({
    subjective: "",
    objective: "",
    assessment: "",
    plan: "",
    patientSummary: "",
  });

  // Live Mic Capture (Sarvam AI turn recording)
  const [isCapturingMic, setIsCapturingMic] = useState(false);
  const micRecorderRef = useRef(null);
  const micStreamRef = useRef(null);
  const micChunksRef = useRef([]);
  const fileInputRef = useRef(null);

  // Quick text-turn input for multilingual Sarvam testing
  const [turnText, setTurnText] = useState("");
  const [turnSpeaker, setTurnSpeaker] = useState("doctor");

  // Audit & Metrics state
  const [auditData, setAuditData] = useState({ logs: [], metrics: null });

  const loadSelectedVisit = useCallback(
    async (visitId, langOverride = null) => {
      if (!visitId) return;
      try {
        const lang = langOverride || targetLanguage;
        const data = await apiRequest(
          `/api/visits/${visitId}?targetLanguage=${encodeURIComponent(lang)}`
        );
        if (data?.visit) {
          setActiveVisit(data.visit);
          setErrorMsg("");
        }
      } catch (err) {
        setErrorMsg(err.message || "Unable to load visit.");
      }
    },
    [targetLanguage]
  );

  const loadInitialData = useCallback(async () => {
    try {
      const [patientsRes, visitsRes] = await Promise.all([
        apiRequest("/api/visits/patients"),
        apiRequest("/api/visits"),
      ]);

      const patientList = patientsRes.patients || [];
      const visitList = visitsRes.visits || [];

      setPatients(patientList);
      setVisits(visitList);

      if (!newPatientId && patientList.length > 0) {
        const preferred =
          patientList.find((p) => p.patientCode === "PAT-103") || patientList[0];
        setNewPatientId(preferred._id);
      }

      if (visitList.length > 0) {
        const currentId =
          selectedVisitId && visitList.some((v) => v._id === selectedVisitId)
            ? selectedVisitId
            : visitList[0]._id;
        setSelectedVisitId(currentId);
      } else {
        setSelectedVisitId("");
        setActiveVisit(null);
      }
    } catch (err) {
      setErrorMsg(err.message || "Failed to load consultation workspace.");
    }
  }, [newPatientId, selectedVisitId]);

  useEffect(() => {
    loadInitialData();
  }, [loadInitialData]);

  const {
    remoteAudioRef,
    isMuted,
    peerState,
    initiateCall,
    hangUp,
    toggleMute,
    syncFromPolledVisit,
  } = useWebRTCCall({
    role: "doctor",
    onCallNotice: (msg) => {
      setNotice(msg);
      setErrorMsg("");
    },
    onCallError: (err) => setErrorMsg(err),
    onRefreshVisit: () => {
      if (selectedVisitId) loadSelectedVisit(selectedVisitId);
    },
  });

  // Poll selected visit & sync WebRTC signaling
  useEffect(() => {
    if (!selectedVisitId) return;
    loadSelectedVisit(selectedVisitId);

    const timer = setInterval(async () => {
      try {
        const [visitRes, listRes] = await Promise.all([
          apiRequest(
            `/api/visits/${selectedVisitId}?targetLanguage=${encodeURIComponent(targetLanguage)}`
          ),
          apiRequest("/api/visits"),
        ]);
        if (visitRes?.visit) {
          setActiveVisit(visitRes.visit);
          syncFromPolledVisit(visitRes.visit);
        }
        if (listRes?.visits) {
          setVisits(listRes.visits);
        }
      } catch {
        // ignore transient poll hiccup
      }
    }, 1500);

    return () => clearInterval(timer);
  }, [selectedVisitId, targetLanguage, loadSelectedVisit, syncFromPolledVisit]);

  // Keep SOAP form aligned when switching visits or when consent purges data
  useEffect(() => {
    if (!activeVisit) {
      setSoapFields({ subjective: "", objective: "", assessment: "", plan: "", patientSummary: "" });
      return;
    }

    if (activeVisit.consentStatus !== "GRANTED" && activeVisit.status !== "APPROVED") {
      setSoapFields({ subjective: "", objective: "", assessment: "", plan: "", patientSummary: "" });
      return;
    }

    const src =
      activeVisit.status === "APPROVED" && activeVisit.approvedSoap?.approvedAt
        ? activeVisit.approvedSoap
        : activeVisit.soapDraft || {};

    setSoapFields((prev) => ({
      subjective: src.subjective || "",
      objective: src.objective || "",
      assessment: src.assessment || "",
      plan: src.plan || "",
      patientSummary: activeVisit.approvedSoap?.patientSummary || prev.patientSummary || "",
    }));
  }, [
    activeVisit?._id,
    activeVisit?.consentStatus,
    activeVisit?.zeroStoragePurgedAt,
    activeVisit?.soapDraft?.subjective,
    activeVisit?.soapDraft?.objective,
    activeVisit?.soapDraft?.assessment,
    activeVisit?.soapDraft?.plan,
    activeVisit?.status,
  ]);

  useEffect(() => {
    if (activeTab === "audit") {
      apiRequest("/api/admin/audit-logs")
        .then((data) => setAuditData(data))
        .catch((err) => setErrorMsg(err.message));
    }
  }, [activeTab]);

  const handleStartVisit = async () => {
    if (!newPatientId) return;
    setLoadingAction(true);
    setErrorMsg("");
    try {
      const res = await apiRequest("/api/visits", {
        method: "POST",
        body: JSON.stringify({ patientId: newPatientId, visitType: newVisitType }),
      });
      await loadInitialData();
      setSelectedVisitId(res.visit._id);
      setActiveVisit(res.visit);
      setNotice("New visit session started. Awaiting dual consent before recording speech.");
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setLoadingAction(false);
    }
  };

  const handleToggleConsent = async () => {
    if (!activeVisit) return;
    const nextGrant = !activeVisit.doctorConsent;
    setLoadingAction(true);
    setErrorMsg("");
    try {
      const res = await apiRequest(`/api/visits/${activeVisit._id}/consent`, {
        method: "POST",
        body: JSON.stringify({ granted: nextGrant }),
      });
      setActiveVisit(res.visit);
      setNotice(
        nextGrant
          ? "Doctor consent granted."
          : "Doctor consent revoked. Unapproved transcripts, subtitles, and SOAP drafts purged (zero storage)."
      );
      loadInitialData();
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setLoadingAction(false);
    }
  };

  const handleWithdrawAndPurge = async () => {
    if (!activeVisit) return;
    setLoadingAction(true);
    setErrorMsg("");
    try {
      const res = await apiRequest(`/api/visits/${activeVisit._id}/withdraw-purge`, {
        method: "POST",
      });
      setActiveVisit(res.visit);
      setNotice("Visit withdrawn and all unapproved buffers purged with zero retention.");
      loadInitialData();
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setLoadingAction(false);
    }
  };

  const uploadAudioBlob = async (blob, filename = "doctor-turn.webm") => {
    if (!activeVisit) return;
    setLoadingAction(true);
    setErrorMsg("");
    try {
      const formData = new FormData();
      formData.append("audio", blob, filename);
      formData.append("speakerRole", "doctor");
      formData.append("targetLanguage", targetLanguage);

      const res = await apiRequest(`/api/visits/${activeVisit._id}/audio-turn`, {
        method: "POST",
        body: formData,
      });
      if (res?.visit) {
        setActiveVisit(res.visit);
      }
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
      setErrorMsg("Dual consent must be GRANTED before capturing speech.");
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
        if (evt.data && evt.data.size > 0) {
          micChunksRef.current.push(evt.data);
        }
      };

      recorder.onstop = async () => {
        const blob = new Blob(micChunksRef.current, { type: recorder.mimeType || "audio/webm" });
        micChunksRef.current = [];
        if (micStreamRef.current) {
          micStreamRef.current.getTracks().forEach((t) => t.stop());
          micStreamRef.current = null;
        }
        if (blob.size > 0) {
          await uploadAudioBlob(blob, "doctor-live-mic.webm");
        }
      };

      recorder.start();
      setIsCapturingMic(true);
      setNotice("Recording live microphone turn... Click again to send to Sarvam AI.");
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
      const res = await apiRequest(`/api/visits/${activeVisit._id}/text-turn`, {
        method: "POST",
        body: JSON.stringify({
          text: turnText.trim(),
          speakerRole: turnSpeaker,
          targetLanguage,
        }),
      });
      setTurnText("");
      if (res?.visit) setActiveVisit(res.visit);
      if (res?.turn?.switchedFromLanguage) {
        setNotice(
          `Sarvam AI autonomous language switch: ${res.turn.switchedFromLanguage} -> ${res.turn.detectedLanguage}`
        );
      }
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setLoadingAction(false);
    }
  };

  const handleGenerateSoap = async () => {
    if (!activeVisit) return;
    setLoadingAction(true);
    setErrorMsg("");
    try {
      const res = await apiRequest(`/api/visits/${activeVisit._id}/soap/generate`, {
        method: "POST",
      });
      setActiveVisit(res.visit);
      if (res.patientSummarySuggestion) {
        setSoapFields((prev) => ({ ...prev, patientSummary: res.patientSummarySuggestion }));
      }
      setNotice("English SOAP draft refreshed via Sarvam AI.");
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setLoadingAction(false);
    }
  };

  const handleApproveSoap = async () => {
    if (!activeVisit) return;
    setLoadingAction(true);
    setErrorMsg("");
    try {
      const res = await apiRequest(`/api/visits/${activeVisit._id}/soap/approve`, {
        method: "POST",
        body: JSON.stringify({ ...soapFields, approve: true }),
      });
      setActiveVisit(res.visit);
      setNotice("English SOAP note approved and shared to Patient Portal.");
      loadInitialData();
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setLoadingAction(false);
    }
  };

  const handleDownloadArchive = async () => {
    if (!activeVisit) return;
    try {
      await downloadDoctorSoapArchive(
        activeVisit._id,
        `SOAP_Archive_${activeVisit.patientId?.patientCode || activeVisit._id}.txt`
      );
    } catch (err) {
      setErrorMsg(err.message);
    }
  };

  const statusPillClass = (status) => {
    if (status === "APPROVED") return "pill pill-green";
    if (status === "PURGED") return "pill pill-red";
    return "pill pill-purple";
  };

  const callStatus = activeVisit?.callState?.status || "DISCONNECTED";
  const isCallActive = callStatus === "RINGING" || callStatus === "CONNECTED";

  return (
    <div>
      {/* Hidden audio element for two-way WebRTC voice playback */}
      <audio ref={remoteAudioRef} autoPlay playsInline style={{ display: "none" }} />

      <header className="topbar">
        <div className="topbar-brand">
          <h1>Convo Assistant · Doctor Portal</h1>
          <p>
            {user.name} · {user.specialty || "Primary Care"}
          </p>
        </div>

        <div className="topbar-tabs">
          <button
            type="button"
            className={`tab-btn ${activeTab === "consultation" ? "active" : ""}`}
            onClick={() => setActiveTab("consultation")}
          >
            <Users size={15} /> Consultation &amp; SOAP
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === "audit" ? "active" : ""}`}
            onClick={() => setActiveTab("audit")}
          >
            <ShieldCheck size={15} /> Audit &amp; Metrics
          </button>
        </div>

        <button type="button" className="btn btn-outline" onClick={onLogout}>
          <LogOut size={15} /> Sign Out
        </button>
      </header>

      {activeTab === "audit" ? (
        <main className="patient-shell">
          <section className="card">
            <div className="card-title-row">
              <h2 className="card-title">
                <ShieldCheck size={18} color="#6d28d9" /> Zero-Storage &amp; Sarvam AI Metrics
              </h2>
              <span className="pill pill-purple">
                {auditData.metrics?.audioStoragePolicy || "ZERO_STORAGE"}
              </span>
            </div>
            <div className="pill-row">
              <span className="pill pill-purple">
                Total Visits: {auditData.metrics?.totalVisits ?? 0}
              </span>
              <span className="pill pill-green">
                Consent Granted: {auditData.metrics?.grantedConsentVisits ?? 0}
              </span>
              <span className="pill pill-green">
                Approved SOAP: {auditData.metrics?.approvedVisits ?? 0}
              </span>
              <span className="pill pill-red">
                Purged Visits: {auditData.metrics?.purgedVisits ?? 0}
              </span>
              <span className="pill pill-purple">
                Speech/Translation: {auditData.metrics?.speechProvider || "Sarvam AI Only"}
              </span>
            </div>
          </section>

          <section className="card">
            <h2 className="card-title" style={{ marginBottom: 12 }}>
              Recent Audit Trail
            </h2>
            <div className="visit-list">
              {(auditData.logs || []).map((log) => (
                <div key={log._id} className="subtitle-turn">
                  <div className="subtitle-turn-head">
                    <span className="pill pill-purple">{log.action}</span>
                    <span style={{ color: "var(--text-muted)" }}>
                      {log.actorRole} · {new Date(log.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <div style={{ fontSize: 12.5, color: "var(--text-secondary)" }}>
                    {JSON.stringify(log.details || {})}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </main>
      ) : (
        <main className="workspace-shell">
          {/* Left Sidebar */}
          <aside className="sidebar-stack">
            <section className="card">
              <h2 className="card-title" style={{ marginBottom: 14 }}>
                New Consultation
              </h2>

              <div style={{ marginBottom: 12 }}>
                <label className="field-label" htmlFor="patient-select">
                  Patient
                </label>
                <select
                  id="patient-select"
                  className="select-control"
                  value={newPatientId}
                  onChange={(e) => setNewPatientId(e.target.value)}
                >
                  {patients.map((p) => (
                    <option key={p._id} value={p._id}>
                      {p.patientCode} · {p.name} · {p.availabilityStatus}
                    </option>
                  ))}
                </select>
              </div>

              <div style={{ marginBottom: 14 }}>
                <label className="field-label" htmlFor="visit-type-select">
                  Visit Type
                </label>
                <select
                  id="visit-type-select"
                  className="select-control"
                  value={newVisitType}
                  onChange={(e) => setNewVisitType(e.target.value)}
                >
                  {VISIT_TYPES.map((vt) => (
                    <option key={vt} value={vt}>
                      {vt}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                className="btn btn-primary btn-full"
                onClick={handleStartVisit}
                disabled={loadingAction || !newPatientId}
              >
                Start Visit Session
              </button>
            </section>

            <section className="card">
              <div className="card-title-row">
                <h2 className="card-title">Recent Visits</h2>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={handleDownloadArchive}
                  disabled={!activeVisit}
                >
                  <Download size={13} /> SOAP Archive
                </button>
              </div>

              <div className="visit-list">
                {visits.map((v) => (
                  <button
                    key={v._id}
                    type="button"
                    className={`visit-item ${v._id === selectedVisitId ? "active" : ""}`}
                    onClick={() => {
                      setSelectedVisitId(v._id);
                      setErrorMsg("");
                    }}
                  >
                    <div className="visit-item-top">
                      <span className="visit-item-name">
                        {v.patientId?.name || "Patient"}
                      </span>
                      <span className={statusPillClass(v.status)}>{v.status}</span>
                    </div>
                    <div className="visit-item-meta">
                      {v.visitType} · Dual Consent: {v.consentStatus}
                    </div>
                  </button>
                ))}
              </div>
            </section>
          </aside>

          {/* Right Main Consultation Panel */}
          <section className="main-stack">
            {notice && <div className="banner banner-purple">{notice}</div>}
            {errorMsg && <div className="banner banner-error">{errorMsg}</div>}

            {!activeVisit ? (
              <div className="card">
                <p style={{ margin: 0, color: "var(--text-secondary)" }}>
                  Select a visit from Recent Visits or start a new consultation session.
                </p>
              </div>
            ) : (
              <>
                {/* Visit Header & Call / Consent Controls */}
                <div className="card">
                  <h2 style={{ margin: 0, fontSize: 18, fontWeight: 700 }}>
                    {activeVisit.patientId?.name || "Patient"} (PT)
                  </h2>
                  <p style={{ margin: "4px 0 0", fontSize: 13, color: "var(--text-secondary)" }}>
                    {activeVisit.visitType} · Autonomous Language Detection (Sarvam AI) · Doctor:{" "}
                    {activeVisit.doctorId?.name || user.name}
                  </p>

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
                        activeVisit.patientConsent ? "pill-green" : "pill-purple"
                      }`}
                    >
                      Patient Consent: {activeVisit.patientConsent ? "GRANTED" : "PENDING"}
                    </span>
                    <span className="pill pill-purple">SOAP Storage: ZERO STORAGE</span>
                    <span className={statusPillClass(activeVisit.status)}>
                      {activeVisit.status}
                    </span>
                    {(activeVisit.detectedLanguages || []).map((lang) => (
                      <span key={lang} className="pill pill-purple">
                        Detected: {lang}
                      </span>
                    ))}
                  </div>

                  <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                    {!isCallActive ? (
                      <button
                        type="button"
                        className="btn btn-outline-purple"
                        onClick={() => initiateCall(activeVisit._id)}
                      >
                        <Phone size={15} /> Call
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="btn btn-outline-purple"
                          onClick={toggleMute}
                        >
                          {isMuted ? <MicOff size={15} /> : <Mic size={15} />}
                          {isMuted ? "Unmute" : "Mute"}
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

                    <button
                      type="button"
                      className="btn btn-outline"
                      onClick={handleToggleConsent}
                      disabled={loadingAction}
                    >
                      {activeVisit.doctorConsent ? (
                        <>
                          <ShieldAlert size={15} /> Revoke Consent
                        </>
                      ) : (
                        <>
                          <ShieldCheck size={15} /> Re-Consent (Grant)
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={handleWithdrawAndPurge}
                      disabled={loadingAction}
                    >
                      <Trash2 size={15} /> Withdraw &amp; Purge Visit
                    </button>
                  </div>
                </div>

                {/* Live Bidirectional Subtitles (Sarvam AI Only) */}
                <div className="card">
                  <div className="card-title-row">
                    <h3 className="card-title">
                      <Languages size={17} color="#6d28d9" />
                      <span className="live-badge">Live</span>
                      Bidirectional Subtitles (Doctor &amp; Patient)
                    </h3>
                    <span className="pill pill-purple">Sarvam AI Autonomous LID</span>
                  </div>

                  <div className="subtitle-controls">
                    <select
                      className="select-control"
                      style={{ width: "auto", minWidth: 210 }}
                      value={targetLanguage}
                      onChange={(e) => setTargetLanguage(e.target.value)}
                      aria-label="Subtitle target language"
                    >
                      {LANGUAGES.map((l) => (
                        <option key={l.code} value={l.code}>
                          Translate to: {l.label}
                        </option>
                      ))}
                    </select>

                    <select
                      className="select-control"
                      style={{ width: "auto", minWidth: 180 }}
                      value={displayMode}
                      onChange={(e) => setDisplayMode(e.target.value)}
                      aria-label="Subtitle display mode"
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
                      Consent is off: zero transcript or SOAP data is stored while consent is
                      pending or revoked.
                    </div>
                  ) : (
                    <>
                      <div className="subtitle-box">
                        {(activeVisit.subtitles || []).length === 0 ? (
                          <div style={{ color: "var(--text-muted)", fontSize: 13 }}>
                            Dual consent active. Capture live microphone audio, upload audio, or
                            send a turn below—Sarvam AI will detect the spoken language autonomously
                            on every turn.
                          </div>
                        ) : (
                          (activeVisit.subtitles || []).map((sub) => (
                            <div key={sub.id} className="subtitle-turn">
                              <div className="subtitle-turn-head">
                                <span style={{ fontWeight: 700, color: "var(--purple-700)" }}>
                                  {sub.speakerLabel}
                                </span>
                                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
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
                                <div style={{ fontSize: 13.5, color: "var(--text-primary)" }}>
                                  {sub.originalText}
                                </div>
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
                        style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}
                      >
                        <select
                          className="select-control"
                          style={{ width: 130 }}
                          value={turnSpeaker}
                          onChange={(e) => setTurnSpeaker(e.target.value)}
                        >
                          <option value="doctor">Doctor</option>
                          <option value="patient">Patient</option>
                        </select>
                        <input
                          type="text"
                          className="input-control"
                          style={{ flex: 1, minWidth: 220 }}
                          placeholder="Type multilingual turn to test Sarvam AI LID & dynamic switch..."
                          value={turnText}
                          onChange={(e) => setTurnText(e.target.value)}
                        />
                        <button
                          type="submit"
                          className="btn btn-primary"
                          disabled={loadingAction || !turnText.trim()}
                        >
                          <Send size={14} /> Send Turn
                        </button>
                      </form>
                    </>
                  )}
                </div>

                {/* Role-Labeled Dialogue Summary (Read-Only) */}
                <div className="card">
                  <div className="card-title-row">
                    <h3 className="card-title">
                      <FileText size={17} color="#6d28d9" />
                      Role-Labeled Dialogue Summary (Read-Only Record)
                    </h3>
                    <span className="pill pill-purple">Non-Editable</span>
                  </div>

                  <div className="dialogue-box">
                    {activeVisit.consentStatus === "GRANTED" && activeVisit.dialogueSummary
                      ? activeVisit.dialogueSummary
                      : "Doctor: ...\nPatient: ..."}
                  </div>
                </div>

                {/* English Clinical SOAP Note */}
                <div className="card">
                  <div className="card-title-row">
                    <h3 className="card-title">
                      <CheckCircle2 size={17} color="#6d28d9" />
                      English Clinical SOAP Note
                    </h3>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="btn btn-outline-purple btn-sm"
                        onClick={handleGenerateSoap}
                        disabled={
                          loadingAction ||
                          activeVisit.consentStatus !== "GRANTED" ||
                          (activeVisit.dialogues || []).length === 0
                        }
                      >
                        <RefreshCw size={13} /> Generate / Refresh SOAP
                      </button>
                      <button
                        type="button"
                        className="btn btn-outline btn-sm"
                        onClick={handleDownloadArchive}
                      >
                        <Download size={13} /> Download SOAP Archive
                      </button>
                    </div>
                  </div>

                  <div className="soap-grid">
                    <div>
                      <label className="field-label">Subjective (English)</label>
                      <textarea
                        className="textarea-control"
                        value={soapFields.subjective}
                        onChange={(e) =>
                          setSoapFields((p) => ({ ...p, subjective: e.target.value }))
                        }
                      />
                    </div>
                    <div>
                      <label className="field-label">Objective (English)</label>
                      <textarea
                        className="textarea-control"
                        value={soapFields.objective}
                        onChange={(e) =>
                          setSoapFields((p) => ({ ...p, objective: e.target.value }))
                        }
                      />
                    </div>
                    <div>
                      <label className="field-label">Assessment (English)</label>
                      <textarea
                        className="textarea-control"
                        value={soapFields.assessment}
                        onChange={(e) =>
                          setSoapFields((p) => ({ ...p, assessment: e.target.value }))
                        }
                      />
                    </div>
                    <div>
                      <label className="field-label">Plan (English)</label>
                      <textarea
                        className="textarea-control"
                        value={soapFields.plan}
                        onChange={(e) =>
                          setSoapFields((p) => ({ ...p, plan: e.target.value }))
                        }
                      />
                    </div>
                  </div>

                  <div style={{ marginTop: 12 }}>
                    <label className="field-label">Approved Patient Summary (English)</label>
                    <textarea
                      className="textarea-control"
                      placeholder="Plain-language English instructions shown in the Patient Portal..."
                      value={soapFields.patientSummary}
                      onChange={(e) =>
                        setSoapFields((p) => ({ ...p, patientSummary: e.target.value }))
                      }
                    />
                  </div>

                  <div style={{ marginTop: 14, display: "flex", justifyContent: "flex-end" }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={handleApproveSoap}
                      disabled={loadingAction || activeVisit.consentStatus !== "GRANTED"}
                    >
                      <CheckCircle2 size={15} /> Approve &amp; Save English SOAP
                    </button>
                  </div>
                </div>
              </>
            )}
          </section>
        </main>
      )}
    </div>
  );
}
