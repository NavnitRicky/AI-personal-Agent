const { GROQ_API_KEY, GROQ_API_URL, requireApiKey } = require('../config/groq');

// Chat with Groq (free tier). `history` is the current conversation,
// `memory` is recent messages from earlier saved conversations,
// `longTermMemories` is the user's APPROVED saved memories ranked as
// relevant to this message (see memoryRetrieval.js).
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

  const res = await fetch(`${GROQ_API_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${GROQ_API_KEY}` },
    body: JSON.stringify({ model: 'openai/gpt-oss-120b', messages, max_tokens: 500 }),
  });
  if (!res.ok) throw new Error(`AI request failed: ${res.status} ${await res.text()}`);
  const data = await res.json();
  return data.choices?.[0]?.message?.content?.trim() || '';
}

module.exports = { getAIResponse };
