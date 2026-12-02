# MyPersonalAI

A personal voice AI assistant — Electron desktop app + React frontend + Express backend.

Talk to it, it transcribes your voice, answers with OpenAI, and speaks the reply back.

## Structure

```
MyPersonalAI/
├── desktop/    # Electron shell (main.js, preload.js)
├── frontend/   # React + Vite UI
├── backend/    # Express API — speech-to-text, AI chat, text-to-speech
├── shared/     # Shared constants
└── docs/       # Architecture notes
```

## Quick start

```bash
# 1. Install everything
npm run install:all

# 2. Configure the backend (never commit a real key)
cp backend/.env.example backend/.env
# Edit backend/.env and add your OPENAI_API_KEY

# 3. Run the backend (port 5001) and frontend (port 5173)
npm run dev:backend
npm run dev:frontend
```

Open http://localhost:5173, press the mic button, and speak.

For the desktop app, build the frontend first, then run the Electron app from `desktop/`.

## API

- `GET /api/health` — backend health check
- `POST /api/voice/transcribe` — multipart `audio` file → `{ text }`
- `POST /api/voice/chat` — `{ message, history }` → `{ reply }`
- `POST /api/voice/speak` — `{ text }` → audio/mpeg

## Notes

- No real API keys are committed. Only `backend/.env.example` is in the repo.
- The frontend `schedule-call` style localhost backend URL is in `frontend/src/services/apiService.js` — change `VITE_API_URL` for production.
