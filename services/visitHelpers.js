const crypto = require("crypto");
const Patient = require("../models/Patient");
const { generateEnglishSoapNote, translateTextWithSarvam } = require("./aiService");

function formatRoleDialogueSummary(dialogues = []) {
  return dialogues
    .map((d) => `${d.speakerLabel}: ${d.englishText || d.originalText}`)
    .join("\n");
}

function formatTranscript(dialogues = []) {
  return dialogues
    .map((d) => {
      const langTag =
        d.detectedLanguage && d.detectedLanguage !== "en-IN"
          ? `${d.detectedLanguage} -> en-IN`
          : d.detectedLanguage || "en-IN";
      return `${d.speakerLabel} (${langTag}): ${d.englishText || d.originalText}`;
    })
    .join("\n");
}

async function appendTurnToVisit(visit, turn) {
  if (!visit || visit.consentStatus !== "GRANTED" || !turn) {
    return visit;
  }

  visit.subtitles.push(turn);
  visit.dialogues.push({
    speakerRole: turn.speakerRole,
    speakerLabel: turn.speakerLabel,
    originalText: turn.originalText,
    englishText: turn.englishText,
    detectedLanguage: turn.detectedLanguage,
    switchedFromLanguage: turn.switchedFromLanguage || null,
    timestamp: turn.timestamp || new Date(),
  });

  if (!visit.detectedLanguages.includes(turn.detectedLanguage)) {
    visit.detectedLanguages.push(turn.detectedLanguage);
  }

  visit.lastSpeakerLanguages = {
    ...(visit.lastSpeakerLanguages || {}),
    [turn.speakerRole]: turn.detectedLanguage,
  };

  visit.dialogueSummary = formatRoleDialogueSummary(visit.dialogues);
  visit.transcript = formatTranscript(visit.dialogues);
  visit.zeroStoragePurgedAt = null;

  const soap = await generateEnglishSoapNote(visit.dialogues, visit.visitType);
  visit.soapDraft = {
    subjective: soap.subjective,
    objective: soap.objective,
    assessment: soap.assessment,
    plan: soap.plan,
  };

  if (visit.status === "PURGED") {
    visit.status = "IN_PROGRESS";
  }

  visit.markModified("subtitles");
  visit.markModified("dialogues");
  visit.markModified("detectedLanguages");
  visit.markModified("lastSpeakerLanguages");
  visit.markModified("soapDraft");

  return visit;
}

async function translateVisitSubtitlesForTarget(visitDoc, targetLanguage = "en-IN") {
  const subtitles = visitDoc?.subtitles || [];
  if (!Array.isArray(subtitles) || subtitles.length === 0) return [];

  let dirty = false;
  const results = [];

  for (let i = 0; i < subtitles.length; i += 1) {
    const sub = subtitles[i];
    const plain = typeof sub.toObject === "function" ? sub.toObject() : { ...sub };
    const cachedMap = plain.translations && typeof plain.translations === "object" ? plain.translations : {};

    if (targetLanguage === "en-IN") {
      plain.translatedText = plain.englishText || plain.originalText;
      plain.targetLanguage = "en-IN";
    } else if (plain.detectedLanguage === targetLanguage) {
      plain.translatedText = plain.originalText;
      plain.targetLanguage = targetLanguage;
    } else if (cachedMap[targetLanguage]) {
      plain.translatedText = cachedMap[targetLanguage];
      plain.targetLanguage = targetLanguage;
    } else {
      const translated = await translateTextWithSarvam(
        plain.originalText,
        plain.detectedLanguage,
        targetLanguage
      );
      plain.translatedText = translated;
      plain.targetLanguage = targetLanguage;
      plain.translations = { ...cachedMap, [targetLanguage]: translated };

      if (visitDoc.subtitles?.[i]) {
        visitDoc.subtitles[i].translations = plain.translations;
        dirty = true;
      }
    }
    results.push(plain);
  }

  if (dirty && typeof visitDoc.save === "function") {
    visitDoc.markModified("subtitles");
    await visitDoc.save().catch(() => {});
  }

  return results;
}

function getIceServersConfig() {
  if (process.env.ICE_SERVERS_JSON) {
    try {
      const parsed = JSON.parse(process.env.ICE_SERVERS_JSON);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    } catch {
      // fall through to defaults
    }
  }

  const servers = [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "stun:stun2.l.google.com:19302" },
    { urls: "stun:stun.cloudflare.com:3478" },
  ];

  if (process.env.TURN_URL) {
    servers.push({
      urls: process.env.TURN_URL,
      ...(process.env.TURN_USERNAME ? { username: process.env.TURN_USERNAME } : {}),
      ...(process.env.TURN_CREDENTIAL ? { credential: process.env.TURN_CREDENTIAL } : {}),
    });
  }

  return servers;
}

