const express = require("express");
const multer = require("multer");
const Visit = require("../models/Visit");
const Patient = require("../models/Patient");
const AuditLog = require("../models/AuditLog");
const { authenticate, requireRole } = require("../middleware/auth");
const {
  SUPPORTED_LANGUAGES,
  processConsultationTurn,
  generateEnglishSoapNote,
} = require("../services/aiService");
const {
  appendTurnToVisit,
  translateVisitSubtitlesForTarget,
  updateVisitConsent,
  withdrawAndPurgeVisit,
  getIceServersConfig,
  startCallOffer,
  addIceCandidateToVisit,
  endOrDeclineCall,
  buildSoapArchiveText,
} = require("../services/visitHelpers");
const { CANONICAL_CODES } = require("../seed/sampleData");

const router = express.Router();

// Memory-only multer storage: zero raw audio written to disk
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

router.use(authenticate, requireRole("doctor", "admin"));

router.get("/languages", (_req, res) => {
  return res.json({ languages: SUPPORTED_LANGUAGES });
});

router.get("/ice-servers", (_req, res) => {
  return res.json({ iceServers: getIceServersConfig() });
});

router.get("/patients", async (_req, res) => {
  try {
    const patients = await Patient.find({
      patientCode: { $in: CANONICAL_CODES },
    }).sort({ patientCode: 1 });
    return res.json({ patients });
  } catch (err) {
    return res.status(500).json({ error: "Failed to load patients." });
  }
});

router.get("/", async (req, res) => {
  try {
    const filter = req.user.role === "doctor" ? { doctorId: req.user._id } : {};
    const visits = await Visit.find(filter)
      .populate("doctorId", "name email specialty role")
      .populate("patientId", "name patientCode availabilityStatus age gender")
      .sort({ updatedAt: -1 });
    return res.json({ visits });
  } catch (err) {
    return res.status(500).json({ error: "Failed to load visits." });
  }
});

router.post("/", async (req, res) => {
  try {
    const { patientId, visitType } = req.body || {};
    if (!patientId) {
      return res.status(400).json({ error: "patientId is required." });
    }

    const patient = await Patient.findById(patientId);
    if (!patient) {
      return res.status(404).json({ error: "Patient not found." });
    }

    const visit = await Visit.create({
      doctorId: req.user._id,
      patientId: patient._id,
      visitType: visitType || "Primary Care Follow-up",
      status: "IN_PROGRESS",
      doctorConsent: false,
      patientConsent: false,
      consentStatus: "PENDING",
      callState: {
        status: "DISCONNECTED",
        callId: null,
        initiatedBy: null,
        offer: null,
        answer: null,
        doctorIceCandidates: [],
        patientIceCandidates: [],
        endedBy: null,
        endedAt: null,
        updatedAt: new Date(),
      },
    });

    await AuditLog.create({
      visitId: visit._id,
      actorId: req.user._id,
      actorRole: req.user.role,
      action: "VISIT_CREATED",
      details: { patientCode: patient.patientCode, visitType: visit.visitType },
    });

    const populated = await Visit.findById(visit._id)
      .populate("doctorId", "name email specialty role")
      .populate("patientId", "name patientCode availabilityStatus age gender");

    return res.status(201).json({ visit: populated });
  } catch (err) {
    console.error("Create visit error:", err);
    return res.status(500).json({ error: "Failed to create visit session." });
  }
});

router.get("/:id", async (req, res) => {
  try {
    const visit = await Visit.findById(req.params.id)
      .populate("doctorId", "name email specialty role")
      .populate("patientId", "name patientCode availabilityStatus age gender");

    if (!visit) {
      return res.status(404).json({ error: "Visit not found." });
    }

    const targetLanguage =
      typeof req.query.targetLanguage === "string" ? req.query.targetLanguage.trim() : "auto";
    const plain = visit.toObject();

    if (plain.consentStatus === "GRANTED" && plain.subtitles?.length > 0) {
      plain.subtitles = await translateVisitSubtitlesForTarget(visit, targetLanguage, "doctor");
    }

    return res.json({ visit: plain });
  } catch (err) {
    return res.status(404).json({ error: "Not found" });
  }
});

router.post("/:id/preferred-language", async (req, res) => {
  try {
    const language =
      typeof req.body?.language === "string" ? req.body.language.trim() : "auto";
    const visit = await Visit.findByIdAndUpdate(
      req.params.id,
      { $set: { doctorPreferredLanguage: language || "auto" } },
      { new: true }
    )
      .populate("doctorId", "name email specialty role")
      .populate("patientId", "name patientCode availabilityStatus age gender");

    if (!visit) return res.status(404).json({ error: "Visit not found." });

    const plain = visit.toObject();
    if (plain.consentStatus === "GRANTED" && plain.subtitles?.length > 0) {
      plain.subtitles = await translateVisitSubtitlesForTarget(visit, language, "doctor");
    }
    return res.json({ visit: plain });
  } catch (err) {
    return res.status(500).json({ error: "Failed to save preferred language." });
  }
});

