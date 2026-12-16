const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");

process.env.JWT_SECRET = "test_jwt_secret_convo_notes";
process.env.SARVAM_API_KEY = "test_sarvam_key";

const { createApp } = require("../server");
const { ensureSampleData } = require("../seed/sampleData");
const { buildDeterministicEnglishSoap, generateEnglishSoapNote } = require("../services/aiService");
const Visit = require("../models/Visit");

let mongoServer;
let server;
let baseUrl;
const originalFetch = global.fetch;
const sarvamCalls = [];

function installSarvamFetchMock() {
  global.fetch = async (url, init = {}) => {
    const urlStr = String(url);
    if (!urlStr.startsWith("https://api.sarvam.ai")) {
      return originalFetch(url, init);
    }

    sarvamCalls.push({ url: urlStr, headers: init.headers });

    if (urlStr.endsWith("/speech-to-text")) {
      const mode = typeof init.body?.get === "function" ? init.body.get("mode") : "transcribe";
      return new Response(
        JSON.stringify({
          request_id: "sarvam-stt-1",
          transcript:
            mode === "translate"
              ? "I have had a fever for two days."
              : "मुझे दो दिन से बुखार है",
          language_code: mode === "translate" ? "en-IN" : "hi-IN",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (urlStr.endsWith("/text-lid")) {
      const body = JSON.parse(init.body || "{}");
      const txt = body.input || "";
      let language_code = "en-IN";
      if (/[\u0900-\u097F]/.test(txt)) language_code = "hi-IN";
      else if (/[\u0B80-\u0BFF]/.test(txt)) language_code = "ta-IN";
      else if (/[\u0D00-\u0D7F]/.test(txt)) language_code = "ml-IN";
      return new Response(
        JSON.stringify({ request_id: "sarvam-lid-1", language_code }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (urlStr.endsWith("/translate")) {
      const body = JSON.parse(init.body || "{}");
      const input = body.input || "";
      const target = body.target_language_code || "en-IN";
      let translated_text = input;
      if (target === "ta-IN") {
        translated_text = "இன்று உங்களுக்கு என்ன பிரச்சனை? (Tamil)";
      } else if (target === "hi-IN") {
        translated_text = "कल से शरीर में दर्द भी है। (Hindi)";
      } else if (target === "ml-IN") {
        translated_text = "ഇന്ന് നിങ്ങൾക്ക് എന്താണ് ബുദ്ധിമുട്ട്? (Malayalam)";
      } else if (input.includes("बुखार")) {
        translated_text = "I have had a fever for two days.";
      } else if (/[\u0B80-\u0BFF]/.test(input)) {
        translated_text = "I also have mild body ache since yesterday.";
      } else if (/[\u0D00-\u0D7F]/.test(input)) {
        translated_text = "I also feel tired since morning.";
      }
      return new Response(
        JSON.stringify({
          request_id: "sarvam-tr-1",
          translated_text,
          source_language_code: body.source_language_code || "hi-IN",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (urlStr.endsWith("/v2/chat/completions")) {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  "<think>Evaluating line-by-line in third-person clinical speech.</think>\n```json\n" +
                  JSON.stringify({
                    subjective:
                      "The patient reports a two-day history of fever and mild body ache since the previous day.",
                    objective:
                      "No vital signs or physical examination findings documented during teleconsultation.",
                    assessment: "Acute febrile illness with myalgia.",
                    plan: "1. Advised oral hydration and rest.\n2. Follow-up scheduled for 2026-12-25.",
                    patientSummary:
                      "Stay hydrated, rest, and return for your follow-up on 2026-12-25.",
                    followUpDate: "2026-12-25",
                  }) +
                  "\n```",
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    throw new Error(`Unexpected Sarvam URL in test: ${urlStr}`);
  };
}

test.before(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  await ensureSampleData();
  installSarvamFetchMock();

  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  global.fetch = originalFetch;
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (mongoServer) await mongoServer.stop();
});

async function api(path, options = {}, token = "") {
  const isForm = options.body instanceof FormData;
  const headers = {
    ...(isForm ? {} : { "Content-Type": "application/json" }),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(options.headers || {}),
  };
  const res = await originalFetch(`${baseUrl}${path}`, { ...options, headers });
  const ct = res.headers.get("content-type") || "";
  const data = ct.includes("application/json") ? await res.json() : await res.text();
  return { status: res.status, data };
}

test("Full clinical consultation flow: auth, WebRTC signaling, Sarvam AI multi-language switch, zero-storage purge, and English SOAP", async () => {
  // 1. Health check
  const health = await api("/api/health");
  assert.equal(health.status, 200);
  assert.equal(health.data.aiProvider, "sarvam-ai");
  assert.equal(health.data.zeroAudioStorage, true);

  // 2. Auth guards (safe bcrypt string validation + role enforcement)
  const badLogin = await api("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: "dr.anjali@convo.local" }),
  });
  assert.equal(badLogin.status, 400);

  const wrongPortal = await api("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({
      email: "dr.anjali@convo.local",
      password: "Doctor@123",
      role: "patient",
    }),
  });
  assert.equal(wrongPortal.status, 403);

  const docLogin = await api("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({
      email: "dr.anjali@convo.local",
      password: "Doctor@123",
      role: "doctor",
    }),
  });
  assert.equal(docLogin.status, 200);
  assert.equal(docLogin.data.user.role, "doctor");
  const doctorToken = docLogin.data.token;

  const patLogin = await api("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({
      email: "arjun@convo.local",
      password: "Patient@123",
      role: "patient",
    }),
  });
  assert.equal(patLogin.status, 200);
  assert.equal(patLogin.data.user.role, "patient");
  const patientToken = patLogin.data.token;

  // 3. Verify New Consultation patient dropdown matches exact 3 login patients (PAT-101, PAT-102, PAT-103)
  const patientsRes = await api("/api/visits/patients", {}, doctorToken);
  assert.equal(patientsRes.data.patients.length, 3);
  const arjun = patientsRes.data.patients.find((p) => p.patientCode === "PAT-103");
  assert.ok(arjun);

  // Also verify Arjun Menon starts clean with no pre-existing unapproved call/visit
  const initialVisitsRes = await api("/api/visits", {}, doctorToken);
  assert.equal(
    initialVisitsRes.data.visits.some((v) => v.patientId?.patientCode === "PAT-103"),
    false
  );

  const created = await api(
    "/api/visits",
    {
      method: "POST",
      body: JSON.stringify({ patientId: arjun._id, visitType: "Primary Care Follow-up" }),
    },
    doctorToken
  );
  assert.equal(created.status, 201);
  const visitId = created.data.visit._id;
  assert.equal(created.data.visit.doctorConsent, false);
  assert.equal(created.data.visit.patientConsent, false);
  assert.equal(created.data.visit.consentStatus, "PENDING");
  assert.equal(created.data.visit.callState.status, "DISCONNECTED");

  // 4. Reject audio/text turns while dual consent is PENDING (zero storage)
  const blockedForm = new FormData();
  blockedForm.append("audio", new Blob([Buffer.from("dummy-audio")], { type: "audio/webm" }), "test.webm");
  const blockedAudio = await api(
    `/api/visits/${visitId}/audio-turn`,
    { method: "POST", body: blockedForm },
    doctorToken
  );
  assert.equal(blockedAudio.status, 403);

  // 5. Two-way WebRTC call offer -> answer -> ICE -> stays CONNECTED across polls
  const callId = "call-verify-101";
  const offerRes = await api(
    `/api/visits/${visitId}/call/offer`,
    {
      method: "POST",
      body: JSON.stringify({ callId, offer: { type: "offer", sdp: "v=0\r\n" } }),
    },
    doctorToken
  );
  assert.equal(offerRes.status, 200);
  assert.equal(offerRes.data.callState.status, "RINGING");

  const answerRes = await api(
    `/api/patient-portal/visits/${visitId}/call/answer`,
    {
      method: "POST",
      body: JSON.stringify({ callId, answer: { type: "answer", sdp: "v=0\r\n" } }),
    },
    patientToken
  );
  assert.equal(answerRes.status, 200);
  assert.equal(answerRes.data.callState.status, "CONNECTED");

  const docIce = await api(
    `/api/visits/${visitId}/call/ice-candidate`,
    {
      method: "POST",
      body: JSON.stringify({ callId, candidate: { candidate: "candidate:1" } }),
    },
    doctorToken
  );
  assert.equal(docIce.status, 200);
  assert.equal(docIce.data.callState.doctorIceCandidates.length, 1);

  // Poll on doctor confirms call remains CONNECTED
  const docPoll = await api(`/api/visits/${visitId}`, {}, doctorToken);
  assert.equal(docPoll.data.visit.callState.status, "CONNECTED");

  // 6. Both Doctor and Patient manually grant consent -> consentStatus becomes GRANTED
  const docGrantRes = await api(
    `/api/visits/${visitId}/consent`,
    { method: "POST", body: JSON.stringify({ granted: true }) },
    doctorToken
  );
  assert.equal(docGrantRes.status, 200);
  assert.equal(docGrantRes.data.visit.doctorConsent, true);
  assert.equal(docGrantRes.data.visit.consentStatus, "PENDING");

  const grantRes = await api(
    `/api/patient-portal/visits/${visitId}/consent`,
    { method: "POST", body: JSON.stringify({ granted: true }) },
    patientToken
  );
  assert.equal(grantRes.status, 200);
  assert.equal(grantRes.data.visit.consentStatus, "GRANTED");

  // Turn 1: Doctor speaks English -> questions alone are not added as fake treatment plans
  const turn1 = await api(
    `/api/visits/${visitId}/text-turn`,
    {
      method: "POST",
      body: JSON.stringify({ text: "What brings you in today?", speakerRole: "doctor" }),
    },
    doctorToken
  );
  assert.equal(turn1.status, 200);
  assert.equal(turn1.data.turn.detectedLanguage, "en-IN");
  assert.equal(turn1.data.visit.soapDraft.plan, "");

  // Turn 2: Patient sends audio in Hindi -> Sarvam STT detects hi-IN autonomously (new Patient paragraph)
  const audioForm = new FormData();
  audioForm.append("audio", new Blob([Buffer.from("fake-wav-bytes")], { type: "audio/wav" }), "pat.wav");
  const turn2 = await api(
    `/api/patient-portal/visits/${visitId}/audio-turn`,
    { method: "POST", body: audioForm },
    patientToken
  );
  assert.equal(turn2.status, 200);
  assert.equal(turn2.data.turn.detectedLanguage, "hi-IN");
  assert.equal(turn2.data.visit.subtitles.length, 2);

  // Turn 3: Patient continues speaking and switches mid-turn to Tamil -> merges into SAME Patient paragraph!
  const turn3 = await api(
    `/api/patient-portal/visits/${visitId}/text-turn`,
    {
      method: "POST",
      body: JSON.stringify({ text: "நேற்றிலிருந்து உடம்பு வலியும் உள்ளது." }),
    },
    patientToken
  );
  assert.equal(turn3.status, 200);
  assert.equal(turn3.data.turn.detectedLanguage, "ta-IN");
  assert.equal(turn3.data.turn.switchedFromLanguage, "hi-IN");
  // Still 2 paragraphs total because Patient continued talking without Doctor interrupting
  assert.equal(turn3.data.visit.subtitles.length, 2);
  assert.match(turn3.data.visit.subtitles[1].originalText, /बुखार/);
  assert.match(turn3.data.visit.subtitles[1].originalText, /உடம்பு வலியும்/);
  assert.match(turn3.data.visit.dialogueSummary, /Doctor:/);
  assert.match(turn3.data.visit.dialogueSummary, /Patient:/);

  // Verify Sarvam AI API headers used api-subscription-key
  assert.ok(sarvamCalls.some((c) => c.url.includes("/speech-to-text")));
  assert.ok(sarvamCalls.every((c) => c.headers["api-subscription-key"] === "test_sarvam_key"));

  // Verify bilingual Q&A translation + speaker switch interruption cuts the Patient paragraph and starts new Doctor/Patient paragraphs:
  // - English turn (subtitles[0]) MUST translate into Tamil (ta-IN) when ta-IN pair is requested (never English->English)
  // - Merged Patient turn (subtitles[1]) MUST translate into English (en-IN) (never Tamil->Tamil)
  const taSubRes = await api(
    `/api/patient-portal/visits/${visitId}?targetLanguage=ta-IN`,
    {},
    patientToken
  );
  assert.equal(taSubRes.status, 200);
  assert.equal(taSubRes.data.visit.subtitles[0].detectedLanguage, "en-IN");
  assert.equal(taSubRes.data.visit.subtitles[0].targetLanguage, "ta-IN");
  assert.match(taSubRes.data.visit.subtitles[0].translatedText, /Tamil/);
  assert.equal(taSubRes.data.visit.subtitles[1].detectedLanguage, "ta-IN");
  assert.equal(taSubRes.data.visit.subtitles[1].targetLanguage, "en-IN");
  assert.match(
    taSubRes.data.visit.subtitles[1].translatedText,
    /I have had a fever for two days/
  );
  assert.match(
    taSubRes.data.visit.subtitles[1].translatedText,
    /I also have mild body ache since yesterday/
  );

  // Doctor interrupts/speaks with medication & next appointment date -> third-person medical SOAP + followUpDate extracted
  const docTurn2 = await api(
    `/api/visits/${visitId}/text-turn`,
    {
      method: "POST",
      body: JSON.stringify({
        text: "Please stay hydrated and return for your next appointment on 2026-12-25.",
        speakerRole: "doctor",
      }),
    },
    doctorToken
  );
  assert.equal(docTurn2.status, 200);
  assert.equal(docTurn2.data.visit.subtitles.length, 3);
  assert.equal(docTurn2.data.visit.followUpDate, "2026-12-25");
  assert.match(docTurn2.data.visit.soapDraft.subjective, /The patient/i);
  assert.match(docTurn2.data.visit.soapDraft.plan, /Advised the patient to/i);
  assert.doesNotMatch(docTurn2.data.visit.soapDraft.subjective, /\bI have\b/i);

  const patTurn3 = await api(
    `/api/patient-portal/visits/${visitId}/text-turn`,
    { method: "POST", body: JSON.stringify({ text: "രാവിലെ മുതൽ ക്ഷീണമുണ്ട്." }) },
    patientToken
  );
  assert.equal(patTurn3.status, 200);
  assert.equal(patTurn3.data.turn.detectedLanguage, "ml-IN");
  assert.equal(patTurn3.data.turn.targetLanguage, "en-IN");

  // Auto-bilingual mode pairs English with the latest detected Indian language (ml-IN)
  const autoSubRes = await api(`/api/visits/${visitId}?targetLanguage=auto`, {}, doctorToken);
  assert.equal(autoSubRes.data.visit.subtitles.length, 4);
  assert.equal(autoSubRes.data.visit.subtitles[0].targetLanguage, "ml-IN");
  assert.match(autoSubRes.data.visit.subtitles[0].translatedText, /Malayalam/);

  // Verify Hindi <-> Tamil direct any-language translation when Doctor prefers Hindi and Patient prefers Tamil
  await api(
    `/api/visits/${visitId}/preferred-language`,
    { method: "POST", body: JSON.stringify({ language: "hi-IN" }) },
    doctorToken
  );
  await api(
    `/api/patient-portal/visits/${visitId}/preferred-language`,
    { method: "POST", body: JSON.stringify({ language: "ta-IN" }) },
    patientToken
  );

  const hiToTaTurn = await api(
    `/api/visits/${visitId}/text-turn`,
    {
      method: "POST",
      body: JSON.stringify({ text: "आपको कब से बुखार है?", speakerRole: "doctor" }),
    },
    doctorToken
  );
  assert.equal(hiToTaTurn.status, 200);
  assert.equal(hiToTaTurn.data.turn.detectedLanguage, "hi-IN");
  const docHiSub = hiToTaTurn.data.visit.subtitles[hiToTaTurn.data.visit.subtitles.length - 1];
  assert.equal(docHiSub.targetLanguage, "ta-IN");
  assert.match(docHiSub.translatedText, /Tamil/);

  const taToHiRes = await api(
    `/api/visits/${visitId}?targetLanguage=hi-IN`,
    {},
    doctorToken
  );
  const patTaSub = taToHiRes.data.visit.subtitles.find((s) => s.speakerRole === "patient");
  assert.equal(patTaSub.targetLanguage, "hi-IN");
  assert.match(patTaSub.translatedText, /Hindi/);

  // 7. Revoke consent while call stays CONNECTED -> zero-storage purge persists across polls
  const revokeRes = await api(
    `/api/patient-portal/visits/${visitId}/consent`,
    { method: "POST", body: JSON.stringify({ granted: false }) },
    patientToken
  );
  assert.equal(revokeRes.status, 200);
  assert.equal(revokeRes.data.visit.consentStatus, "REVOKED");
  assert.equal(revokeRes.data.visit.callState.status, "CONNECTED");
  assert.equal(revokeRes.data.visit.subtitles.length, 0);
  assert.equal(revokeRes.data.visit.dialogues.length, 0);
  assert.equal(revokeRes.data.visit.transcript, "");
  assert.equal(revokeRes.data.visit.dialogueSummary, "");
  assert.equal(revokeRes.data.visit.detectedLanguages.length, 0);
  assert.equal(revokeRes.data.visit.soapDraft.subjective, "");

  // Reload/poll from DB confirms purge persisted
  const persisted = await Visit.findById(visitId);
  assert.equal(persisted.subtitles.length, 0);
  assert.equal(persisted.dialogueSummary, "");

  // 8. Re-consent works and allows fresh turns + English SOAP approval + Archive download
  const reconsent = await api(
    `/api/patient-portal/visits/${visitId}/consent`,
    { method: "POST", body: JSON.stringify({ granted: true }) },
    patientToken
  );
  assert.equal(reconsent.data.visit.consentStatus, "GRANTED");

  await api(
    `/api/patient-portal/visits/${visitId}/text-turn`,
    { method: "POST", body: JSON.stringify({ text: "मुझे दो दिन से बुखार है" }) },
    patientToken
  );

  const approveRes = await api(
    `/api/visits/${visitId}/soap/approve`,
    {
      method: "POST",
      body: JSON.stringify({
        subjective: "Fever for two days.",
        objective: "Teleconsult completed.",
        assessment: "Viral fever.",
        plan: "Rest and hydration.",
        patientSummary: "Rest, hydrate, and monitor temperature.",
        followUpDate: "2026-12-21",
      }),
    },
    doctorToken
  );
  assert.equal(approveRes.status, 200);
  assert.equal(approveRes.data.visit.status, "APPROVED");
  assert.equal(approveRes.data.visit.followUpDate, "2026-12-21");

  const archiveRes = await api(`/api/patient-portal/visits/${visitId}/soap-archive`, {}, patientToken);
  assert.equal(archiveRes.status, 200);
  assert.match(archiveRes.data, /ENGLISH SOAP NOTE/);
  assert.match(archiveRes.data, /2026-12-21/);

  // 9. Hang up WebRTC call cleanly
  const hangupRes = await api(
    `/api/visits/${visitId}/call/hangup`,
    { method: "POST", body: JSON.stringify({ callId }) },
    doctorToken
  );
  assert.equal(hangupRes.status, 200);
  assert.equal(hangupRes.data.callState.status, "ENDED");

  // 10. Create another visit, verify unapproved logs are hidden in Patient Portal history, and test Reject Note
  const visit2Res = await api(
    "/api/visits",
    {
      method: "POST",
      body: JSON.stringify({ patientId: arjun._id, visitType: "Medication Check" }),
    },
    doctorToken
  );
  const visit2Id = visit2Res.data.visit._id;
  await api(`/api/visits/${visit2Id}/consent`, { method: "POST", body: JSON.stringify({ granted: true }) }, doctorToken);
  await api(`/api/patient-portal/visits/${visit2Id}/consent`, { method: "POST", body: JSON.stringify({ granted: true }) }, patientToken);
  await api(
    `/api/visits/${visit2Id}/text-turn`,
    { method: "POST", body: JSON.stringify({ text: "Check blood pressure.", speakerRole: "doctor" }) },
    doctorToken
  );

  // Patient Portal list should NOT expose unapproved draft/logs when call is not CONNECTED and note is not APPROVED
  const patListRes = await api("/api/patient-portal/visits", {}, patientToken);
  const v2InPat = patListRes.data.visits.find((v) => v._id === visit2Id);
  assert.equal(v2InPat.subtitles.length, 0);
  assert.equal(v2InPat.dialogueSummary, "");
  assert.equal(v2InPat.soapDraft.subjective, "");

  // Doctor rejects note -> status REJECTED and all notes wiped
  const rejectRes = await api(`/api/visits/${visit2Id}/soap/reject`, { method: "POST" }, doctorToken);
  assert.equal(rejectRes.status, 200);
  assert.equal(rejectRes.data.visit.status, "REJECTED");
  assert.equal(rejectRes.data.visit.subtitles.length, 0);
  assert.equal(rejectRes.data.visit.dialogueSummary, "");
  assert.equal(rejectRes.data.visit.soapDraft.subjective, "");

  // 11. Verify line-by-line Q&A clinical SOAP evaluation & <think>-wrapped Sarvam JSON parsing
  const lineByLineSoap = buildDeterministicEnglishSoap(
    [
      { speakerRole: "doctor", speakerLabel: "Doctor", englishText: "Do you have shortness of breath?" },
      { speakerRole: "patient", speakerLabel: "Patient", englishText: "No. I have mild headache since morning." },
      { speakerRole: "doctor", speakerLabel: "Doctor", englishText: "Take paracetamol 500 mg after food. Come back on 2026-12-28." },
    ],
    "Primary Care Follow-up"
  );
  assert.match(lineByLineSoap.subjective, /denies shortness of breath/i);
  assert.match(lineByLineSoap.subjective, /The patient has mild headache since morning/i);
  assert.match(lineByLineSoap.plan, /1\. Advised the patient to take paracetamol 500 mg after food\./i);
  assert.equal(lineByLineSoap.followUpDate, "2026-12-28");

  const llmSoap = await generateEnglishSoapNote(
    [
      { speakerRole: "doctor", speakerLabel: "Doctor", englishText: "How long have you had fever?" },
      { speakerRole: "patient", speakerLabel: "Patient", englishText: "Two days." },
    ],
    "Primary Care Follow-up"
  );
  assert.match(llmSoap.subjective, /The patient reports a two-day history of fever/i);
  assert.equal(llmSoap.followUpDate, "2026-12-25");
});
