const { requireApiKey } = require('../config/groq');
const { groqChat } = require('./groqClient');

// Chat with Groq (free tier). `history` is the current conversation,
// `memory` is recent messages from earlier saved conversations,
// `longTermMemories` is the user's APPROVED saved memories ranked as
// relevant to this message (see memoryRetrieval.js).
// Timeout 30s + 1 transient-only retry (see groqClient.js) so a hung
// provider fails fast instead of hanging the HTTP request.
async function getAIResponse(message, history = [], memory = [], longTermMemories = []) {
  requireApiKey();
  if (!message || !message.trim()) throw new Error('Message is required.');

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
  messages.push(...history.slice(-20), { role: 'user', content: message });

  const data = await groqChat({ messages, maxTokens: 500, timeoutMs: 30000, retries: 1 });
  return data.choices?.[0]?.message?.content?.trim() || '';
}

module.exports = { getAIResponse };