/**
 * Dual-consent toggle / revoke by Doctor.
 * Revoking immediately purges unapproved transcript, subtitles, dialogues, languages, and soapDraft,
 * while keeping any active WebRTC call connected if desired.
 */
router.post("/:id/consent", async (req, res) => {
  try {
    const granted = Boolean(req.body?.granted);
    const visit = await updateVisitConsent({
      visitId: req.params.id,
      actorRole: "doctor",
      granted,
    });

    if (!visit) {
      return res.status(404).json({ error: "Visit not found." });
    }

    await AuditLog.create({
      visitId: visit._id,
      actorId: req.user._id,
      actorRole: "doctor",
      action: granted ? "DOCTOR_CONSENT_GRANTED" : "DOCTOR_CONSENT_REVOKED_PURGED",
      details: { consentStatus: visit.consentStatus },
    });

    return res.json({ visit });
  } catch (err) {
    return res.status(500).json({ error: "Failed to update doctor consent." });
  }
});

/**
 * Withdraw & Purge Visit: revokes both consents, purges all unapproved buffers/data, marks PURGED.
 */
router.post("/:id/withdraw-purge", async (req, res) => {
  try {
    const visit = await withdrawAndPurgeVisit(req.params.id);
    if (!visit) {
      return res.status(404).json({ error: "Visit not found." });
    }

    await AuditLog.create({
      visitId: visit._id,
      actorId: req.user._id,
      actorRole: "doctor",
      action: "VISIT_WITHDRAWN_AND_PURGED",
      details: { zeroStoragePurgedAt: visit.zeroStoragePurgedAt },
    });

    return res.json({ visit });
  } catch (err) {
    return res.status(500).json({ error: "Failed to purge visit." });
  }
});

/**
 * WebRTC Signaling (Doctor side): offer, ice-candidate, hangup
 */
router.post("/:id/call/offer", async (req, res) => {
  try {
    const visit = await Visit.findById(req.params.id);
    if (!visit) return res.status(404).json({ error: "Visit not found." });

    const callState = await startCallOffer(visit, {
      initiatedBy: "doctor",
      offer: req.body?.offer,
      callId: req.body?.callId,
    });

    await AuditLog.create({
      visitId: visit._id,
      actorId: req.user._id,
      actorRole: "doctor",
      action: "WEBRTC_CALL_OFFERED",
      details: { callId: callState.callId },
    });

    return res.json({ callState });
  } catch (err) {
    return res.status(400).json({ error: err.message || "Failed to send call offer." });
  }
});

router.post("/:id/call/ice-candidate", async (req, res) => {
  try {
    const visit = await Visit.findById(req.params.id);
    if (!visit) return res.status(404).json({ error: "Visit not found." });

    const callState = await addIceCandidateToVisit(visit, {
      senderRole: "doctor",
      candidate: req.body?.candidate,
      callId: req.body?.callId,
    });

    return res.json({ callState });
  } catch (err) {
    return res.status(400).json({ error: err.message || "Failed to add ICE candidate." });
  }
});

router.post("/:id/call/hangup", async (req, res) => {
  try {
    const visit = await Visit.findById(req.params.id);
    if (!visit) return res.status(404).json({ error: "Visit not found." });

    const callState = await endOrDeclineCall(visit, {
      endedBy: "doctor",
      mode: "ENDED",
      callId: req.body?.callId,
    });

    await AuditLog.create({
      visitId: visit._id,
      actorId: req.user._id,
      actorRole: "doctor",
      action: "WEBRTC_CALL_ENDED",
      details: { endedBy: "doctor", callId: callState.callId },
    });

    return res.json({ callState });
  } catch (err) {
    return res.status(500).json({ error: "Failed to end call." });
  }
});

/**
 * Doctor Speech Turn (In-Memory Audio -> Sarvam AI STT/LID/Translation -> Immediate Buffer Wipe)
 */
