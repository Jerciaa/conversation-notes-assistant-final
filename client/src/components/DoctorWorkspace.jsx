import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Calendar,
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
  Volume2,
} from "lucide-react";
import { apiRequest, downloadDoctorSoapArchive } from "../api";
import { useWebRTCCall } from "../hooks/useWebRTCCall";
import { useAutoSpeechCapture } from "../hooks/useAutoSpeechCapture";

const VISIT_TYPES = [
  "Primary Care Follow-up",
  "Urgent Teleconsultation",
  "Chronic Care Review",
  "Medication Check",
];

const PREFERRED_LANGUAGES = [
  { code: "auto", label: "Auto (Detect from Speech)" },
  { code: "en-IN", label: "English (en-IN)" },
  { code: "hi-IN", label: "Hindi (hi-IN)" },
  { code: "ta-IN", label: "Tamil (ta-IN)" },
  { code: "ml-IN", label: "Malayalam (ml-IN)" },
  { code: "te-IN", label: "Telugu (te-IN)" },
  { code: "kn-IN", label: "Kannada (kn-IN)" },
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

  const [targetLanguage, setTargetLanguage] = useState("auto");
  const [displayMode, setDisplayMode] = useState("both");
  const [autoCaptionsEnabled, setAutoCaptionsEnabled] = useState(true);

  const [notice, setNotice] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [loadingAction, setLoadingAction] = useState(false);

  const [soapFields, setSoapFields] = useState({
    subjective: "",
    objective: "",
    assessment: "",
    plan: "",
    patientSummary: "",
    followUpDate: "",
  });
  const [sidebarTab, setSidebarTab] = useState("recent");

  // Manual single-turn Mic Capture (when not using auto call captions)
  const [isCapturingMic, setIsCapturingMic] = useState(false);
  const micRecorderRef = useRef(null);
  const micStreamRef = useRef(null);
  const micChunksRef = useRef([]);
  const fileInputRef = useRef(null);
  const [turnText, setTurnText] = useState("");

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
    localStream,
    isMuted,
    peerState,
    remoteStreamReady,
    audioPlaybackBlocked,
    retryPlayRemoteAudio,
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

  const callStatus = activeVisit?.callState?.status || "DISCONNECTED";
  const isCallActive = callStatus === "RINGING" || callStatus === "CONNECTED";

  const { isListening: isAutoListening, isUploading: isAutoUploading, speechLevel } =
    useAutoSpeechCapture({
      enabled:
        autoCaptionsEnabled &&
        callStatus === "CONNECTED" &&
        activeVisit?.consentStatus === "GRANTED" &&
        !isCapturingMic,
      visitId: activeVisit?._id,
      role: "doctor",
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

  // Poll visits & active visit every 800ms for low-latency WebRTC signaling & live subtitles
  useEffect(() => {
    const timer = setInterval(async () => {
      try {
        const listRes = await apiRequest("/api/visits");
        if (listRes?.visits) {
          setVisits(listRes.visits);
        }
        if (selectedVisitId) {
          const visitRes = await apiRequest(
            `/api/visits/${selectedVisitId}?targetLanguage=${encodeURIComponent(targetLanguage)}`
          );
          if (visitRes?.visit) {
            setActiveVisit(visitRes.visit);
            syncFromPolledVisit(visitRes.visit);
          }
        }
      } catch {
        // ignore transient poll hiccup
      }
    }, 800);

    return () => clearInterval(timer);
  }, [selectedVisitId, targetLanguage, syncFromPolledVisit]);

  useEffect(() => {
    if (selectedVisitId) {
      loadSelectedVisit(selectedVisitId);
    }
  }, [selectedVisitId, targetLanguage, loadSelectedVisit]);

  // Keep English SOAP draft editor synced with activeVisit and cleared on consent purge
  useEffect(() => {
    if (!activeVisit) {
      setSoapFields({
        subjective: "",
        objective: "",
        assessment: "",
        plan: "",
        patientSummary: "",
        followUpDate: "",
      });
      return;
    }

    if (activeVisit.consentStatus !== "GRANTED" && activeVisit.status !== "APPROVED") {
      setSoapFields({
        subjective: "",
        objective: "",
        assessment: "",
        plan: "",
        patientSummary: "",
        followUpDate: "",
      });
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
      followUpDate: activeVisit.followUpDate || prev.followUpDate || "",
    }));
  }, [
    activeVisit?._id,
    activeVisit?.consentStatus,
    activeVisit?.zeroStoragePurgedAt,
    activeVisit?.followUpDate,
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

  const handlePreferredLanguageChange = async (nextLang) => {
    setTargetLanguage(nextLang);
    if (!activeVisit?._id) return;
    try {
      const res = await apiRequest(`/api/visits/${activeVisit._id}/preferred-language`, {
        method: "POST",
        body: JSON.stringify({ language: nextLang }),
      });
      if (res?.visit) setActiveVisit(res.visit);
    } catch {
      // non-fatal
    }
  };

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
      setNotice(
        "New visit session created. Click 'Call' to ring the patient, then grant dual consent to start Sarvam AI live notes & English SOAP."
      );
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
          ? res.visit.consentStatus === "GRANTED"
            ? "Dual consent GRANTED. Sarvam AI live subtitles and English SOAP note recording are now active."
            : "Doctor consent granted. Waiting for patient consent on Patient Portal."
          : "Doctor consent revoked. All unapproved notes, subtitles, and SOAP drafts vanished (zero storage); active call stays connected."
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
      formData.append("targetLanguage", targetLanguage);

      const res = await apiRequest(`/api/visits/${activeVisit._id}/audio-turn`, {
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
          await uploadAudioBlob(blob, "doctor-live-mic.webm");
        }
      };

      recorder.start();
      setIsCapturingMic(true);
      setNotice("Recording Doctor voice turn... Click again to send to Sarvam AI.");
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
          speakerRole: "doctor",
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
      setSoapFields((prev) => ({
        ...prev,
        ...(res.patientSummarySuggestion ? { patientSummary: res.patientSummarySuggestion } : {}),
        ...(res.followUpSuggestion ? { followUpDate: res.followUpSuggestion } : {}),
      }));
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

  const handleRejectSoap = async () => {
    if (!activeVisit) return;
    setLoadingAction(true);
    setErrorMsg("");
    try {
      const res = await apiRequest(`/api/visits/${activeVisit._id}/soap/reject`, {
        method: "POST",
      });
      setActiveVisit(res.visit);
      setSoapFields({
        subjective: "",
        objective: "",
        assessment: "",
        plan: "",
        patientSummary: "",
        followUpDate: "",
      });
      setNotice("Note rejected and discarded. Only the consultation call record is kept.");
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
    if (status === "PURGED" || status === "REJECTED") return "pill pill-red";
    return "pill pill-purple";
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
          <aside className="sidebar-stack">
            <section className="card">
              <h2 className="card-title" style={{ marginBottom: 14 }}>
                New Consultation
              </h2>

              <div style={{ marginBottom: 12 }}>
                <label className="field-label" htmlFor="patient-select">
                  Patient (Synced with Login Directory)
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
                <h2 className="card-title">Consultations</h2>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={handleDownloadArchive}
                  disabled={!activeVisit}
                >
                  <Download size={13} /> SOAP Archive
                </button>
              </div>

              <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
                <button
                  type="button"
                  className={`btn btn-sm ${
                    sidebarTab === "recent" ? "btn-primary" : "btn-outline"
                  }`}
                  onClick={() => setSidebarTab("recent")}
                >
                  Recent Visits
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${
                    sidebarTab === "future" ? "btn-primary" : "btn-outline"
                  }`}
                  onClick={() => setSidebarTab("future")}
                >
                  <Calendar size={13} /> Future Dates (
                  {visits.filter((v) => v.followUpDate).length})
                </button>
              </div>

              {sidebarTab === "recent" ? (
                <div className="visit-list">
                  {visits.length === 0 ? (
                    <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)" }}>
                      No visits yet. Select a patient above and click Start Visit Session.
                    </p>
                  ) : (
                    visits.map((v) => (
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
                          {v.visitType} · {new Date(v.createdAt).toLocaleDateString()}
                          {v.status === "APPROVED" && v.followUpDate
                            ? ` · Follow-up: ${v.followUpDate}`
                            : ""}
                        </div>
                      </button>
                    ))
                  )}
                </div>
              ) : (
                <div className="visit-list">
                  {visits.filter((v) => v.followUpDate).length === 0 ? (
                    <p style={{ margin: 0, fontSize: 13, color: "var(--text-muted)" }}>
                      No future consultation dates scheduled yet.
                    </p>
                  ) : (
                    visits
                      .filter((v) => v.followUpDate)
                      .map((v) => (
                        <button
                          key={v._id}
                          type="button"
                          className={`visit-item ${v._id === selectedVisitId ? "active" : ""}`}
                          onClick={() => setSelectedVisitId(v._id)}
                        >
                          <div className="visit-item-top">
                            <span className="visit-item-name">
                              {v.patientId?.name || "Patient"}
                            </span>
                            <span className="pill pill-purple">{v.followUpDate}</span>
                          </div>
                          <div className="visit-item-meta">{v.visitType}</div>
                        </button>
                      ))
                  )}
                </div>
              )}
            </section>
          </aside>

          <section className="main-stack">
            {notice && <div className="banner banner-purple">{notice}</div>}
            {errorMsg && <div className="banner banner-error">{errorMsg}</div>}

            {audioPlaybackBlocked && (
              <div className="banner banner-error" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                <span>Browser blocked remote patient audio autoplay. Click to hear voice:</span>
                <button type="button" className="btn btn-primary btn-sm" onClick={retryPlayRemoteAudio}>
                  <Volume2 size={14} /> Enable Patient Audio
                </button>
              </div>
            )}

            {!activeVisit ? (
              <div className="card">
                <p style={{ margin: 0, color: "var(--text-secondary)" }}>
                  Select a patient on the left and click <strong>Start Visit Session</strong> to
                  begin a consultation.
                </p>
              </div>
            ) : (
              <>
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
                      {peerState === "CONNECTED" && remoteStreamReady ? " · TWO-WAY VOICE LIVE" : ""}
                    </span>
                    <span
                      className={`pill ${
                        activeVisit.doctorConsent ? "pill-green" : "pill-amber"
                      }`}
                    >
                      Doctor Consent: {activeVisit.doctorConsent ? "GRANTED" : "NOT GRANTED"}
                    </span>
                    <span
                      className={`pill ${
                        activeVisit.patientConsent ? "pill-green" : "pill-amber"
                      }`}
                    >
                      Patient Consent: {activeVisit.patientConsent ? "GRANTED" : "PENDING"}
                    </span>
                    <span
                      className={`pill ${
                        activeVisit.consentStatus === "GRANTED" ? "pill-green" : "pill-purple"
                      }`}
                    >
                      Dual Consent: {activeVisit.consentStatus}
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
                        className="btn btn-primary"
                        onClick={() => initiateCall(activeVisit._id)}
                      >
                        <Phone size={15} /> Call Patient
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
                      className={`btn ${
                        activeVisit.doctorConsent ? "btn-outline" : "btn-outline-purple"
                      }`}
                      onClick={handleToggleConsent}
                      disabled={loadingAction}
                    >
                      {activeVisit.doctorConsent ? (
                        <>
                          <ShieldAlert size={15} /> Revoke Consent
                        </>
                      ) : (
                        <>
                          <ShieldCheck size={15} />{" "}
                          {activeVisit.consentStatus === "REVOKED"
                            ? "Re-Consent (Grant)"
                            : "Grant Consent"}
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
                      aria-label="Doctor preferred language"
                    >
                      {PREFERRED_LANGUAGES.map((l) => (
                        <option key={l.code} value={l.code}>
                          My Language: {l.label}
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
                      Consent is {activeVisit.consentStatus.toLowerCase()}: zero transcript or SOAP
                      data is stored. Connect the call and grant both Doctor &amp; Patient consent to
                      start Sarvam AI live subtitles and English SOAP generation.
                    </div>
                  ) : (
                    <>
                      <div className="subtitle-box">
                        {(activeVisit.subtitles || []).length === 0 ? (
                          <div style={{ color: "var(--text-muted)", fontSize: 13 }}>
                            Dual consent granted. Speak into your microphone (Doctor portal turns are
                            labeled <strong>Doctor:</strong> and Patient portal turns are labeled{" "}
                            <strong>Patient:</strong>)—Sarvam AI detects spoken languages
                            automatically and translates live into your selected language.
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
                        style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}
                      >
                        <input
                          type="text"
                          className="input-control"
                          style={{ flex: 1, minWidth: 220 }}
                          placeholder="Optional: type a Doctor message in any language (labeled Doctor:)..."
                          value={turnText}
                          onChange={(e) => setTurnText(e.target.value)}
                        />
                        <button
                          type="submit"
                          className="btn btn-primary"
                          disabled={loadingAction || !turnText.trim()}
                        >
                          <Send size={14} /> Send as Doctor
                        </button>
                      </form>
                    </>
                  )}
                </div>

                {/* Role-Labeled Dialogue Summary (Strictly English Only, Read-Only) */}
                {(activeVisit.status === "APPROVED" ||
                  (activeVisit.consentStatus === "GRANTED" &&
                    activeVisit.status !== "REJECTED" &&
                    activeVisit.status !== "PURGED")) && (
                  <div className="card">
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
                  </div>
                )}

                {(activeVisit.status === "REJECTED" || activeVisit.status === "PURGED") &&
                  callStatus !== "CONNECTED" && (
                    <div className="banner banner-purple">
                      Consultation call recorded. Unapproved/rejected notes were discarded (only
                      edited and approved notes are stored).
                    </div>
                  )}

                {/* English Clinical SOAP Note */}
                <div className="card">
                  <div className="card-title-row">
                    <h3 className="card-title">
                      <CheckCircle2 size={17} color="#6d28d9" />
                      English Clinical SOAP Note (Strictly English)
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

                  <div style={{ marginTop: 12 }}>
                    <label className="field-label" htmlFor="followup-date-input">
                      Future Consultation / Follow-Up Date (Optional)
                    </label>
                    <input
                      id="followup-date-input"
                      type="text"
                      className="input-control"
                      placeholder="e.g., 2026-12-21 or In 1 week"
                      value={soapFields.followUpDate}
                      onChange={(e) =>
                        setSoapFields((p) => ({ ...p, followUpDate: e.target.value }))
                      }
                    />
                  </div>

                  <div style={{ marginTop: 14, display: "flex", justifyContent: "flex-end", gap: 10, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={handleRejectSoap}
                      disabled={loadingAction}
                    >
                      <Trash2 size={15} /> Reject Note
                    </button>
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
