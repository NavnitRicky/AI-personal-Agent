# Voice end-to-end checklist (manual — run on the Mac)

The voice round-trip (microphone → Whisper transcription → spoken
reply) cannot run in a headless VM: it needs a real microphone, a
real browser with voices, and a Groq key. What CAN run headlessly is
already automated: `stripMarkdownForSpeech` unit tests
(`frontend/tests/stripMarkdownForSpeech.test.js`) prove the spoken
text never contains Markdown symbols, and the text-mode E2E
(`frontend/tests/e2e-text-mode.mjs`) proves the shared send path.

Run this checklist on the Mac, with the backend and frontend running
(`npm run dev:backend` in one terminal, `npm run dev:frontend` in
another) and a Groq key in `backend/.env`.

## Setup
- [ ] Backend is up: `curl http://localhost:5001/api/health` returns `{"status":"OK",...}`.
- [ ] Frontend is up at `http://localhost:5173` and the browser has microphone permission for it.
- [ ] Reply mode is set to **Voice** (toggle in Settings, or the reply-mode switch).

## 1. Hold-to-talk
- [ ] Hold the mic button, speak "Hello, who are you?", release.
- [ ] The transcribed text appears as your message, and the assistant replies out loud.
- [ ] The reply is spoken as plain sentences — no "hash hash", no "bracket", no URLs read aloud.

## 2. Hands-free (auto-listen)
- [ ] Turn on hands-free in Settings, speak without touching the mic button.
- [ ] The assistant starts listening on your voice and stops after ~1.4s of silence, then answers.

## 3. Agent task in voice mode
- [ ] Say (or type, with voice mode on): "Search the latest React interview questions and give me a summary."
- [ ] The task completes and the summary is SPOKEN — headings and links read as words, sources read as titles (no URLs, no `#`, no `|`).

## 4. Approval flow in voice mode
- [ ] Say: "Prepare a message for Raushan and send it to him on WhatsApp."
- [ ] The task pauses and the approval card shows the draft, the recipient (Raushan), and the action.
- [ ] Approve: the task completes and says honestly that sending is not connected yet — nothing was sent.
- [ ] Repeat and Reject: the task ends as cancelled and nothing is spoken about sending.

## 5. Memory suggestion in voice mode
- [ ] Say: "Remember that I prefer tea over coffee."
- [ ] The assistant replies, then a memory card appears — approve it with "Remember".
- [ ] In a new chat, say: "What do you remember about me?" — the reply mentions tea.

## 6. Failure behaviour
- [ ] With the backend stopped, hold the mic and speak: the app says it cannot reach the backend (no silent hang, no crash).
- [ ] With `GROQ_API_KEY` removed from `backend/.env` and the backend restarted, speak: the app reports the missing key honestly.

## Notes
- If the browser has no voices installed, `speechSynthesis` falls back silently — the reply still appears as text. That is expected behaviour, not a bug.
- Voice replies are sentence-by-sentence; a very long agent summary takes a while to speak. That is by design.
