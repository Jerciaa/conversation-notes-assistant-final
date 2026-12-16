const crypto = require("crypto");
const Visit = require("../models/Visit");
const Patient = require("../models/Patient");
const {
  buildDeterministicEnglishSoap,
  generateEnglishSoapNote,
  translateTextWithSarvam,
} = require("./aiService");

const pendingSoapTimers = new Map();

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

function refreshSoapDraftInBackground(visitId, visitType) {
  const key = String(visitId);
  if (pendingSoapTimers.has(key)) {
    clearTimeout(pendingSoapTimers.get(key));
  }

  // Trailing debounce (800ms) ensures the latest complete conversation always receives
  // professional third-person Sarvam LLM SOAP synthesis without spamming intermediate chunks
  const timer = setTimeout(async () => {
    pendingSoapTimers.delete(key);
    try {
      const latestVisit = await Visit.findById(visitId);
      if (!latestVisit || latestVisit.consentStatus !== "GRANTED" || !latestVisit.dialogues?.length) {
        return;
      }
      const soap = await generateEnglishSoapNote(latestVisit.dialogues, visitType);
      await Visit.findOneAndUpdate(
        { _id: visitId, consentStatus: "GRANTED" },
        {
          $set: {
            soapDraft: {
              subjective: soap.subjective,
              objective: soap.objective,
              assessment: soap.assessment,
              plan: soap.plan,
              patientSummary: soap.patientSummary,
            },
            ...(soap.followUpDate ? { followUpDate: soap.followUpDate } : {}),
          },
        }
      );
    } catch (err) {
      console.warn("Background SOAP draft refresh warning:", err.message);
    }
  }, 800);

  timer.unref?.();
  pendingSoapTimers.set(key, timer);
}

function buildMergedTranslations(prevSub, turn, mergedEnglish) {
  const prevMap = prevSub.translations && typeof prevSub.translations === "object" ? prevSub.translations : {};
  const nextMap = turn.translations && typeof turn.translations === "object" ? turn.translations : {};
  const merged = { "en-IN": mergedEnglish };

  for (const [lang, nextVal] of Object.entries(nextMap)) {
    if (lang === "en-IN" || !nextVal) continue;
    if (prevMap[lang]) {
      merged[lang] = `${prevMap[lang]} ${nextVal}`.trim();
    } else if (!prevSub.originalText) {
      merged[lang] = nextVal;
    }
  }
  return merged;
}

/**
 * Atomically appends or merges a Sarvam AI turn into Visit only if consentStatus === "GRANTED".
 * Consecutive turns from the same speaker merge into a single continuous paragraph until
 * the other speaker talks/interrupts (starting a new paragraph).
 * SOAP note generation runs asynchronously in the background to keep subtitle latency low.
 */
