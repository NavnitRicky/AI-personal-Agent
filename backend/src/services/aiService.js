// Chat brain — builds the prompt and calls the active model provider
// (providers/index.js; Groq today). `history` is the current
// conversation, `memory` is recent messages from earlier saved
// conversations, `longTermMemories` is the user's APPROVED saved
// memories ranked as relevant to this message (memoryRetrieval.js).
const { getProvider } = require('../providers');

function buildMessages(message, history = [], memory = [], longTermMemories = []) {
  const messages = [
    { role: 'system', content: 'You are MyPersonalAI, a helpful personal voice assistant. Keep replies short and conversational.' },
  ];
  if (memory.length) {
    const memoryText = memory.map((m) => `${m.role}: ${m.content}`).join('\n');
    messages.push({
      role: 'system',
      content: `What you remember from earlier chats with this user (use it when relevant, do not repeat it back unless asked):\n${memoryText}`,
    });
  }
  if (longTermMemories.length) {
    const { formatMemoriesForPrompt } = require('./memoryRetrieval');
    messages.push({ role: 'system', content: formatMemoriesForPrompt(longTermMemories) });
  }
  // Only role+content reach the provider (timestamps stay local).
  let prior = (Array.isArray(history) ? history : [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .map((m) => ({ role: m.role, content: m.content }))
    .slice(-20);
  // The frontend sends history INCLUDING the new user message; it is
  // appended below, so drop the duplicate tail copy — otherwise the
  // model sees the same user turn twice.
  const last = prior[prior.length - 1];
  if (last && last.role === 'user' && last.content === message) prior = prior.slice(0, -1);
  messages.push(...prior, { role: 'user', content: message });
  return messages;
}

// Timeout 30s + 1 transient-only retry (provider/groqClient).
async function getAIResponse(message, history = [], memory = [], longTermMemories = []) {
  if (!message || !message.trim()) throw new Error('Message is required.');
  const { content } = await getProvider().chat({
    messages: buildMessages(message, history, memory, longTermMemories),
    maxTokens: 500, timeoutMs: 30000, retries: 1,
  });
  return content;
}

// Streaming variant: onToken(delta) as text arrives; resolves with
// the full reply. Same prompt, same provider discipline.
async function getAIResponseStream(message, history = [], memory = [], longTermMemories = [], onToken) {
  if (!message || !message.trim()) throw new Error('Message is required.');
  const { content } = await getProvider().chatStream({
    messages: buildMessages(message, history, memory, longTermMemories),
    maxTokens: 500, timeoutMs: 60000, retries: 1, onToken,
  });
  return content;
}

module.exports = { getAIResponse, getAIResponseStream, buildMessages };
