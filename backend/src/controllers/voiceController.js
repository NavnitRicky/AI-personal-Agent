const { transcribeAudio } = require('../services/speechToText');
const { getAIResponse } = require('../services/aiService');
const { textToSpeech } = require('../services/textToSpeech');
const { getMemoryContext } = require('../services/historyService');
const { listMemories, createMemory, findSimilar } = require('../services/memoryService');
const { rankMemories } = require('../services/memoryRetrieval');
const { extractCandidate, detectForgetIntent, isExplicitRemember } = require('../services/memoryExtraction');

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
    if (!message || typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ success: false, message: 'A message is required.' });
    }
    // Long-term memory (Supabase, approved only). Every step here is
    // best-effort: if Supabase is not configured yet, chat still works
    // exactly as before.
    let allMemories = [];
    try {
      allMemories = await listMemories({ limit: 200 });
    } catch {
      allMemories = [];
    }

    // "Forget my ..." — find matching approved memories so the UI can
    // ask the user to confirm before deleting anything.
    let forgetCandidates = [];
    const forgetTarget = detectForgetIntent(message);
    if (forgetTarget) {
      forgetCandidates = rankMemories(allMemories, forgetTarget, 3).map((m) => ({
        id: m.id,
        category: m.category,
        memory_key: m.memory_key,
        memory_value: m.memory_value,
      }));
    }

    // Retrieval BEFORE the AI reply: only relevant approved memories.
    const longTermMemories = rankMemories(allMemories, message, 5);

    // Memory: recent messages from earlier saved conversations, so the
    // assistant can answer based on past chats, not just this one.
    const memory = await getMemoryContext(conversationId || null);
    const reply = await getAIResponse(message, Array.isArray(history) ? history : [], memory, longTermMemories);

    // Extraction AFTER the reply: propose at most one new memory.
    // Saved as `pending` — the user approves it in the chat or in
    // Settings. Never breaks the chat if it fails or finds nothing.
    let memorySuggestion = null;
    try {
      const candidate = await extractCandidate(message, reply, allMemories);
      if (candidate && !findSimilar(candidate, allMemories)) {
        memorySuggestion = await createMemory({
          ...candidate,
          source: isExplicitRemember(message) ? 'user' : 'suggested',
          status: 'pending',
        });
      }
    } catch {
      memorySuggestion = null;
    }

    res.json({ success: true, reply, memorySuggestion, forgetCandidates });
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
