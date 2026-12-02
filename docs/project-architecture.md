# MyPersonalAI — Architecture

## Overview

A personal voice assistant in three parts:

1. **Desktop (Electron)** — `desktop/main.js` opens a window and loads the
   React frontend. `desktop/preload.js` exposes a safe `window.api` bridge.
2. **Frontend (React + Vite)** — `frontend/src/` renders the chat UI,
   records voice with `useVoice`, and calls the backend via `apiService`.
3. **Backend (Express)** — `backend/src/server.js` exposes `/api/voice/*`:
   Whisper speech-to-text, OpenAI chat, and OpenAI text-to-speech.

```
User speaks
  → frontend useVoice (MediaRecorder)
  → POST /api/voice/transcribe  (speechToText.js — Whisper)
  → POST /api/voice/chat        (aiService.js — gpt-4o-mini)
  → POST /api/voice/speak       (textToSpeech.js — tts-1)
  → frontend audioService plays the reply
```

## Data flow

- Audio is sent as multipart `audio` to `/api/voice/transcribe`.
- Chat history is kept in the frontend and sent with each `/api/voice/chat`
  call (capped at `MAX_HISTORY_MESSAGES` in `shared/constants.js`).
- No conversation is stored on the server.

## Configuration

- Backend: `backend/.env` — copy from `backend/.env.example`.
  Required: `OPENAI_API_KEY`. Optional: `PORT` (default 5001).
- Frontend: `VITE_API_URL` (default `http://localhost:5001`).

## Security notes

- Never commit `backend/.env` — it is in `.gitignore`.
- The backend has no auth yet; do not expose it publicly without adding
  authentication and rate limiting.
- CORS is open for local development only; restrict it before deploying.
