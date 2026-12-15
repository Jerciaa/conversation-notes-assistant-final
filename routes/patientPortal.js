const express = require("express");
const multer = require("multer");
const Visit = require("../models/Visit");
const Patient = require("../models/Patient");
const AuditLog = require("../models/AuditLog");
const { authenticate, requireRole } = require("../middleware/auth");
const { SUPPORTED_LANGUAGES, processConsultationTurn } = require("../services/aiService");
const {
  appendTurnToVisit,
  translateVisitSubtitlesForTarget,
  updateVisitConsent,
  getIceServersConfig,
  submitCallAnswer,
  addIceCandidateToVisit,
  endOrDeclineCall,
  buildSoapArchiveText,
} = require("../services/visitHelpers");

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

router.use(authenticate, requireRole("patient"));

async function resolvePatientVisit(req, visitId) {
  let patientId = req.user.patientId;
  if (!patientId && req.user.patientCode) {
    const patient = await Patient.findOne({ patientCode: req.user.patientCode });
    patientId = patient?._id;
  }
  const visit = await Visit.findById(visitId)
    .populate("doctorId", "name email specialty role")
    .populate("patientId", "name patientCode availabilityStatus age gender");

  if (!visit) return { errorStatus: 404, error: "Visit not found." };
  if (!patientId || visit.patientId?._id?.toString() !== patientId.toString()) {
    return { errorStatus: 403, error: "Access denied for this patient visit." };
  }
  return { visit };
}

router.get("/languages", (_req, res) => {
  return res.json({ languages: SUPPORTED_LANGUAGES });
});

router.get("/ice-servers", (_req, res) => {
  return res.json({ iceServers: getIceServersConfig() });
});

router.get("/visits", async (req, res) => {
  try {
    let patientId = req.user.patientId;
    if (!patientId && req.user.patientCode) {
      const patient = await Patient.findOne({ patientCode: req.user.patientCode });
      patientId = patient?._id;
    }

    if (!patientId) {
      return res.json({ visits: [] });
    }

    const visits = await Visit.find({ patientId })
      .populate("doctorId", "name email specialty role")
      .populate("patientId", "name patientCode availabilityStatus age gender")
      .sort({ updatedAt: -1 });

    // Only expose approved SOAP/summary details or active live-call fields;
    // unapproved/rejected visits show only call-occurrence history metadata.
    const sanitized = visits.map((v) => {
      const plain = v.toObject();
      if (plain.status !== "APPROVED" && plain.callState?.status !== "CONNECTED") {
        plain.subtitles = [];
        plain.dialogues = [];
        plain.dialogueSummary = "";
        plain.transcript = "";
        plain.soapDraft = { subjective: "", objective: "", assessment: "", plan: "" };
        plain.approvedSoap = {};
      }
      return plain;
    });

    return res.json({ visits: sanitized });
  } catch (err) {
    return res.status(500).json({ error: "Failed to load patient visits." });
  }
});

router.get("/visits/:id", async (req, res) => {
  try {
    const { visit, errorStatus, error } = await resolvePatientVisit(req, req.params.id);
    if (error) return res.status(errorStatus).json({ error });

    const targetLanguage =
      typeof req.query.targetLanguage === "string" ? req.query.targetLanguage.trim() : "auto";
    const plain = visit.toObject();

    if (plain.status !== "APPROVED" && plain.callState?.status !== "CONNECTED") {
      plain.subtitles = [];
      plain.dialogues = [];
      plain.dialogueSummary = "";
      plain.transcript = "";
      plain.soapDraft = { subjective: "", objective: "", assessment: "", plan: "" };
      plain.approvedSoap = {};
    } else if (plain.consentStatus === "GRANTED" && plain.subtitles?.length > 0) {
      plain.subtitles = await translateVisitSubtitlesForTarget(visit, targetLanguage, "patient");
    }

    return res.json({ visit: plain });
  } catch (err) {
    return res.status(500).json({ error: "Failed to load visit." });
  }
});

router.post("/visits/:id/preferred-language", async (req, res) => {
  try {
    const { visit, errorStatus, error } = await resolvePatientVisit(req, req.params.id);
    if (error) return res.status(errorStatus).json({ error });

    const language =
      typeof req.body?.language === "string" ? req.body.language.trim() : "auto";
    const updated = await Visit.findByIdAndUpdate(
      visit._id,
      { $set: { patientPreferredLanguage: language || "auto" } },
      { new: true }
    )
      .populate("doctorId", "name email specialty role")
      .populate("patientId", "name patientCode availabilityStatus age gender");

    const plain = updated.toObject();
    if (plain.consentStatus === "GRANTED" && plain.subtitles?.length > 0) {
      plain.subtitles = await translateVisitSubtitlesForTarget(updated, language, "patient");
    }
    return res.json({ visit: plain });
  } catch (err) {
    return res.status(500).json({ error: "Failed to save patient preferred language." });
  }
});

