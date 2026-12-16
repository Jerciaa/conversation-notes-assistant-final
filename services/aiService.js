const SARVAM_BASE_URL = process.env.SARVAM_BASE_URL || "https://api.sarvam.ai";
const SARVAM_STT_MODEL = process.env.SARVAM_STT_MODEL || "saaras:v4";
const SARVAM_TRANSLATE_MODEL = process.env.SARVAM_TRANSLATE_MODEL || "mayura:v1";
const SARVAM_CHAT_MODEL = process.env.SARVAM_CHAT_MODEL || "sarvam-105b";

const SUPPORTED_LANGUAGES = [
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

function getSarvamApiKey() {
  const key = process.env.SARVAM_API_KEY || "";
  if (!key || key === "your_sarvam_api_key_here") return "";
  return key.trim();
}

function normalizeLanguageCode(code) {
  if (!code || typeof code !== "string") return "en-IN";
  const cleaned = code.trim();
  if (cleaned === "en" || cleaned === "en-US" || cleaned === "en-GB") return "en-IN";
  if (cleaned === "hi") return "hi-IN";
  if (cleaned === "ta") return "ta-IN";
  if (cleaned === "te") return "te-IN";
  if (cleaned === "kn") return "kn-IN";
  if (cleaned === "ml") return "ml-IN";
  if (cleaned === "bn") return "bn-IN";
  if (cleaned === "mr") return "mr-IN";
  if (cleaned === "gu") return "gu-IN";
  if (cleaned === "pa") return "pa-IN";
  if (cleaned === "or" || cleaned === "od") return "od-IN";
  return cleaned;
}

/**
 * Local script heuristic used ONLY when SARVAM_API_KEY is absent in offline dev/tests.
 */
function inferLanguageFromScript(text) {
  if (!text || typeof text !== "string") return "en-IN";
  if (/[\u0900-\u097F]/.test(text)) return "hi-IN";
  if (/[\u0B80-\u0BFF]/.test(text)) return "ta-IN";
  if (/[\u0C00-\u0C7F]/.test(text)) return "te-IN";
  if (/[\u0C80-\u0CFF]/.test(text)) return "kn-IN";
  if (/[\u0D00-\u0D7F]/.test(text)) return "ml-IN";
  if (/[\u0980-\u09FF]/.test(text)) return "bn-IN";
  if (/[\u0A80-\u0AFF]/.test(text)) return "gu-IN";
  if (/[\u0A00-\u0A7F]/.test(text)) return "pa-IN";
  if (/[\u0B00-\u0B7F]/.test(text)) return "od-IN";
  return "en-IN";
}

/**
 * Autonomous per-turn language identification using Sarvam AI /text-lid.
 */
async function detectLanguageWithSarvam(text) {
  const apiKey = getSarvamApiKey();
  if (!apiKey || !text?.trim()) {
    return inferLanguageFromScript(text);
  }

  try {
    const response = await fetch(`${SARVAM_BASE_URL}/text-lid`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "api-subscription-key": apiKey,
      },
      body: JSON.stringify({ input: text.trim() }),
    });

    if (!response.ok) {
      return inferLanguageFromScript(text);
    }

    const data = await response.json();
    return normalizeLanguageCode(data?.language_code || inferLanguageFromScript(text));
  } catch {
    return inferLanguageFromScript(text);
  }
}

/**
 * Sarvam AI /translate exclusively for subtitle & dialogue translation.
 */
