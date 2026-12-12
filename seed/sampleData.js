const bcrypt = require("bcryptjs");
const User = require("../models/User");
const Patient = require("../models/Patient");
const Visit = require("../models/Visit");
const AuditLog = require("../models/AuditLog");

async function ensureSampleData() {
  const doctorPasswordHash = await bcrypt.hash("Doctor@123", 10);
  const patientPasswordHash = await bcrypt.hash("Patient@123", 10);

  let doctor = await User.findOne({ email: "dr.anjali@convo.local" });
  if (!doctor) {
    doctor = await User.create({
      name: "Dr. Anjali Rao",
      email: "dr.anjali@convo.local",
      passwordHash: doctorPasswordHash,
      role: "doctor",
      specialty: "Primary Care",
    });
  } else if (typeof doctor.passwordHash !== "string" || !doctor.passwordHash) {
    doctor.passwordHash = doctorPasswordHash;
    await doctor.save();
  }

  const samplePatients = [
    {
      patientCode: "PAT-101",
      name: "Ravi Kumar",
      age: 42,
      gender: "Male",
      email: "ravi@convo.local",
    },
    {
      patientCode: "PAT-102",
      name: "Meera Krishnan",
      age: 34,
      gender: "Female",
      email: "meera@convo.local",
    },
    {
      patientCode: "PAT-103",
      name: "Arjun Menon",
      age: 29,
      gender: "Male",
      email: "arjun@convo.local",
    },
  ];

  const patientDocs = {};

  for (const item of samplePatients) {
    let patient = await Patient.findOne({ patientCode: item.patientCode });
    if (!patient) {
      patient = await Patient.create({
        patientCode: item.patientCode,
        name: item.name,
        age: item.age,
        gender: item.gender,
        availabilityStatus: "AVAILABLE_NOW",
      });
    }

    let pUser = await User.findOne({ email: item.email });
    if (!pUser) {
      pUser = await User.create({
        name: item.name,
        email: item.email,
        passwordHash: patientPasswordHash,
        role: "patient",
        patientCode: item.patientCode,
        patientId: patient._id,
      });
    } else if (typeof pUser.passwordHash !== "string" || !pUser.passwordHash) {
      pUser.passwordHash = patientPasswordHash;
      pUser.patientId = patient._id;
      pUser.patientCode = item.patientCode;
      await pUser.save();
    }

    if (!patient.userId) {
      patient.userId = pUser._id;
      await patient.save();
    }
    patientDocs[item.patientCode] = patient;
  }

  const existingVisits = await Visit.countDocuments();
  if (existingVisits === 0) {
    const approvedVisit = await Visit.create({
      doctorId: doctor._id,
      patientId: patientDocs["PAT-101"]._id,
      visitType: "Primary Care Follow-up",
      status: "APPROVED",
      doctorConsent: true,
      patientConsent: true,
      consentStatus: "GRANTED",
      detectedLanguages: ["en-IN", "hi-IN"],
      lastSpeakerLanguages: { doctor: "en-IN", patient: "hi-IN" },
      subtitles: [
        {
          id: "sub-seed-1",
          speakerRole: "doctor",
          speakerLabel: "Doctor",
          originalText: "Hello Ravi, how have your headaches and blood pressure been this week?",
          translatedText: "Hello Ravi, how have your headaches and blood pressure been this week?",
          englishText: "Hello Ravi, how have your headaches and blood pressure been this week?",
          detectedLanguage: "en-IN",
          targetLanguage: "en-IN",
          switchedFromLanguage: null,
          provider: "sarvam-ai",
        },
        {
          id: "sub-seed-2",
          speakerRole: "patient",
          speakerLabel: "Patient",
          originalText: "सुबह सिर में हल्का दर्द रहता है और कभी-कभी चक्कर आता है।",
          translatedText: "I have a mild headache in the morning and sometimes feel dizzy.",
          englishText: "I have a mild headache in the morning and sometimes feel dizzy.",
          detectedLanguage: "hi-IN",
          targetLanguage: "en-IN",
          switchedFromLanguage: "en-IN",
          provider: "sarvam-ai",
        },
      ],
      dialogues: [
        {
          speakerRole: "doctor",
          speakerLabel: "Doctor",
          originalText: "Hello Ravi, how have your headaches and blood pressure been this week?",
          englishText: "Hello Ravi, how have your headaches and blood pressure been this week?",
          detectedLanguage: "en-IN",
        },
        {
          speakerRole: "patient",
          speakerLabel: "Patient",
          originalText: "सुबह सिर में हल्का दर्द रहता है और कभी-कभी चक्कर आता है।",
          englishText: "I have a mild headache in the morning and sometimes feel dizzy.",
          detectedLanguage: "hi-IN",
          switchedFromLanguage: "en-IN",
        },
      ],
      dialogueSummary:
        "Doctor: Hello Ravi, how have your headaches and blood pressure been this week?\nPatient: I have a mild headache in the morning and sometimes feel dizzy.",
      transcript:
        "Doctor (en-IN): Hello Ravi, how have your headaches and blood pressure been this week?\nPatient (hi-IN -> en-IN): I have a mild headache in the morning and sometimes feel dizzy.",
      soapDraft: {
        subjective:
          "Patient reports mild morning headaches and occasional dizziness over the past week.",
        objective:
          "Primary care teleconsultation completed; home blood pressure log requested.",
        assessment:
          "Mild morning cephalgia and intermittent dizziness, rule out blood pressure fluctuation or dehydration.",
        plan: "1. Maintain twice-daily blood pressure log for 7 days.\n2. Ensure adequate hydration.\n3. Follow up in 1 week or sooner if dizziness worsens.",
      },
      approvedSoap: {
        subjective:
          "Patient reports mild morning headaches and occasional dizziness over the past week.",
        objective:
          "Primary care teleconsultation completed; home blood pressure log requested.",
        assessment:
          "Mild morning cephalgia and intermittent dizziness, rule out blood pressure fluctuation or dehydration.",
        plan: "1. Maintain twice-daily blood pressure log for 7 days.\n2. Ensure adequate hydration.\n3. Follow up in 1 week or sooner if dizziness worsens.",
        patientSummary:
          "Check and write down your blood pressure twice daily for 7 days, drink plenty of water, and return for follow-up in 1 week (or sooner if dizziness worsens).",
        approvedAt: new Date(),
        approvedBy: "Dr. Anjali Rao",
      },
    });

    await Visit.create({
      doctorId: doctor._id,
      patientId: patientDocs["PAT-102"]._id,
      visitType: "Primary Care Follow-up",
      status: "IN_PROGRESS",
      doctorConsent: true,
      patientConsent: false,
      consentStatus: "PENDING",
    });

    await Visit.create({
      doctorId: doctor._id,
      patientId: patientDocs["PAT-103"]._id,
      visitType: "Primary Care Follow-up",
      status: "PENDING_REVIEW",
      doctorConsent: true,
      patientConsent: false,
      consentStatus: "PENDING",
    });

    await AuditLog.create({
      visitId: approvedVisit._id,
      actorId: doctor._id,
      actorRole: "system",
      action: "SEED_INITIALIZED",
      details: { message: "Sample doctor, patients, and multilingual visits initialized." },
    });
  }
}

module.exports = { ensureSampleData };