async function appendTurnToVisit(visit, turn) {
  if (!visit || visit.consentStatus !== "GRANTED" || !turn) {
    return visit;
  }

  const dialogueItem = {
    speakerRole: turn.speakerRole,
    speakerLabel: turn.speakerLabel,
    originalText: turn.originalText,
    englishText: turn.englishText,
    detectedLanguage: turn.detectedLanguage,
    switchedFromLanguage: turn.switchedFromLanguage || null,
    timestamp: turn.timestamp || new Date(),
  };

  let savedVisit = null;
  const currentSubs = Array.isArray(visit.subtitles) ? visit.subtitles : [];
  const lastIdx = currentSubs.length - 1;
  const lastSub = lastIdx >= 0 ? currentSubs[lastIdx] : null;
  const currentDialogues = Array.isArray(visit.dialogues) ? visit.dialogues : [];
  const lastDialogue = currentDialogues[lastIdx] || null;

  if (lastSub && lastDialogue && lastSub.speakerRole === turn.speakerRole) {
    const mergedOriginal = `${lastSub.originalText || ""} ${turn.originalText || ""}`.trim();
    const mergedEnglish = `${lastSub.englishText || lastSub.originalText || ""} ${
      turn.englishText || turn.originalText || ""
    }`.trim();

    const prevLang = lastSub.detectedLanguage || "en-IN";
    const switchedFrom =
      prevLang !== turn.detectedLanguage ? prevLang : lastSub.switchedFromLanguage || null;

    let mergedTargetLang = turn.targetLanguage || lastSub.targetLanguage || "en-IN";
    let mergedTranslated = "";
    if (turn.detectedLanguage !== "en-IN" || prevLang !== "en-IN") {
      mergedTargetLang = "en-IN";
      mergedTranslated = mergedEnglish;
    } else if (
      lastSub.translatedText &&
      turn.translatedText &&
      lastSub.targetLanguage === turn.targetLanguage
    ) {
      mergedTranslated = `${lastSub.translatedText} ${turn.translatedText}`.trim();
    } else {
      mergedTranslated = turn.translatedText || lastSub.translatedText || "";
    }

    const mergedSub = {
      ...(typeof lastSub.toObject === "function" ? lastSub.toObject() : lastSub),
      originalText: mergedOriginal,
      englishText: mergedEnglish,
      translatedText: mergedTranslated,
      translations: buildMergedTranslations(lastSub, turn, mergedEnglish),
      detectedLanguage: turn.detectedLanguage,
      targetLanguage: mergedTargetLang,
      switchedFromLanguage: switchedFrom,
      timestamp: turn.timestamp || new Date(),
    };

    const mergedDialogue = {
      ...(typeof lastDialogue.toObject === "function" ? lastDialogue.toObject() : lastDialogue),
      originalText: mergedOriginal,
      englishText: mergedEnglish,
      detectedLanguage: turn.detectedLanguage,
      switchedFromLanguage: switchedFrom,
      timestamp: turn.timestamp || new Date(),
    };

    savedVisit = await Visit.findOneAndUpdate(
      {
        _id: visit._id,
        consentStatus: "GRANTED",
        [`subtitles.${lastIdx}.id`]: lastSub.id,
        [`subtitles.${lastIdx + 1}`]: { $exists: false },
      },
      {
        $set: {
          [`subtitles.${lastIdx}`]: mergedSub,
          [`dialogues.${lastIdx}`]: mergedDialogue,
          [`lastSpeakerLanguages.${turn.speakerRole}`]: turn.detectedLanguage,
          zeroStoragePurgedAt: null,
          ...(visit.status === "PURGED" ? { status: "IN_PROGRESS" } : {}),
        },
        $addToSet: {
          detectedLanguages: turn.detectedLanguage,
        },
      },
      { new: true }
    );
  }

  if (!savedVisit) {
    savedVisit = await Visit.findOneAndUpdate(
      { _id: visit._id, consentStatus: "GRANTED" },
      {
        $push: {
          subtitles: turn,
          dialogues: dialogueItem,
        },
        $addToSet: {
          detectedLanguages: turn.detectedLanguage,
        },
        $set: {
          [`lastSpeakerLanguages.${turn.speakerRole}`]: turn.detectedLanguage,
          zeroStoragePurgedAt: null,
          ...(visit.status === "PURGED" ? { status: "IN_PROGRESS" } : {}),
        },
      },
      { new: true }
    );
  }

  if (!savedVisit) {
    // Consent was revoked while Sarvam AI was processing -> discard silently (zero storage)
    return null;
  }

  const dialogueSummary = formatRoleDialogueSummary(savedVisit.dialogues);
  const transcript = formatTranscript(savedVisit.dialogues);
  const instantSoap = buildDeterministicEnglishSoap(savedVisit.dialogues, savedVisit.visitType);

  const updatedVisit = await Visit.findOneAndUpdate(
    { _id: visit._id, consentStatus: "GRANTED" },
    {
      $set: {
        dialogueSummary,
        transcript,
        soapDraft: {
          subjective: instantSoap.subjective,
          objective: instantSoap.objective,
          assessment: instantSoap.assessment,
          plan: instantSoap.plan,
          patientSummary: instantSoap.patientSummary,
        },
        ...(instantSoap.followUpDate ? { followUpDate: instantSoap.followUpDate } : {}),
      },
    },
    { new: true }
  )
    .populate("doctorId", "name email specialty role")
    .populate("patientId", "name patientCode availabilityStatus age gender");

  // Debounced Sarvam LLM third-person SOAP synthesis runs asynchronously without blocking subtitles
  refreshSoapDraftInBackground(visit._id, savedVisit.visitType);

  return updatedVisit;
}

/**
 * Resolves any-language <-> any-language bilingual subtitles for every turn:
 * - Doctor turns translate into the Patient's active/preferred language (e.g. Hindi -> Tamil, English -> Tamil).
 * - Patient turns translate into the Doctor's active/preferred language (e.g. Tamil -> Hindi, Tamil -> English).
 * - Never translates a language into itself; falls back to English ("en-IN") if non-English and partner
 *   language hasn't been detected yet.
 * Cached per subtitle in MongoDB so polling does not repeat Sarvam AI API calls.
 */