function createNewCallId() {
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `call-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function startCallOffer(visit, { initiatedBy, offer, callId }) {
  if (!offer || !offer.sdp || !offer.type) {
    throw new Error("Valid WebRTC SDP offer is required.");
  }
  const activeCallId = callId || createNewCallId();
  visit.callState = {
    status: "RINGING",
    callId: activeCallId,
    initiatedBy,
    offer,
    answer: null,
    doctorIceCandidates: [],
    patientIceCandidates: [],
    endedBy: null,
    endedAt: null,
    updatedAt: new Date(),
  };
  visit.markModified("callState");
  await visit.save();

  if (visit.patientId) {
    await Patient.findByIdAndUpdate(visit.patientId._id || visit.patientId, {
      availabilityStatus: "IN_CALL",
    });
  }

  return visit.callState;
}

async function submitCallAnswer(visit, { answer, callId }) {
  if (!answer || !answer.sdp || !answer.type) {
    throw new Error("Valid WebRTC SDP answer is required.");
  }
  if (!visit.callState || !visit.callState.offer) {
    throw new Error("No active ringing call offer found.");
  }
  if (callId && visit.callState.callId && callId !== visit.callState.callId) {
    throw new Error("Call ID mismatch with active call.");
  }

  visit.callState.status = "CONNECTED";
  visit.callState.answer = answer;
  visit.callState.endedBy = null;
  visit.callState.endedAt = null;
  visit.callState.updatedAt = new Date();
  visit.markModified("callState");
  await visit.save();

  if (visit.patientId) {
    await Patient.findByIdAndUpdate(visit.patientId._id || visit.patientId, {
      availabilityStatus: "IN_CALL",
    });
  }

  return visit.callState;
}

async function addIceCandidateToVisit(visit, { senderRole, candidate, callId }) {
  if (!candidate) {
    throw new Error("ICE candidate is required.");
  }
  if (!visit.callState || (callId && visit.callState.callId !== callId)) {
    return visit.callState;
  }

  if (senderRole === "doctor") {
    visit.callState.doctorIceCandidates = [
      ...(visit.callState.doctorIceCandidates || []),
      candidate,
    ];
  } else {
    visit.callState.patientIceCandidates = [
      ...(visit.callState.patientIceCandidates || []),
      candidate,
    ];
  }

  visit.callState.updatedAt = new Date();
  visit.markModified("callState");
  await visit.save();
  return visit.callState;
}

async function endOrDeclineCall(visit, { endedBy, mode = "ENDED", callId }) {
  const nextStatus = mode === "DECLINED" ? "DECLINED" : "ENDED";
  // Ignore stale hangup for an already replaced call
  if (callId && visit.callState?.callId && visit.callState.callId !== callId) {
    return visit.callState;
  }

  visit.callState = {
    status: nextStatus,
    callId: visit.callState?.callId || null,
    initiatedBy: visit.callState?.initiatedBy || null,
    offer: null,
    answer: null,
    doctorIceCandidates: [],
    patientIceCandidates: [],
    endedBy,
    endedAt: new Date(),
    updatedAt: new Date(),
  };
  visit.markModified("callState");
  await visit.save();

  if (visit.patientId) {
    await Patient.findByIdAndUpdate(visit.patientId._id || visit.patientId, {
      availabilityStatus: "AVAILABLE_NOW",
    });
  }

  return visit.callState;
}

function buildSoapArchiveText(visit) {
  const patientName = visit.patientId?.name || "Patient";
  const patientCode = visit.patientId?.patientCode || "";
  const doctorName = visit.doctorId?.name || "Doctor";
  const soap = visit.status === "APPROVED" ? visit.approvedSoap : visit.soapDraft;

  return [
    "CONVO NOTES ASSISTANT — CLINICAL SOAP ARCHIVE",
    "================================================",
    `Visit ID: ${visit._id}`,
    `Patient: ${patientName} (${patientCode})`,
    `Doctor: ${doctorName}`,
    `Visit Type: ${visit.visitType}`,
    `Status: ${visit.status}`,
    `Consent Status: ${visit.consentStatus}`,
    `Detected Languages (Sarvam AI): ${(visit.detectedLanguages || []).join(", ") || "None"}`,
    `Approved At: ${visit.approvedSoap?.approvedAt ? new Date(visit.approvedSoap.approvedAt).toISOString() : "Draft / Pending"}`,
    "",
    "--- ENGLISH SOAP NOTE ---",
    `Subjective:\n${soap?.subjective || "(empty)"}`,
    "",
    `Objective:\n${soap?.objective || "(empty)"}`,
    "",
    `Assessment:\n${soap?.assessment || "(empty)"}`,
    "",
    `Plan:\n${soap?.plan || "(empty)"}`,
    "",
    ...(visit.approvedSoap?.patientSummary
      ? [`Patient Summary:\n${visit.approvedSoap.patientSummary}`, ""]
      : []),
    "--- ROLE-LABELED DIALOGUE SUMMARY ---",
    visit.dialogueSummary || "(No dialogue stored — zero-storage active)",
    "",
  ].join("\n");
}

module.exports = {
  appendTurnToVisit,
  translateVisitSubtitlesForTarget,
  getIceServersConfig,
  startCallOffer,
  submitCallAnswer,
  addIceCandidateToVisit,
  endOrDeclineCall,
  buildSoapArchiveText,
};