async function translateTextWithSarvam(text, sourceLanguage, targetLanguage = "en-IN") {
  const trimmed = (text || "").trim();
  if (!trimmed) return "";

  const src = normalizeLanguageCode(sourceLanguage);
  const tgt = normalizeLanguageCode(targetLanguage || "en-IN");

  if (src === tgt) {
    return trimmed;
  }

  const apiKey = getSarvamApiKey();
  if (!apiKey) {
    return `[Sarvam Translate -> ${tgt}] ${trimmed}`;
  }

  try {
    const response = await fetch(`${SARVAM_BASE_URL}/translate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "api-subscription-key": apiKey,
      },
      body: JSON.stringify({
        input: trimmed,
        source_language_code: src || "auto",
        target_language_code: tgt,
        model: SARVAM_TRANSLATE_MODEL,
        numerals_format: "international",
      }),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      console.warn("Sarvam translate non-OK:", response.status, errText);
      return trimmed;
    }

    const data = await response.json();
    return (data?.translated_text || trimmed).trim();
  } catch (err) {
    console.warn("Sarvam translate error:", err.message);
    return trimmed;
  }
}

/**
 * Sarvam AI /speech-to-text exclusively for audio transcription and autonomous per-turn language ID.
 * Never pre-sets or locks a fixed patient language.
 */
async function transcribeAudioWithSarvam({ buffer, mimeType = "audio/webm", filename = "turn.webm" }) {
  if (!buffer || buffer.length === 0) {
    throw new Error("Empty audio buffer.");
  }

  const apiKey = getSarvamApiKey();
  if (!apiKey) {
    throw new Error(
      "SARVAM_API_KEY is not configured. Add SARVAM_API_KEY to enable live Sarvam AI audio transcription."
    );
  }

  const cleanMime = String(mimeType || "audio/webm").split(";")[0].trim() || "audio/webm";
  const cleanFilename =
    filename && filename.includes(".")
      ? filename
      : cleanMime.includes("ogg")
      ? "turn.ogg"
      : cleanMime.includes("wav")
      ? "turn.wav"
      : "turn.webm";

  const makeForm = (modelName, mode) => {
    const form = new FormData();
    const blob = new Blob([buffer], { type: cleanMime });
    form.append("file", blob, cleanFilename);
    form.append("model", modelName);
    if (mode) {
      form.append("mode", mode);
    }
    return form;
  };

  let activeSttModel = SARVAM_STT_MODEL;
  let transcribeResp = await fetch(`${SARVAM_BASE_URL}/speech-to-text`, {
    method: "POST",
    headers: {
      "api-subscription-key": apiKey,
    },
    body: makeForm(activeSttModel, "transcribe"),
  });

  if (!transcribeResp.ok && transcribeResp.status !== 429 && transcribeResp.status !== 402 && activeSttModel !== "saaras:v3") {
    const fallbackResp = await fetch(`${SARVAM_BASE_URL}/speech-to-text`, {
      method: "POST",
      headers: {
        "api-subscription-key": apiKey,
      },
      body: makeForm("saaras:v3", "transcribe"),
    }).catch(() => null);
    if (fallbackResp && fallbackResp.ok) {
      activeSttModel = "saaras:v3";
      transcribeResp = fallbackResp;
    }
  }

  if (!transcribeResp.ok) {
    const errBody = await transcribeResp.text().catch(() => "");
    const err = new Error(
      transcribeResp.status === 429 || transcribeResp.status === 402
        ? `Sarvam AI quota/rate limit reached (${transcribeResp.status}). Pausing live speech capture briefly.`
        : `Sarvam STT failed (${transcribeResp.status}): ${errBody || "Unknown error"}`
    );
    err.statusCode = transcribeResp.status;
    throw err;
  }

  const transcribeData = await transcribeResp.json();
  const originalText = (transcribeData?.transcript || "").trim();
  const scriptLang = inferLanguageFromScript(originalText);
  let detectedLanguage = normalizeLanguageCode(
    transcribeData?.language_code || (await detectLanguageWithSarvam(originalText))
  );
  // If audio was code-mixed (e.g. English + Tamil/Hindi/Malayalam) and Indic script is present,
  // honor the detected Indic language so both languages are translated cleanly.
  if (detectedLanguage === "en-IN" && scriptLang !== "en-IN") {
    detectedLanguage = scriptLang;
  }

  if (!originalText) {
    return {
      originalText: "",
      englishText: "",
      detectedLanguage,
      provider: "sarvam-ai",
    };
  }

  // 2. Obtain English translation via fast JSON /translate (avoids second audio upload latency)
  let englishText = originalText;
  const hasIndicScript = scriptLang !== "en-IN";
  if (detectedLanguage !== "en-IN" || hasIndicScript) {
    const sourceLangForTranslate = detectedLanguage !== "en-IN" ? detectedLanguage : scriptLang;
    englishText = await translateTextWithSarvam(originalText, sourceLangForTranslate, "en-IN");
  }

  return {
    originalText,
    englishText,
    detectedLanguage,
    provider: "sarvam-ai",
  };
}

/**
 * Process either an in-memory audio turn or a text turn through Sarvam AI exclusively,
 * detecting language autonomously on every turn and flagging mid-conversation language switches.
 */
async function processConsultationTurn({
  audioBuffer = null,
  mimeType = "audio/webm",
  filename = "turn.webm",
  text = "",
  speakerRole,
  targetLanguage = "auto",
  partnerLanguage = null,
  previousSpeakerLanguage = null,
}) {
  const speakerLabel = speakerRole === "doctor" ? "Doctor" : "Patient";
  let originalText = "";
  let englishText = "";
  let detectedLanguage = "en-IN";

  if (audioBuffer && audioBuffer.length > 0) {
    const sttResult = await transcribeAudioWithSarvam({
      buffer: audioBuffer,
      mimeType,
      filename,
    });
    originalText = sttResult.originalText;
    englishText = sttResult.englishText;
    detectedLanguage = sttResult.detectedLanguage;
  } else if (typeof text === "string" && text.trim()) {
    originalText = text.trim();
    const scriptLang = inferLanguageFromScript(originalText);
    detectedLanguage = await detectLanguageWithSarvam(originalText);
    if (detectedLanguage === "en-IN" && scriptLang !== "en-IN") {
      detectedLanguage = scriptLang;
    }
    englishText =
      detectedLanguage === "en-IN"
        ? originalText
        : await translateTextWithSarvam(originalText, detectedLanguage, "en-IN");
  } else {
    throw new Error("Audio buffer or non-empty text turn is required.");
  }

  if (!originalText) {
    return null;
  }

  // Bilingual pairing rule:
  // - Non-English (Tamil, Hindi, Malayalam, etc.) -> ALWAYS translates to English (en-IN)
  // - English (en-IN) -> translates to the chosen/detected Indian partner language (never English->English)
  const rawPreferred =
    targetLanguage && targetLanguage !== "auto" && targetLanguage !== "en-IN"
      ? normalizeLanguageCode(targetLanguage)
      : partnerLanguage && partnerLanguage !== "auto" && partnerLanguage !== "en-IN"
      ? normalizeLanguageCode(partnerLanguage)
      : null;

  let bilingualTarget = "en-IN";
  let translatedText = englishText || originalText;

  if (detectedLanguage === "en-IN") {
    if (rawPreferred && rawPreferred !== "en-IN") {
      bilingualTarget = rawPreferred;
      translatedText = await translateTextWithSarvam(originalText, "en-IN", bilingualTarget);
    } else {
      bilingualTarget = "en-IN";
      translatedText = originalText;
    }
  } else {
    // Any Indian language -> English
    bilingualTarget = "en-IN";
    translatedText =
      englishText || (await translateTextWithSarvam(originalText, detectedLanguage, "en-IN"));
  }

  const switchedFromLanguage =
    previousSpeakerLanguage && previousSpeakerLanguage !== detectedLanguage
      ? previousSpeakerLanguage
      : null;

  return {
    id: `sub-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    speakerRole,
    speakerLabel,
    originalText,
    translatedText,
    englishText: englishText || originalText,
    translations: {
      [detectedLanguage]: originalText,
      "en-IN": englishText || originalText,
      ...(bilingualTarget !== "en-IN" ? { [bilingualTarget]: translatedText } : {}),
    },
    detectedLanguage,
    targetLanguage: bilingualTarget,
    switchedFromLanguage,
    provider: "sarvam-ai",
    timestamp: new Date(),
  };
}

function extractFollowUpFromText(text = "") {
  if (!text || typeof text !== "string") return "";

  const isoMatch = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (isoMatch) return isoMatch[1];

  const slashDateMatch = text.match(/\b(\d{1,2}[/-]\d{1,2}[/-]20\d{2})\b/);
  if (slashDateMatch) return slashDateMatch[1];

  const monthDateMatch = text.match(
    /\b(\d{1,2}(?:st|nd|rd|th)?\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?:\s+20\d{2})?|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s*20\d{2})?)\b/i
  );
  if (monthDateMatch) return monthDateMatch[1].trim();

  const appointmentMatch = text.match(
    /\b(?:follow[\s-]?up|next\s+(?:visit|consultation|appointment)|come\s+back|visit\s+again|review|return)\s+(?:in|after|on|around)?\s*([a-zA-Z0-9,\s-]{2,30})/i
  );
  if (appointmentMatch) {
    return appointmentMatch[1].replace(/[.;?!].*$/, "").trim();
  }

  const relativeMatch = text.match(
    /\b(tomorrow|next\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|week|month))\b/i
  );
  if (relativeMatch) return relativeMatch[1].trim();

  return "";
}

