# MyPersonalAI

A personal voice AI assistant — Electron desktop app + React frontend + Express backend.

Talk to it, it transcribes your voice, answers with Groq (free), and speaks the reply back with your browser's built-in voice (free).

## How it works — free to test

- **Chat:** Groq, model `openai/gpt-oss-120b` — free tier, no card
- **Voice to text:** Groq Whisper, model `whisper-large-v3-turbo` — free tier
- **Voice reply:** browser `speechSynthesis` — free, no API key, no API call

No OpenAI key is needed to test it.

## Frontend — premium redesign

Dark charcoal theme with purple/blue accents (light theme also available), built with React 19, Tailwind CSS v4, Lucide icons, and Framer Motion.

- **Sidebar:** logo, New Chat, search over saved chats, history grouped by Today / Yesterday / Previous 7 days / Older, collapsible on desktop, drawer on mobile, Settings + profile at the bottom.
- **Chat:** welcome screen with suggested prompts, message bubbles with timestamps (shown in the session), copy and regenerate buttons, typing animation, multiline composer (Enter to send, Shift+Enter for a new line).
- **Voice:** hold-to-talk mic, hands-free auto-listen mode, and a dedicated Voice view with a live sound-wave orb driven by the real mic level. Reply mode switch: Voice reply (spoken) or Text reply (text only) — for both typed and spoken messages.
- **Settings:** appearance (dark/light), voice (reply mode, hands-free, speech rate/pitch, voice choice), AI info, auto-save, privacy (delete all chats). Every setting does something real; nothing is a placeholder.
- **Responsive:** MacBook, desktop, tablet, and mobile — no horizontal scrolling, chat input always reachable.

## Structure

```
MyPersonalAI/
├── desktop/    # Electron shell (main.js, preload.js)
├── frontend/   # React + Vite + Tailwind UI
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

## Chat history

- Every chat is auto-saved after each reply, in `backend/data/history.json` on your own computer. It is gitignored, so it is never pushed to GitHub.
- The sidebar on the left lists your saved chats. Click one to reopen it and continue — the assistant answers using that chat's history.
- The assistant also remembers earlier saved chats: when you ask something, the backend adds recent messages from your other saved chats as memory, so it can answer based on your history.
- To delete one saved chat, click the trash icon next to it in the sidebar and confirm. That deletes only that chat — the others stay. Settings also has a Delete all saved chats button.
- Per-message timestamps are shown while you are in the session. The backend only stores role + content per message, so timestamps do not survive a reload.

History API:
- `GET /api/history` — list saved chats
- `GET /api/history/:id` — open one saved chat
- `POST /api/history` — save a chat `{ id, title, messages }`
- `DELETE /api/history/:id` — delete one saved chat

## Notes

- No real API keys are committed. Only `backend/.env.example` is in the repo.
- The frontend backend URL is in `frontend/src/services/apiService.js` — change `VITE_API_URL` for production.
