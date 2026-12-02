// Memory extraction — spot ONE potentially useful long-term memory
// in a conversation exchange, using the same Groq chat model as the
// assistant. Nothing is ever saved here: this only proposes. The
// caller saves the proposal as `pending` and the user approves it
// in the chat or in Settings.
//
// Rules enforced here and in memoryService:
// - Only what the user EXPLICITLY stated. No guessing, no inference.
// - No sensitive data (passwords, keys, OTPs, secrets) — ever.
// - No temporary information ("remind me in 10 minutes" is not a memory).
// - At most one candidate per exchange, or none.
const { GROQ_API_KEY, GROQ_API_URL, requireApiKey } = require('../config/groq');
const { isSensitive } = require('./memoryService');

const CATEGORIES = ['personal', 'preference', 'routine', 'instruction', 'context'];

// "Remember that / remember my ..." — an explicit request to remember.
function isExplicitRemember(text) {
  return /\bremember\b/i.test(text || '') && /\b(that|this|my|me|to)\b/i.test(text || '');
}

// "Forget my ... / remove / delete ..." — returns the thing to forget,
// or null when the message is not a forget request.
function detectForgetIntent(text) {
  const match = (text || '').match(/\b(?:forget|remove|delete|stop remembering)\b\s+(?:my\s+|the\s+|that\s+)?(.+)/i);
  if (!match) return null;
  const target = match[1].replace(/[?.!]+$/, '').trim();
  return target.length > 1 ? target : null;
}

function parseCandidateJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text.trim());
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
}

// Returns a candidate { category, memory_key, memory_value, importance }
// or null. Returns null (never throws) when Groq is not configured or
// the extraction call fails — chat must never break because of this.
async function extractCandidate(userMessage, assistantReply, existingMemories = []) {
  try {
    requireApiKey();
  } catch {
    return null;
  }
  const existingList = (existingMemories || [])
    .filter((m) => m.status !== 'rejected')
    .map((m) => `- [${m.category}] ${m.memory_key}: ${m.memory_value}`)
    .join('\n');
  const systemPrompt = [
    'You extract long-term memories for a personal AI assistant.',
    'Reply with JSON only — either {"found": false} or',
    '{"found": true, "category": "<one of: personal, preference, routine, instruction, context>", "memory_key": "<short label, max 8 words>", "memory_value": "<one sentence, what to remember>", "importance": "<low|medium|high>"}.',
    'Rules:',
    '- Only extract something the USER explicitly stated. Never infer or guess.',
    '- Ignore temporary things (one-off reminders, "remind me later", today-only plans).',
    '- Never extract passwords, API keys, OTPs, secrets, or financial details.',
    '- At most ONE memory. If nothing is worth remembering long-term, reply {"found": false}.',
    '- If the user says "remember that ...", that is a memory request — extract it.',
  ].join('\n');
  const userPrompt = [
    existingList ? `Already remembered (do NOT propose these again):\n${existingList}` : 'Nothing remembered yet.',
    `User: ${userMessage}`,
    `Assistant: ${assistantReply}`,
  ].join('\n\n');

  try {
    const res = await fetch(`${GROQ_API_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${GROQ_API_KEY}` },
      body: JSON.stringify({
        model: 'openai/gpt-oss-120b',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        max_tokens: 300,
        temperature: 0,
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const content = data.choices?.[0]?.message?.content?.trim() || '';
    const parsed = parseCandidateJson(content);
    if (!parsed || !parsed.found) return null;
    if (!CATEGORIES.includes(parsed.category)) return null;
    const memory_key = String(parsed.memory_key || '').trim();
    const memory_value = String(parsed.memory_value || '').trim();
    if (!memory_key || !memory_value) return null;
    if (isSensitive(`${memory_key} ${memory_value}`)) return null;
    return {
      category: parsed.category,
      memory_key: memory_key.slice(0, 120),
      memory_value: memory_value.slice(0, 1000),
      importance: ['low', 'medium', 'high'].includes(parsed.importance) ? parsed.importance : 'medium',
    };
  } catch {
    return null;
  }
}

module.exports = { isExplicitRemember, detectForgetIntent, extractCandidate, parseCandidateJson };