function splitCleanSentences(text = "") {
  return String(text || "")
    .split(/(?<=[.?!])\s+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .filter(
      (s) =>
        !/^(?:hello|hi|hey|good\s+(?:morning|afternoon|evening)|okay|ok|yes|no|yeah|sure|thank\s+you|thanks|bye|goodbye)[.!,\s]*$/i.test(
          s
        )
    );
}

function convertPatientSentenceToThirdPerson(sentence) {
  let s = sentence
    .replace(/^(?:hello|hi|hey|doctor|dr\.?)[,\s]+/i, "")
    .replace(/\bI\s+have\s+been\s+having\b/gi, "the patient has been experiencing")
    .replace(/\bI've\s+been\s+having\b/gi, "the patient has been experiencing")
    .replace(/\bI\s+have\b/gi, "the patient has")
    .replace(/\bI've\b/gi, "the patient has")
    .replace(/\bI\s+am\b/gi, "the patient is")
    .replace(/\bI'm\b/gi, "the patient is")
    .replace(/\bI\s+was\b/gi, "the patient was")
    .replace(/\bI\s+feel\b/gi, "the patient feels")
    .replace(/\bI\b/gi, "the patient")
    .replace(/\bmy\b/gi, "their")
    .replace(/\bme\b/gi, "the patient")
    .trim();

  if (!s) return "";
  s = s.charAt(0).toLowerCase() + s.slice(1);
  if (!/^the patient\b/i.test(s)) {
    s = `The patient reports that ${s}`;
  } else {
    s = `The patient ${s.slice("the patient".length).trim()}`;
  }
  return /[.?!]$/.test(s) ? s : `${s}.`;
}

function convertDoctorInstructionToThirdPerson(sentence) {
  const trimmed = sentence.trim();
  if (!trimmed || trimmed.endsWith("?")) return "";
  if (/^(?:how\s+are\s+you|what\s+brings\s+you|tell\s+me)/i.test(trimmed)) return "";

  let s = trimmed
    .replace(/^(?:please\s+|kindly\s+|you\s+should\s+|you\s+can\s+|you\s+need\s+to\s+|make\s+sure\s+to\s+)/i, "")
    .replace(/\byour\b/gi, "their")
    .replace(/\byou\b/gi, "the patient")
    .trim();

  if (!s) return "";
  s = s.charAt(0).toLowerCase() + s.slice(1);
  const formatted = `Advised the patient to ${s}`;
  return /[.?!]$/.test(formatted) ? formatted : `${formatted}.`;
}

function buildDeterministicEnglishSoap(dialogues = [], visitType = "Primary Care Follow-up") {
  const patientTurns = dialogues
    .filter((d) => d.speakerRole === "patient")
    .map((d) => d.englishText || d.originalText)
    .filter(Boolean);
  const doctorTurns = dialogues
    .filter((d) => d.speakerRole === "doctor")
    .map((d) => d.englishText || d.originalText)
    .filter(Boolean);

  const doctorText = doctorTurns.join(" ");
  const patientText = patientTurns.join(" ");

  const patientSentences = splitCleanSentences(patientText).filter((s) => !s.endsWith("?"));
  const subjective = patientSentences.map(convertPatientSentenceToThirdPerson).filter(Boolean).join(" ");

  const objectiveRegex =
    /\b(?:bp|blood pressure|temp(?:erature)?|pulse|spo2|heart rate|respiratory|exam(?:ination)?|vitals|reading|mg\/dl|fever of|\d{2,3}\s*\/\s*\d{2,3}|\d{2,3}\.\d\s*°?[fc])\b/i;
  const doctorSentences = splitCleanSentences(doctorText);
  const objectiveSentences = doctorSentences.filter((s) => objectiveRegex.test(s) && !s.endsWith("?"));
  const objective = objectiveSentences
    .map((s) => {
      const cleaned = s.replace(/\byour\b/gi, "the patient's").replace(/\byou\b/gi, "the patient").trim();
      return /[.?!]$/.test(cleaned) ? cleaned : `${cleaned}.`;
    })
    .join(" ");

  const diagnosisRegex = /\b(?:diagnos|suspect|likely|consistent with|appears to be|acute|viral|infection|hypertension|gastritis|migraine)\b/i;
  const doctorAssessment = doctorSentences.filter((s) => diagnosisRegex.test(s) && !s.endsWith("?"));
  const assessment =
    doctorAssessment.length > 0
      ? doctorAssessment
          .map((s) => s.replace(/\byour\b/gi, "the patient's").replace(/\byou\b/gi, "the patient"))
          .join(" ")
      : subjective
      ? `Clinical evaluation based on the patient's reported presentation (${visitType}).`
      : "";

  const planSentences = doctorSentences
    .filter((s) => !objectiveRegex.test(s) && !diagnosisRegex.test(s))
    .map(convertDoctorInstructionToThirdPerson)
    .filter(Boolean);
  const plan = planSentences.join(" ");

  const patientSummary = doctorSentences
    .filter((s) => !s.endsWith("?"))
    .join(" ")
    .trim();

  const followUpDate = extractFollowUpFromText(`${doctorText} ${patientText}`);

  return {
    subjective,
    objective,
    assessment,
    plan,
    patientSummary,
    followUpDate,
  };
}

/**
 * Generates structured third-person medical English SOAP note strictly from what Doctor & Patient stated
 * (no raw dialogue quotes and no invented extra points), using Sarvam AI Chat Completions when available.
 */
async function generateEnglishSoapNote(dialogues = [], visitType = "Primary Care Follow-up") {
  if (!Array.isArray(dialogues) || dialogues.length === 0) {
    return {
      subjective: "",
      objective: "",
      assessment: "",
      plan: "",
      patientSummary: "",
      followUpDate: "",
    };
  }

  const roleLabeledEnglish = dialogues
    .map((d) => `${d.speakerLabel}: ${d.englishText || d.originalText}`)
    .join("\n");

  const apiKey = getSarvamApiKey();
  if (!apiKey) {
    return buildDeterministicEnglishSoap(dialogues, visitType);
  }

  try {
    const response = await fetch(`${SARVAM_BASE_URL}/v2/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "api-subscription-key": apiKey,
      },
      body: JSON.stringify({
        model: SARVAM_CHAT_MODEL,
        temperature: 0.1,
        max_tokens: 700,
        messages: [
          {
            role: "system",
            content:
              "You are a professional medical clinical scribe. Convert the consultation dialogue into a formal, concise English medical SOAP note written STRICTLY in THIRD-PERSON REPORTED SPEECH (never quote first-person 'I' or second-person 'you' dialogue or conversational greetings/questions). Return valid JSON ONLY with exact keys: subjective, objective, assessment, plan, patientSummary, followUpDate. RULES: (1) subjective: third-person medical summary of symptoms and history reported by the patient (e.g., 'The patient reports...'). (2) objective: third-person clinical vitals/observations stated by the clinician; '' if none stated. (3) assessment: concise third-person clinical assessment strictly from what was discussed; do NOT invent unstated diagnoses. (4) plan: third-person clinical management/medications/instructions ordered by the clinician (e.g., 'The patient was advised to...'); do NOT invent extra bullet points or unstated advice. (5) patientSummary: clear English summary of instructions for the patient. (6) followUpDate: extract any mentioned next appointment or follow-up date/timeframe (e.g., '2026-12-22', 'Next Monday', 'In 1 week'); '' if none mentioned.",
          },
          {
            role: "user",
            content: `Visit Type: ${visitType}\n\nDialogue (English):\n${roleLabeledEnglish}`,
          },
        ],
      }),
    });

    if (!response.ok) {
      return buildDeterministicEnglishSoap(dialogues, visitType);
    }

    const data = await response.json();
    const raw = data?.choices?.[0]?.message?.content || "";
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return buildDeterministicEnglishSoap(dialogues, visitType);
    }

    const parsed = JSON.parse(jsonMatch[0]);
    const fallback = buildDeterministicEnglishSoap(dialogues, visitType);

    return {
      subjective: String(parsed.subjective ?? fallback.subjective).trim(),
      objective: String(parsed.objective ?? fallback.objective).trim(),
      assessment: String(parsed.assessment ?? fallback.assessment).trim(),
      plan: String(parsed.plan ?? fallback.plan).trim(),
      patientSummary: String(parsed.patientSummary ?? fallback.patientSummary).trim(),
      followUpDate: String(parsed.followUpDate ?? fallback.followUpDate ?? "").trim(),
    };
  } catch (err) {
    console.warn("Sarvam SOAP generation fallback used:", err.message);
    return buildDeterministicEnglishSoap(dialogues, visitType);
  }
}

module.exports = {
  SUPPORTED_LANGUAGES,
  normalizeLanguageCode,
  detectLanguageWithSarvam,
  translateTextWithSarvam,
  transcribeAudioWithSarvam,
  processConsultationTurn,
  buildDeterministicEnglishSoap,
  generateEnglishSoapNote,
};
