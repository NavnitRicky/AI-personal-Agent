const { OPENAI_API_KEY, OPENAI_API_URL, requireApiKey } = require('../config/openai');

// Chat with OpenAI. `history` is [{ role: 'user'|'assistant', content: string }].
async function getAIResponse(message, history = []) {
  requireApiKey();
  if (!message || !message.trim()) throw new Error('Message is required.');

  const messages = [
    { role: 'system', content: 'You are MyPersonalAI, a helpful personal voice assistant. Keep replies short and conversational.' },
    ...history.slice(-20),
    { role: 'user', content: message },
  ];

  const res = await fetch(`${OPENAI_API_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${OPENAI_API_KEY}` },
    body: JSON.stringify({ model: 'gpt-4o-mini', messages, max_tokens: 500 }),
  });
  if (!res.ok) throw new Error(`AI request failed: ${res.status} ${await res.text()}`);
  const data = await res.json();
  return data.choices?.[0]?.message?.content?.trim() || '';
}

module.exports = { getAIResponse };