/**
 * Patient Grant / Re-Consent / Revoke Consent.
 * Revoking immediately purges unapproved transcript, subtitles, dialogues, languages, and soapDraft,
 * while keeping an active WebRTC call connected if desired.
 */
router.post("/visits/:id/consent", async (req, res) => {
  try {
    const { visit, errorStatus, error } = await resolvePatientVisit(req, req.params.id);
    if (error) return res.status(errorStatus).json({ error });

    const granted = Boolean(req.body?.granted);
    const updated = await updateVisitConsent({
      visitId: visit._id,
      actorRole: "patient",
      granted,
    });

    await AuditLog.create({
      visitId: updated._id,
      actorId: req.user._id,
      actorRole: "patient",
      action: granted ? "PATIENT_CONSENT_GRANTED" : "PATIENT_CONSENT_REVOKED_PURGED",
      details: { consentStatus: updated.consentStatus },
    });

    return res.json({ visit: updated });
  } catch (err) {
    return res.status(500).json({ error: "Failed to update patient consent." });
  }
});

/**
 * WebRTC Signaling (Patient side): answer, ice-candidate, decline, hangup
 */
router.post("/visits/:id/call/answer", async (req, res) => {
  try {
    const { visit, errorStatus, error } = await resolvePatientVisit(req, req.params.id);
    if (error) return res.status(errorStatus).json({ error });

    const callState = await submitCallAnswer(visit, {
      answer: req.body?.answer,
      callId: req.body?.callId,
    });

    await AuditLog.create({
      visitId: visit._id,
      actorId: req.user._id,
      actorRole: "patient",
      action: "WEBRTC_CALL_ANSWERED",
      details: { callId: callState.callId },
    });

    return res.json({ callState });
  } catch (err) {
    return res.status(400).json({ error: err.message || "Failed to answer call." });
  }
});

router.post("/visits/:id/call/ice-candidate", async (req, res) => {
  try {
    const { visit, errorStatus, error } = await resolvePatientVisit(req, req.params.id);
    if (error) return res.status(errorStatus).json({ error });

    const callState = await addIceCandidateToVisit(visit, {
      senderRole: "patient",
      candidate: req.body?.candidate,
      callId: req.body?.callId,
    });

    return res.json({ callState });
  } catch (err) {
    return res.status(400).json({ error: err.message || "Failed to submit ICE candidate." });
  }
});

router.post("/visits/:id/call/decline", async (req, res) => {
  try {
    const { visit, errorStatus, error } = await resolvePatientVisit(req, req.params.id);
    if (error) return res.status(errorStatus).json({ error });

    const callState = await endOrDeclineCall(visit, {
      endedBy: "patient",
      mode: "DECLINED",
      callId: req.body?.callId,
    });

    await AuditLog.create({
      visitId: visit._id,
      actorId: req.user._id,
      actorRole: "patient",
      action: "WEBRTC_CALL_DECLINED",
      details: { callId: callState.callId },
    });

    return res.json({ callState });
  } catch (err) {
    return res.status(500).json({ error: "Failed to decline call." });
  }
});

router.post("/visits/:id/call/hangup", async (req, res) => {
  try {
    const { visit, errorStatus, error } = await resolvePatientVisit(req, req.params.id);
    if (error) return res.status(errorStatus).json({ error });

    const callState = await endOrDeclineCall(visit, {
      endedBy: "patient",
      mode: "ENDED",
      callId: req.body?.callId,
    });

    await AuditLog.create({
      visitId: visit._id,
      actorId: req.user._id,
      actorRole: "patient",
      action: "WEBRTC_CALL_ENDED",
      details: { endedBy: "patient", callId: callState.callId },
    });

    return res.json({ callState });
  } catch (err) {
    return res.status(500).json({ error: "Failed to end call." });
  }
});

/**
 * Patient Speech Turn (In-Memory Audio -> Sarvam AI -> Immediate Buffer Wipe)
 */
