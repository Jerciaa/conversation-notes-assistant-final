# Convo Notes Assistant

Full-stack clinical voice consultation and patient portal application (**Node.js/Express + Mongoose/MongoDB + React/Vite**) featuring:
- **Sarvam AI Exclusive** speech-to-text (`saaras:v4`), autonomous per-turn language identification (`/speech-to-text`, `/text-lid`), dynamic mid-conversation language switching, live bidirectional subtitles, translation (`/translate`), and English SOAP generation (`/v2/chat/completions`).
- **Two-Way WebRTC Voice Calls** (`offer`, `answer`, `ice-candidate`, `hangup`, `decline`) between Doctor and Patient portals with clean call-state synchronization.
- **Dual-Consent & Zero-Storage Protection**: raw audio kept strictly in memory (`multer.memoryStorage()`) and wiped immediately; revoking consent purges all unapproved transcripts, subtitles, dialogues, detected languages, and SOAP drafts while supporting re-consent and keeping active calls connected.
- **English Clinical SOAP Notes & Role-Labeled Dialogue Summaries**: editable draft & approved SOAP notes, patient summaries, and downloadable SOAP archives.

## Setup & Run

1. Copy `.env.example` to `.env` and set `MONGODB_URI`, `JWT_SECRET`, and `SARVAM_API_KEY`.
2. Install dependencies and build frontend:
   ```bash
   npm run build
   ```
3. Start the backend (and Vite dev server in development):
   ```bash
   npm run dev
   npm --prefix client run dev
   ```
4. Run automated verification tests:
   ```bash
   npm test
   ```

## Sample Accounts (Seeded Automatically)
- **Doctor Portal:** `dr.anjali@convo.local` / `Doctor@123`
- **Patient Portal:**
  - `arjun@convo.local` / `Patient@123` (`PAT-103 · Arjun Menon`)
  - `meera@convo.local` / `Patient@123` (`PAT-102 · Meera Krishnan`)
  - `ravi@convo.local` / `Patient@123` (`PAT-101 · Ravi Kumar`)
