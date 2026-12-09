// Load backend/.env no matter which folder the server is started from.
// Plain dotenv.config() only looks in the current working directory, so
// starting from the project root would miss backend/.env and report
// "GROQ_API_KEY is not set" even when the key is there.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const express = require('express');
const cors = require('cors');
const voiceRoutes = require('./routes/voiceRoutes');
const historyRoutes = require('./routes/historyRoutes');
const memoryRoutes = require('./routes/memoryRoutes');
const agentRoutes = require('./routes/agentRoutes');
const whatsappRoutes = require('./routes/whatsappRoutes');
const emailRoutes = require('./routes/emailRoutes');
const errorHandler = require('./middleware/errorHandler');

const app = express();
const PORT = process.env.PORT || 5001;
// Local-only application: the backend binds to loopback only, so
// nothing outside this machine can reach it at all. That bind — not
// CORS — is the real network protection; CORS is the second layer.
const HOST = process.env.HOST || '127.0.0.1';

// CORS allow-list. The web UI runs on the Vite dev server (5173) or
// `vite preview` (4173); the Electron desktop shell loads the built
// frontend from file://, and pages loaded that way send
// `Origin: null`, so that origin is allowed too. Requests with no
// Origin header (curl, health checks) are allowed. Anything else is
// refused. Override with ALLOWED_ORIGINS (comma-separated) in
// backend/.env when the frontend runs somewhere else.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || origin === 'null' || ALLOWED_ORIGINS.includes(origin)) return callback(null, true);
      return callback(new Error(`Origin not allowed by CORS: ${origin}`));
    },
  })
);
app.use(express.json());

app.get('/', (req, res) => res.send('MyPersonalAI backend is running!'));
app.get('/api/health', (req, res) =>
  res.json({ status: 'OK', message: 'Backend server is running', timestamp: new Date().toISOString() })
);

app.use('/api/voice', voiceRoutes);
app.use('/api/history', historyRoutes);
app.use('/api/memory', memoryRoutes);
app.use('/api/agent', agentRoutes);
app.use('/api/whatsapp', whatsappRoutes);
app.use('/api/email', emailRoutes);
app.use(errorHandler);

app.listen(PORT, HOST, () => {
  console.log(`Server is listening on http://${HOST}:${PORT} (loopback only)`);
  console.log(`Health check: http://${HOST}:${PORT}/api/health`);
  // Restore recent agent task history from Supabase (best-effort;
  // tasks still work with in-memory history only when it is down).
  const { loadFromSupabase } = require('./services/agentTasks');
  loadFromSupabase().then((n) => {
    if (n) console.log(`Restored ${n} agent task(s) from Supabase.`);
  });
});
