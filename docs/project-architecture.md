# MyPersonalAI — Architecture

## Overview

A personal voice assistant in three parts:

1. **Desktop (Electron)** — `desktop/main.js` opens a window and loads the
   React frontend. `desktop/preload.js` exposes a safe `window.api` bridge.
2. **Frontend (React + Vite)** — `frontend/src/` renders the chat UI,
   records voice with `useVoice`, calls the backend via `apiService`,
   and speaks replies with the browser's built-in voice
   (`audioService.speakWithBrowserVoice`, `window.speechSynthesis`).
3. **Backend (Express)** — `backend/src/server.js` exposes `/api/voice/*`:
   Groq Whisper speech-to-text and Groq chat. Free to test, no OpenAI
   key needed.

```
User speaks
  → frontend useVoice (MediaRecorder)
  → POST /api/voice/transcribe  (speechToText.js — Groq Whisper whisper-large-v3-turbo)
  → POST /api/voice/chat        (aiService.js — Groq openai/gpt-oss-120b)
  → frontend audioService speaks the reply (browser speechSynthesis, free)
```

The backend `POST /api/voice/speak` endpoint (OpenAI TTS) is kept for
later use, but the UI does not call it by default.

## Data flow

- Audio is sent as multipart `audio` to `/api/voice/transcribe`.
- Chat history is kept in the frontend and sent with each `/api/voice/chat`
  call (capped at `MAX_HISTORY_MESSAGES` in `shared/constants.js`).
- No conversation is stored on the server.

## Configuration

- Backend: `backend/.env` — copy from `backend/.env.example`.
  Required: `GROQ_API_KEY` (free key from console.groq.com).
  Optional: `PORT` (default 5001).
  `OPENAI_API_KEY` is only needed if you call `/api/voice/speak`.
- Frontend: `VITE_API_URL` (default `http://localhost:5001`).

## Security notes

- Never commit `backend/.env` — it is in `.gitignore`.
- The backend has no auth yet; do not expose it publicly without adding
  authentication and rate limiting.
- CORS is open for local development only; restrict it before deploying.