router.post("/:id/audio-turn", upload.single("audio"), async (req, res) => {
  try {
    const visit = await Visit.findById(req.params.id)
      .populate("doctorId", "name email specialty role")
      .populate("patientId", "name patientCode availabilityStatus age gender");

    if (!visit) {
      return res.status(404).json({ error: "Visit not found." });
    }

    if (visit.consentStatus !== "GRANTED") {
      return res.status(403).json({
        error: "Dual consent is not active. Audio discarded with zero storage.",
      });
    }

    if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
      return res.status(400).json({ error: "Audio file buffer is required." });
    }

    // Doctor portal audio is always labeled strictly as Doctor
    const speakerRole = "doctor";
    const targetLanguage = req.body?.targetLanguage || "auto";
    const previousSpeakerLanguage = visit.lastSpeakerLanguages?.[speakerRole] || null;
    const partnerLanguage =
      visit.patientPreferredLanguage && visit.patientPreferredLanguage !== "auto"
        ? visit.patientPreferredLanguage
        : visit.lastSpeakerLanguages?.patient ||
          [...(visit.detectedLanguages || [])].reverse().find((l) => l && l !== "en-IN") ||
          null;

    const turn = await processConsultationTurn({
      audioBuffer: req.file.buffer,
      mimeType: req.file.mimetype,
      filename: req.file.originalname,
      speakerRole,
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
      "doctor"
    );
    return res.json({ visit: plainVisit, turn });
  } catch (err) {
    console.error("Doctor audio-turn error:", err);
    const status = err.statusCode === 429 || err.statusCode === 402 ? err.statusCode : 500;
    return res.status(status).json({ error: err.message || "Audio processing failed." });
  } finally {
    // Strictly zero raw audio buffer retention in memory
    if (req.file && Buffer.isBuffer(req.file.buffer)) {
      req.file.buffer.fill(0);
      req.file.buffer = null;
    }
  }
});

/**
 * Doctor Text Turn (processed through Sarvam AI LID + Translation when testing without mic)
 */
router.post("/:id/text-turn", async (req, res) => {
  try {
    const visit = await Visit.findById(req.params.id)
      .populate("doctorId", "name email specialty role")
      .populate("patientId", "name patientCode availabilityStatus age gender");

    if (!visit) return res.status(404).json({ error: "Visit not found." });

    if (visit.consentStatus !== "GRANTED") {
      return res.status(403).json({
        error: "Dual consent is not active. Dialogue is not stored while consent is off.",
      });
    }

    const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    if (!text) return res.status(400).json({ error: "Text is required." });

    // Doctor portal audio is always labeled strictly as Doctor
    const speakerRole = "doctor";
    const targetLanguage = req.body?.targetLanguage || "auto";
    const previousSpeakerLanguage = visit.lastSpeakerLanguages?.[speakerRole] || null;
    const partnerLanguage =
      visit.patientPreferredLanguage && visit.patientPreferredLanguage !== "auto"
        ? visit.patientPreferredLanguage
        : visit.lastSpeakerLanguages?.patient ||
          [...(visit.detectedLanguages || [])].reverse().find((l) => l && l !== "en-IN") ||
          null;

    const turn = await processConsultationTurn({
      text,
      speakerRole,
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
      "doctor"
    );
    return res.json({ visit: plainVisit, turn });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Failed to process text turn." });
  }
});

/**
 * Generate / Refresh English SOAP Draft via Sarvam AI
 */
router.post("/:id/soap/generate", async (req, res) => {
  try {
    const visit = await Visit.findById(req.params.id)
      .populate("doctorId", "name email specialty role")
      .populate("patientId", "name patientCode availabilityStatus age gender");

    if (!visit) return res.status(404).json({ error: "Visit not found." });
    if (visit.consentStatus !== "GRANTED") {
      return res.status(403).json({ error: "Dual consent must be granted to generate SOAP notes." });
    }

    const soap = await generateEnglishSoapNote(visit.dialogues, visit.visitType);
    const updated = await Visit.findOneAndUpdate(
      { _id: visit._id, consentStatus: "GRANTED" },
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
          ...(visit.status === "IN_PROGRESS" ? { status: "PENDING_REVIEW" } : {}),
        },
      },
      { new: true }
    )
      .populate("doctorId", "name email specialty role")
      .populate("patientId", "name patientCode availabilityStatus age gender");

    return res.json({
      visit: updated || visit,
      patientSummarySuggestion: soap.patientSummary,
      followUpSuggestion: soap.followUpDate || "",
    });
  } catch (err) {
    return res.status(500).json({ error: "Failed to generate English SOAP note." });
  }
});

/**
 * Save SOAP draft edits or Approve final English SOAP & Patient Summary
 */
