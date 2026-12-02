# MyPersonalAI

A personal voice AI assistant — Electron desktop app + React frontend + Express backend.

Talk to it, it transcribes your voice, answers with Groq (free), and speaks the reply back with your browser's built-in voice (free).

## How it works — free to test

- **Chat:** Groq, model `openai/gpt-oss-120b` — free tier, no card
- **Voice to text:** Groq Whisper, model `whisper-large-v3-turbo` — free tier
- **Voice reply:** browser `speechSynthesis` — free, no API key, no API call

No OpenAI key is needed to test it.

## Structure

```
MyPersonalAI/
├── desktop/    # Electron shell (main.js, preload.js)
├── frontend/   # React + Vite UI
├── backend/    # Express API — Groq speech-to-text and chat
├── shared/     # Shared constants
└── docs/       # Architecture notes
```

## Quick start

```bash
# 1. Install everything (needs Node.js / npm first)
npm run install:all

# 2. Get a free Groq key at console.groq.com (API Keys > Create API Key)
cp backend/.env.example backend/.env
# Edit backend/.env and add your GROQ_API_KEY

# 3. Run the backend (port 5001) and frontend (port 5173)
npm run dev:backend
npm run dev:frontend
```

Open http://localhost:5173 in Chrome, press the mic button, and speak.

For the desktop app, build the frontend first, then run the Electron app from `desktop/`.

## API

- `GET /api/health` — backend health check
- `POST /api/voice/transcribe` — multipart `audio` file → `{ text }` (Groq Whisper)
- `POST /api/voice/chat` — `{ message, history }` → `{ reply }` (Groq)
- `POST /api/voice/speak` — `{ text }` → audio/mpeg (OpenAI TTS, kept for later use — the UI does not call it by default)

## Notes

- No real API keys are committed. Only `backend/.env.example` is in the repo.
- The frontend backend URL is in `frontend/src/services/apiService.js` — change `VITE_API_URL` for production.