async function translateVisitSubtitlesForTarget(
  visitDoc,
  preferredLanguage = "auto",
  viewerRole = null
) {
  const subtitles = visitDoc?.subtitles || [];
  if (!Array.isArray(subtitles) || subtitles.length === 0) return [];

  const inferLatestSpeakerLang = (role) => {
    const saved = visitDoc?.lastSpeakerLanguages?.[role];
    if (saved) return saved;
    for (let i = subtitles.length - 1; i >= 0; i -= 1) {
      if (subtitles[i]?.speakerRole === role && subtitles[i]?.detectedLanguage) {
        return subtitles[i].detectedLanguage;
      }
    }
    return null;
  };

  const docPref =
    viewerRole === "doctor" && preferredLanguage && preferredLanguage !== "auto"
      ? preferredLanguage
      : visitDoc?.doctorPreferredLanguage && visitDoc.doctorPreferredLanguage !== "auto"
      ? visitDoc.doctorPreferredLanguage
      : inferLatestSpeakerLang("doctor");

  const patPref =
    viewerRole === "patient" && preferredLanguage && preferredLanguage !== "auto"
      ? preferredLanguage
      : visitDoc?.patientPreferredLanguage && visitDoc.patientPreferredLanguage !== "auto"
      ? visitDoc.patientPreferredLanguage
      : inferLatestSpeakerLang("patient");

  const anyOtherNonEnglish = [...(visitDoc?.detectedLanguages || [])]
    .reverse()
    .find((l) => l && l !== "en-IN");

  const results = [];

  for (let i = 0; i < subtitles.length; i += 1) {
    const sub = subtitles[i];
    const plain = typeof sub.toObject === "function" ? sub.toObject() : { ...sub };
    const cachedMap =
      plain.translations && typeof plain.translations === "object" ? plain.translations : {};
    const spokenLang = plain.detectedLanguage || "en-IN";

    let targetLang = null;

    if (plain.speakerRole === "doctor") {
      if (patPref && patPref !== spokenLang) {
        targetLang = patPref;
      } else if (preferredLanguage && preferredLanguage !== "auto" && preferredLanguage !== spokenLang) {
        targetLang = preferredLanguage;
      } else if (anyOtherNonEnglish && anyOtherNonEnglish !== spokenLang) {
        targetLang = anyOtherNonEnglish;
      } else if (spokenLang !== "en-IN") {
        targetLang = "en-IN";
      }
    } else {
      if (docPref && docPref !== spokenLang) {
        targetLang = docPref;
      } else if (preferredLanguage && preferredLanguage !== "auto" && preferredLanguage !== spokenLang) {
        targetLang = preferredLanguage;
      } else if (spokenLang !== "en-IN") {
        targetLang = "en-IN";
      }
    }

    if (!targetLang || targetLang === spokenLang) {
      plain.translatedText = "";
      plain.targetLanguage = "";
    } else if (targetLang === "en-IN" && (plain.englishText || cachedMap["en-IN"])) {
      plain.translatedText = plain.englishText || cachedMap["en-IN"];
      plain.targetLanguage = "en-IN";
    } else if (cachedMap[targetLang]) {
      plain.translatedText = cachedMap[targetLang];
      plain.targetLanguage = targetLang;
    } else {
      const sourceText =
        spokenLang !== "en-IN" && targetLang !== "en-IN" && plain.englishText
          ? plain.originalText
          : plain.originalText;
      const translated = await translateTextWithSarvam(sourceText, spokenLang, targetLang);
      plain.translatedText = translated;
      plain.targetLanguage = targetLang;
      plain.translations = { ...cachedMap, [targetLang]: translated };

      if (visitDoc._id && plain.id) {
        await Visit.updateOne(
          { _id: visitDoc._id, consentStatus: "GRANTED", "subtitles.id": plain.id },
          { $set: { [`subtitles.$.translations.${targetLang}`]: translated } }
        ).catch(() => {});
      }
    }

    results.push(plain);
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
  const nextCallState = {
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

  const updated = await Visit.findByIdAndUpdate(
    visit._id,
    { $set: { callState: nextCallState } },
    { new: true }
  );

  if (visit.patientId) {
    await Patient.findByIdAndUpdate(visit.patientId._id || visit.patientId, {
      availabilityStatus: "IN_CALL",
    });
  }

  return updated.callState;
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

  const updated = await Visit.findOneAndUpdate(
    { _id: visit._id, "callState.callId": visit.callState.callId },
    {
      $set: {
        "callState.status": "CONNECTED",
        "callState.answer": answer,
        "callState.endedBy": null,
        "callState.endedAt": null,
        "callState.updatedAt": new Date(),
      },
    },
    { new: true }
  );

  if (!updated) {
    throw new Error("Call state changed before answer could be applied.");
  }

  if (visit.patientId) {
    await Patient.findByIdAndUpdate(visit.patientId._id || visit.patientId, {
      availabilityStatus: "IN_CALL",
    });
  }

  return updated.callState;
}

async function addIceCandidateToVisit(visit, { senderRole, candidate, callId }) {
  if (!candidate) {
    throw new Error("ICE candidate is required.");
  }
  if (!visit.callState || (callId && visit.callState.callId !== callId)) {
    return visit.callState;
  }

  const field =
    senderRole === "doctor"
      ? "callState.doctorIceCandidates"
      : "callState.patientIceCandidates";

  const updated = await Visit.findOneAndUpdate(
    { _id: visit._id, "callState.callId": visit.callState.callId },
    {
      $push: { [field]: candidate },
      $set: { "callState.updatedAt": new Date() },
    },
    { new: true }
  );

  return updated?.callState || visit.callState;
}

async function endOrDeclineCall(visit, { endedBy, mode = "ENDED", callId }) {
  const nextStatus = mode === "DECLINED" ? "DECLINED" : "ENDED";
  if (callId && visit.callState?.callId && callId !== visit.callState.callId) {
    return visit.callState;
  }

  const nextCallState = {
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

  const updated = await Visit.findByIdAndUpdate(
    visit._id,
    { $set: { callState: nextCallState } },
    { new: true }
  );

  if (visit.patientId) {
    await Patient.findByIdAndUpdate(visit.patientId._id || visit.patientId, {
      availabilityStatus: "AVAILABLE_NOW",
    });
  }

  return updated.callState;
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
    ...(visit.followUpDate ? [`Next Consultation / Follow-Up Date: ${visit.followUpDate}`] : []),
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

async function updateVisitConsent({ visitId, actorRole, granted }) {
  const existing = await Visit.findById(visitId);
  if (!existing) return null;

  const nextDoctorConsent = actorRole === "doctor" ? Boolean(granted) : Boolean(existing.doctorConsent);
  const nextPatientConsent = actorRole === "patient" ? Boolean(granted) : Boolean(existing.patientConsent);

  let nextConsentStatus = "PENDING";
  if (!granted) {
    nextConsentStatus = "REVOKED";
  } else if (nextDoctorConsent && nextPatientConsent) {
    nextConsentStatus = "GRANTED";
  } else {
    nextConsentStatus = "PENDING";
  }

  const updateFields = {
    doctorConsent: nextDoctorConsent,
    patientConsent: nextPatientConsent,
    consentStatus: nextConsentStatus,
    consentUpdatedAt: new Date(),
  };

  if (!granted) {
    updateFields.transcript = "";
    updateFields.dialogueSummary = "";
    updateFields.subtitles = [];
    updateFields.dialogues = [];
    updateFields.detectedLanguages = [];
    updateFields.lastSpeakerLanguages = { doctor: null, patient: null };
    updateFields.soapDraft = {
      subjective: "",
      objective: "",
      assessment: "",
      plan: "",
      patientSummary: "",
    };
    updateFields.zeroStoragePurgedAt = new Date();
  } else if (existing.status === "PURGED") {
    updateFields.status = "IN_PROGRESS";
  }

  return Visit.findByIdAndUpdate(visitId, { $set: updateFields }, { new: true })
    .populate("doctorId", "name email specialty role")
    .populate("patientId", "name patientCode availabilityStatus age gender");
}

async function withdrawAndPurgeVisit(visitId) {
  return Visit.findByIdAndUpdate(
    visitId,
    {
      $set: {
        doctorConsent: false,
        patientConsent: false,
        consentStatus: "REVOKED",
        consentUpdatedAt: new Date(),
        status: "PURGED",
        transcript: "",
        dialogueSummary: "",
        subtitles: [],
        dialogues: [],
        detectedLanguages: [],
        lastSpeakerLanguages: { doctor: null, patient: null },
        soapDraft: { subjective: "", objective: "", assessment: "", plan: "", patientSummary: "" },
        zeroStoragePurgedAt: new Date(),
      },
    },
    { new: true }
  )
    .populate("doctorId", "name email specialty role")
    .populate("patientId", "name patientCode availabilityStatus age gender");
}

module.exports = {
  appendTurnToVisit,
  translateVisitSubtitlesForTarget,
  updateVisitConsent,
  withdrawAndPurgeVisit,
  getIceServersConfig,
  startCallOffer,
  submitCallAnswer,
  addIceCandidateToVisit,
  endOrDeclineCall,
  buildSoapArchiveText,
};