router.post("/:id/soap/approve", async (req, res) => {
  try {
    const visit = await Visit.findById(req.params.id)
      .populate("doctorId", "name email specialty role")
      .populate("patientId", "name patientCode availabilityStatus age gender");

    if (!visit) return res.status(404).json({ error: "Visit not found." });
    if (visit.consentStatus !== "GRANTED") {
      return res.status(403).json({ error: "Cannot approve SOAP when dual consent is not granted." });
    }

    const {
      subjective,
      objective,
      assessment,
      plan,
      patientSummary,
      followUpDate,
      followUpNotes,
      approve,
    } = req.body || {};

    const nextDraft = {
      subjective: subjective ?? visit.soapDraft?.subjective ?? "",
      objective: objective ?? visit.soapDraft?.objective ?? "",
      assessment: assessment ?? visit.soapDraft?.assessment ?? "",
      plan: plan ?? visit.soapDraft?.plan ?? "",
      patientSummary: patientSummary ?? visit.soapDraft?.patientSummary ?? "",
    };

    const setPayload = {
      soapDraft: nextDraft,
      ...(typeof followUpDate === "string" ? { followUpDate: followUpDate.trim() } : {}),
      ...(typeof followUpNotes === "string" ? { followUpNotes: followUpNotes.trim() } : {}),
    };
    if (approve !== false) {
      setPayload.approvedSoap = {
        subjective: nextDraft.subjective,
        objective: nextDraft.objective,
        assessment: nextDraft.assessment,
        plan: nextDraft.plan,
        patientSummary:
          typeof patientSummary === "string" && patientSummary.trim()
            ? patientSummary.trim()
            : nextDraft.plan,
        approvedAt: new Date(),
        approvedBy: req.user.name,
      };
      setPayload.status = "APPROVED";
    }

    const updated = await Visit.findOneAndUpdate(
      { _id: visit._id, consentStatus: "GRANTED" },
      { $set: setPayload },
      { new: true }
    )
      .populate("doctorId", "name email specialty role")
      .populate("patientId", "name patientCode availabilityStatus age gender");

    if (!updated) {
      return res.status(403).json({ error: "Consent was revoked before SOAP could be saved." });
    }

    await AuditLog.create({
      visitId: updated._id,
      actorId: req.user._id,
      actorRole: "doctor",
      action: approve !== false ? "SOAP_APPROVED" : "SOAP_DRAFT_SAVED",
      details: { status: updated.status },
    });

    return res.json({ visit: updated });
  } catch (err) {
    return res.status(500).json({ error: "Failed to save or approve SOAP note." });
  }
});

/**
 * Reject SOAP note: discards unapproved draft/approved notes & dialogue logs,
 * keeping only the consultation call record with status REJECTED.
 */
router.post("/:id/soap/reject", async (req, res) => {
  try {
    const updated = await Visit.findByIdAndUpdate(
      req.params.id,
      {
        $set: {
          status: "REJECTED",
          transcript: "",
          dialogueSummary: "",
          subtitles: [],
          dialogues: [],
          detectedLanguages: [],
          lastSpeakerLanguages: { doctor: null, patient: null },
          followUpDate: "",
          followUpNotes: "",
          soapDraft: { subjective: "", objective: "", assessment: "", plan: "", patientSummary: "" },
          approvedSoap: {
            subjective: "",
            objective: "",
            assessment: "",
            plan: "",
            patientSummary: "",
            approvedAt: null,
            approvedBy: "",
          },
          zeroStoragePurgedAt: new Date(),
        },
      },
      { new: true }
    )
      .populate("doctorId", "name email specialty role")
      .populate("patientId", "name patientCode availabilityStatus age gender");

    if (!updated) {
      return res.status(404).json({ error: "Visit not found." });
    }

    await AuditLog.create({
      visitId: updated._id,
      actorId: req.user._id,
      actorRole: "doctor",
      action: "SOAP_REJECTED",
      details: { status: updated.status },
    });

    return res.json({ visit: updated });
  } catch (err) {
    return res.status(500).json({ error: "Failed to reject SOAP note." });
  }
});

router.get("/:id/soap-archive", async (req, res) => {
  try {
    const visit = await Visit.findById(req.params.id)
      .populate("doctorId", "name email specialty role")
      .populate("patientId", "name patientCode availabilityStatus age gender");

    if (!visit) return res.status(404).json({ error: "Visit not found." });

    const archiveText = buildSoapArchiveText(visit);
    const fileSlug = (visit.patientId?.patientCode || visit._id).toString().replace(/[^a-zA-Z0-9_-]/g, "_");
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="SOAP_Archive_${fileSlug}.txt"`);
    return res.send(archiveText);
  } catch (err) {
    return res.status(500).json({ error: "Failed to generate SOAP archive." });
  }
});

module.exports = router;
