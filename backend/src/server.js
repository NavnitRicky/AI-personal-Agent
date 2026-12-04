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
const errorHandler = require('./middleware/errorHandler');

const app = express();
const PORT = process.env.PORT || 5001;

app.use(cors());
app.use(express.json());

app.get('/', (req, res) => res.send('MyPersonalAI backend is running!'));
app.get('/api/health', (req, res) =>
  res.json({ status: 'OK', message: 'Backend server is running', timestamp: new Date().toISOString() })
);

app.use('/api/voice', voiceRoutes);
app.use('/api/history', historyRoutes);
app.use('/api/memory', memoryRoutes);
app.use('/api/agent', agentRoutes);
app.use(errorHandler);

app.listen(PORT, () => {
  console.log(`Server is listening on port ${PORT}`);
  console.log(`Health check: http://localhost:${PORT}/api/health`);
  // Restore recent agent task history from Supabase (best-effort;
  // tasks still work with in-memory history only when it is down).
  const { loadFromSupabase } = require('./services/agentTasks');
  loadFromSupabase().then((n) => {
    if (n) console.log(`Restored ${n} agent task(s) from Supabase.`);
  });
});
