const { transcribeAudio } = require('../services/speechToText');
const { getAIResponse, getAIResponseStream } = require('../services/aiService');
const { textToSpeech } = require('../services/textToSpeech');
const { getMemoryContext } = require('../services/historyService');
const { listMemories, createMemory } = require('../services/memoryService');
const { rankMemories } = require('../services/memoryRetrieval');
const { classifyCandidate } = require('../services/memoryConflicts');
const { extractCandidate, detectForgetIntent, isExplicitRemember } = require('../services/memoryExtraction');

async function transcribe(req, res, next) {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: 'No audio file uploaded. Send multipart field "audio".' });
    const text = await transcribeAudio(req.file.buffer, req.file.originalname, req.file.mimetype);
    res.json({ success: true, text });
  } catch (err) { next(err); }
}

// Shared chat preparation for the streaming and non-streaming paths,
// so voice and text — and both transports — behave identically:
// approved-memory retrieval BEFORE the reply, forget-intent matching,
// earlier-chat context. All memory steps are best-effort: chat works
// without Supabase exactly as before.
async function prepareChat(message, history, conversationId, user) {
  let allMemories = [];
  try {
    allMemories = await listMemories({ limit: 200, ownerId: user?.supabaseOwnerId });
  } catch {
    allMemories = [];
  }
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
  const longTermMemories = rankMemories(allMemories, message, 5);
  const memory = await getMemoryContext(conversationId || null, 12, user?.id);
  return { allMemories, forgetCandidates, longTermMemories, memory, history: Array.isArray(history) ? history : [] };
}

// After the reply: propose at most one new memory. Duplicates are
// dropped; a contradiction with an APPROVED memory is saved as
// pending and returned as memoryConflict so the user decides — the
// approved memory is never silently overwritten. Source tracking
// records which conversation proposed it and what the user said.
async function proposeMemory(message, reply, allMemories, conversationId, user) {
  try {
    const candidate = await extractCandidate(message, reply, allMemories);
    if (!candidate) return { memorySuggestion: null, memoryConflict: null };
    const verdict = classifyCandidate(candidate, allMemories);
    if (verdict.type === 'duplicate') return { memorySuggestion: null, memoryConflict: null };
    const saved = await createMemory({
      ...candidate,
      ownerId: user?.supabaseOwnerId,
      source: isExplicitRemember(message) ? 'user' : 'suggested',
      status: 'pending',
      source_conversation_id: conversationId || null,
      source_excerpt: message.slice(0, 300),
    });
    if (verdict.type === 'contradiction') {
      return {
        memorySuggestion: null,
        memoryConflict: {
          candidate: saved,
          existing: {
            id: verdict.existing.id,
            category: verdict.existing.category,
            memory_key: verdict.existing.memory_key,
            memory_value: verdict.existing.memory_value,
          },
          reason: verdict.reason,
        },
      };
    }
    return { memorySuggestion: saved, memoryConflict: null };
  } catch {
    return { memorySuggestion: null, memoryConflict: null };
  }
}

function validMessage(body) {
  const { message } = body || {};
  return typeof message === 'string' && message.trim() ? message : null;
}

async function chat(req, res, next) {
  try {
    const message = validMessage(req.body);
    if (!message) return res.status(400).json({ success: false, message: 'A message is required.' });
    const { history, conversationId } = req.body || {};
    const ctx = await prepareChat(message, history, conversationId, req.user);
    const reply = await getAIResponse(message, ctx.history, ctx.memory, ctx.longTermMemories);
    const { memorySuggestion, memoryConflict } = await proposeMemory(message, reply, ctx.allMemories, conversationId, req.user);
    res.json({ success: true, reply, memorySuggestion, memoryConflict, forgetCandidates: ctx.forgetCandidates });
  } catch (err) { next(err); }
}

// Streaming chat (SSE): events token {delta}, then done {reply,
// memorySuggestion, memoryConflict, forgetCandidates}, or error
// {message}. The non-streaming /chat above is unchanged and remains
// the fallback. Memory proposal still happens after the full reply.
async function chatStream(req, res) {
  const message = validMessage(req.body);
  if (!message) return res.status(400).json({ success: false, message: 'A message is required.' });
  const { history, conversationId } = req.body || {};
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  try {
    const ctx = await prepareChat(message, history, conversationId, req.user);
    const reply = await getAIResponseStream(message, ctx.history, ctx.memory, ctx.longTermMemories, (delta) => {
      send('token', { delta });
    });
    const { memorySuggestion, memoryConflict } = await proposeMemory(message, reply, ctx.allMemories, conversationId, req.user);
    send('done', { success: true, reply, memorySuggestion, memoryConflict, forgetCandidates: ctx.forgetCandidates });
  } catch (err) {
    // Never stream a raw upstream/internal message to the client.
    const { describeError } = require('../providers/groqProvider');
    const safe = err.expose || (err.status >= 400 && err.status < 500)
      ? err.message
      : describeError(err).message;
    send('error', { success: false, message: safe || 'Something went wrong.' });
  } finally {
    res.end();
  }
}

async function speak(req, res, next) {
  try {
    const { text } = req.body || {};
    const audio = await textToSpeech(text);
    res.set({ 'Content-Type': 'audio/mpeg', 'Content-Length': audio.length });
    res.send(audio);
  } catch (err) { next(err); }
}

module.exports = { transcribe, chat, chatStream, speak };
