// Load backend/.env no matter which folder the server is started from.
// Plain dotenv.config() only looks in the current working directory, so
// starting from the project root would miss backend/.env and report
// "GROQ_API_KEY is not set" even when the key is there.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { createApp } = require('./app');

const app = createApp();
const PORT = process.env.PORT || 5001;
// Local-only application: the backend binds to loopback only, so
// nothing outside this machine can reach it at all. That bind — not
// CORS — is the real network protection; CORS is the second layer.
// Phase 3 added accounts on top: every API endpoint except health
// and the auth entry points requires a signed-in session.
const HOST = process.env.HOST || '127.0.0.1';

app.listen(PORT, HOST, () => {
  console.log(`Server is listening on http://${HOST}:${PORT} (loopback only)`);
  console.log(`Health check: http://${HOST}:${PORT}/api/health`);
  // Restore recent agent task history from Supabase (best-effort;
  // tasks still work with in-memory history only when it is down).
  const { loadFromSupabase } = require('./services/agentTasks');
  loadFromSupabase().then((n) => {
    if (n) console.log(`Restored ${n} agent task(s) from Supabase.`);
  });
  // Phase 4: reminder scheduler — fires due local reminders into
  // the in-app notification centre (exactly once per occurrence,
  // including ones that came due while the backend was off).
  require('./services/reminderScheduler').start();
});
