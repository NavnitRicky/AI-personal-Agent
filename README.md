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

## Personal Memory System (Stage 3)

The assistant remembers useful things about you — preferences, routines, instructions — and uses only the relevant ones when answering. Memories live in **Supabase**, never in the frontend, and the service-role key stays on the server.

**Setup (one time):**
1. Create a project at https://supabase.com/dashboard.
2. Run `backend/supabase/migrations/001_create_memories.sql` in the Supabase Dashboard → SQL Editor (creates the `memories` table, indexes, and Row Level Security).
3. In `backend/.env`, add `SUPABASE_URL` (Settings → API → Project URL) and `SUPABASE_SERVICE_ROLE_KEY` (Settings → API → Service role key). Never put the service-role key in frontend code or in git.
4. Restart the backend. Until Supabase is connected, chat works exactly as before and Settings → Memory shows the setup steps.

**How it works:**
- **Creation:** after each reply, the assistant (Groq) looks for one thing you explicitly stated that is worth remembering long-term. It never guesses, never saves temporary info, and never stores passwords, keys, or OTPs. A new memory is saved as **pending** — nothing is used until you approve it.
- **Approval:** a card appears under the reply — "Should I remember this?" — with **Remember this / Edit memory / Don't remember**. Pending memories can also be approved or rejected in Settings → Memory.
- **Retrieval:** before each reply, the backend ranks your **approved** memories against your message (keyword + word-root overlap, importance, recency) and adds at most 5 to the AI context, within a token cap. Unrelated memories never affect replies.
- **Duplicates:** a new candidate is checked against existing memories first, so you are never asked twice about the same preference.
- **Forget:** say "forget my …" and the assistant shows the matching saved memories for you to confirm before deleting any of them.
- **Manage:** Settings → Memory has a dashboard (saved / approved / pending), search, category filter, and add / edit / delete / approve / reject. Manually added memories are approved immediately because you added them yourself.

Memory API:
- `GET /api/memory/configured` — whether Supabase is connected
- `GET /api/memory` — list (filters: `category`, `status`, `search`, `limit`)
- `GET /api/memory/:id` — one memory
- `POST /api/memory` — create `{ category, memory_key, memory_value, source, status, importance }`
- `PATCH /api/memory/:id` — edit / approve / reject
- `DELETE /api/memory/:id` — delete one memory

Categories: `personal`, `preference`, `routine`, `instruction`, `context`. Statuses: `pending`, `approved`, `rejected`. Only approved memories are ever sent to the AI.

## Notes

- No real API keys are committed. Only `backend/.env.example` is in the repo.
- The frontend backend URL is in `frontend/src/services/apiService.js` — change `VITE_API_URL` for production.