router.post("/visits/:id/audio-turn", upload.single("audio"), async (req, res) => {
  try {
    const { visit, errorStatus, error } = await resolvePatientVisit(req, req.params.id);
    if (error) return res.status(errorStatus).json({ error });

    if (visit.consentStatus !== "GRANTED") {
      return res.status(403).json({
        error: "Dual consent is required before processing speech. Audio discarded.",
      });
    }

    if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
      return res.status(400).json({ error: "Audio file buffer is required." });
    }

    const targetLanguage = req.body?.targetLanguage || "auto";
    const previousSpeakerLanguage = visit.lastSpeakerLanguages?.patient || null;
    const partnerLanguage =
      visit.doctorPreferredLanguage && visit.doctorPreferredLanguage !== "auto"
        ? visit.doctorPreferredLanguage
        : visit.lastSpeakerLanguages?.doctor ||
          [...(visit.detectedLanguages || [])].reverse().find((l) => l && l !== "en-IN") ||
          null;

    const turn = await processConsultationTurn({
      audioBuffer: req.file.buffer,
      mimeType: req.file.mimetype,
      filename: req.file.originalname,
      speakerRole: "patient",
      targetLanguage,
      partnerLanguage,
      previousSpeakerLanguage,
    });

    if (!turn) {
      return res.status(200).json({ visit, skipped: true });
    }

    const updatedVisit = await appendTurnToVisit(visit, turn);
    if (!updatedVisit) {
      return res.status(403).json({
        error: "Consent was revoked during processing. Turn discarded with zero storage.",
      });
    }

    const plainVisit = updatedVisit.toObject();
    plainVisit.subtitles = await translateVisitSubtitlesForTarget(
      updatedVisit,
      targetLanguage,
      "patient"
    );
    return res.json({ visit: plainVisit, turn });
  } catch (err) {
    const status = err.statusCode === 429 || err.statusCode === 402 ? err.statusCode : 500;
    return res.status(status).json({ error: err.message || "Audio turn processing failed." });
  } finally {
    if (req.file && Buffer.isBuffer(req.file.buffer)) {
      req.file.buffer.fill(0);
      req.file.buffer = null;
    }
  }
});

router.post("/visits/:id/text-turn", async (req, res) => {
  try {
    const { visit, errorStatus, error } = await resolvePatientVisit(req, req.params.id);
    if (error) return res.status(errorStatus).json({ error });

    if (visit.consentStatus !== "GRANTED") {
      return res.status(403).json({
        error: "Dual consent is required before storing dialogue.",
      });
    }

    const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    if (!text) return res.status(400).json({ error: "Text is required." });

    const targetLanguage = req.body?.targetLanguage || "auto";
    const previousSpeakerLanguage = visit.lastSpeakerLanguages?.patient || null;
    const partnerLanguage =
      visit.doctorPreferredLanguage && visit.doctorPreferredLanguage !== "auto"
        ? visit.doctorPreferredLanguage
        : visit.lastSpeakerLanguages?.doctor ||
          [...(visit.detectedLanguages || [])].reverse().find((l) => l && l !== "en-IN") ||
          null;

    const turn = await processConsultationTurn({
      text,
      speakerRole: "patient",
      targetLanguage,
      partnerLanguage,
      previousSpeakerLanguage,
    });

    const updatedVisit = await appendTurnToVisit(visit, turn);
    if (!updatedVisit) {
      return res.status(403).json({
        error: "Consent was revoked during processing. Turn discarded with zero storage.",
      });
    }

    const plainVisit = updatedVisit.toObject();
    plainVisit.subtitles = await translateVisitSubtitlesForTarget(
      updatedVisit,
      targetLanguage,
      "patient"
    );
    return res.json({ visit: plainVisit, turn });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to process patient text turn." });
  }
});

router.get("/visits/:id/soap-archive", async (req, res) => {
  try {
    const { visit, errorStatus, error } = await resolvePatientVisit(req, req.params.id);
    if (error) return res.status(errorStatus).json({ error });

    if (visit.status !== "APPROVED") {
      return res.status(400).json({ error: "SOAP note has not been approved by the doctor yet." });
    }

    const archiveText = buildSoapArchiveText(visit);
    const fileSlug = (visit.patientId?.patientCode || visit._id).toString().replace(/[^a-zA-Z0-9_-]/g, "_");
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="Patient_SOAP_${fileSlug}.txt"`);
    return res.send(archiveText);
  } catch (err) {
    return res.status(500).json({ error: "Failed to download SOAP archive." });
  }
});

module.exports = router;
