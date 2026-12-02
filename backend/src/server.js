require('dotenv').config();
const express = require('express');
const cors = require('cors');
const voiceRoutes = require('./routes/voiceRoutes');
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
app.use(errorHandler);

app.listen(PORT, () => {
  console.log(`Server is listening on port ${PORT}`);
  console.log(`Health check: http://localhost:${PORT}/api/health`);
});
