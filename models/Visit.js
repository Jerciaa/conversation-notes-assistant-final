const mongoose = require("mongoose");

// Ensure User and Patient are registered before Visit.populate("doctorId" / "patientId") runs
require("./User");
require("./Patient");

const subtitleSchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    speakerRole: { type: String, enum: ["doctor", "patient"], required: true },
    speakerLabel: { type: String, enum: ["Doctor", "Patient"], required: true },
    originalText: { type: String, default: "" },
    translatedText: { type: String, default: "" },
    englishText: { type: String, default: "" },
    translations: { type: mongoose.Schema.Types.Mixed, default: {} },
    detectedLanguage: { type: String, default: "en-IN" },
    targetLanguage: { type: String, default: "en-IN" },
    switchedFromLanguage: { type: String, default: null },
    provider: { type: String, default: "sarvam-ai" },
    timestamp: { type: Date, default: Date.now },
  },
  { _id: false }
);

const dialogueSchema = new mongoose.Schema(
  {
    speakerRole: { type: String, enum: ["doctor", "patient"], required: true },
    speakerLabel: { type: String, enum: ["Doctor", "Patient"], required: true },
    originalText: { type: String, default: "" },
    englishText: { type: String, default: "" },
    detectedLanguage: { type: String, default: "en-IN" },
    switchedFromLanguage: { type: String, default: null },
    timestamp: { type: Date, default: Date.now },
  },
  { _id: false }
);

const soapFieldsSchema = new mongoose.Schema(
  {
    subjective: { type: String, default: "" },
    objective: { type: String, default: "" },
    assessment: { type: String, default: "" },
    plan: { type: String, default: "" },
    patientSummary: { type: String, default: "" },
  },
  { _id: false }
);

const visitSchema = new mongoose.Schema(
  {
    doctorId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    patientId: { type: mongoose.Schema.Types.ObjectId, ref: "Patient", required: true },
    visitType: { type: String, default: "Primary Care Follow-up" },
    status: {
      type: String,
      enum: ["IN_PROGRESS", "PENDING_REVIEW", "APPROVED", "REJECTED", "PURGED"],
      default: "IN_PROGRESS",
    },

    // Dual-consent tracking (starts false for both; granted manually during/after call)
    doctorConsent: { type: Boolean, default: false },
    patientConsent: { type: Boolean, default: false },
    consentStatus: {
      type: String,
      enum: ["PENDING", "GRANTED", "REVOKED"],
      default: "PENDING",
    },
    consentUpdatedAt: { type: Date, default: Date.now },

    // Two-way WebRTC signaling state
    callState: {
      status: {
        type: String,
        enum: ["DISCONNECTED", "RINGING", "CONNECTED", "ENDED", "DECLINED"],
        default: "DISCONNECTED",
      },
      callId: { type: String, default: null },
      initiatedBy: { type: String, enum: ["doctor", "patient", null], default: null },
      offer: { type: mongoose.Schema.Types.Mixed, default: null },
      answer: { type: mongoose.Schema.Types.Mixed, default: null },
      doctorIceCandidates: { type: [mongoose.Schema.Types.Mixed], default: [] },
      patientIceCandidates: { type: [mongoose.Schema.Types.Mixed], default: [] },
      endedBy: { type: String, enum: ["doctor", "patient", null], default: null },
      endedAt: { type: Date, default: null },
      updatedAt: { type: Date, default: Date.now },
    },

    // Zero-storage transcript, Sarvam AI subtitles, role-labeled dialogue & English SOAP
    transcript: { type: String, default: "" },
    dialogueSummary: { type: String, default: "" },
    subtitles: { type: [subtitleSchema], default: [] },
    dialogues: { type: [dialogueSchema], default: [] },
    detectedLanguages: { type: [String], default: [] },
    lastSpeakerLanguages: {
      doctor: { type: String, default: null },
      patient: { type: String, default: null },
    },
    doctorPreferredLanguage: { type: String, default: "auto" },
    patientPreferredLanguage: { type: String, default: "auto" },
    followUpDate: { type: String, default: "" },
    followUpNotes: { type: String, default: "" },
    soapDraft: { type: soapFieldsSchema, default: () => ({}) },

    approvedSoap: {
      subjective: { type: String, default: "" },
      objective: { type: String, default: "" },
      assessment: { type: String, default: "" },
      plan: { type: String, default: "" },
      patientSummary: { type: String, default: "" },
      approvedAt: { type: Date, default: null },
      approvedBy: { type: String, default: "" },
    },
    zeroStoragePurgedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false }
);

visitSchema.methods.syncConsentStatus = function syncConsentStatus(explicitRevoke = false) {
  if (explicitRevoke) {
    this.consentStatus = "REVOKED";
  } else if (this.doctorConsent && this.patientConsent) {
    this.consentStatus = "GRANTED";
  } else if (this.consentStatus === "REVOKED" && (this.doctorConsent || this.patientConsent)) {
    this.consentStatus = "PENDING";
  } else {
    this.consentStatus = "PENDING";
  }
  this.consentUpdatedAt = new Date();
  return this.consentStatus;
};

visitSchema.methods.purgeUnapprovedData = function purgeUnapprovedData() {
  this.transcript = "";
  this.dialogueSummary = "";
  this.subtitles = [];
  this.dialogues = [];
  this.detectedLanguages = [];
  this.lastSpeakerLanguages = { doctor: null, patient: null };
  this.followUpDate = "";
  this.followUpNotes = "";
  this.soapDraft = { subjective: "", objective: "", assessment: "", plan: "", patientSummary: "" };
  this.zeroStoragePurgedAt = new Date();

  this.markModified("subtitles");
  this.markModified("dialogues");
  this.markModified("detectedLanguages");
  this.markModified("lastSpeakerLanguages");
  this.markModified("soapDraft");
};

module.exports = mongoose.models.Visit || mongoose.model("Visit", visitSchema);
