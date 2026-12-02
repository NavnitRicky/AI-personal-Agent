const { transcribeAudio } = require('../services/speechToText');
const { getAIResponse } = require('../services/aiService');
const { textToSpeech } = require('../services/textToSpeech');
const { getMemoryContext } = require('../services/historyService');

async function transcribe(req, res, next) {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: 'No audio file uploaded. Send multipart field "audio".' });
    const text = await transcribeAudio(req.file.buffer, req.file.originalname, req.file.mimetype);
    res.json({ success: true, text });
  } catch (err) { next(err); }
}

async function chat(req, res, next) {
  try {
    const { message, history, conversationId } = req.body || {};
    // Memory: recent messages from earlier saved conversations, so the
    // assistant can answer based on past chats, not just this one.
    const memory = await getMemoryContext(conversationId || null);
    const reply = await getAIResponse(message, Array.isArray(history) ? history : [], memory);
    res.json({ success: true, reply });
  } catch (err) { next(err); }
}

async function speak(req, res, next) {
  try {
    const { text } = req.body || {};
    const audio = await textToSpeech(text);
    res.set({ 'Content-Type': 'audio/mpeg', 'Content-Length': audio.length });
    res.send(audio);
  } catch (err) { next(err); }
}

module.exports = { transcribe, chat, speak };
