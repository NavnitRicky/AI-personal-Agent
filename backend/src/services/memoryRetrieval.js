// Memory retrieval — pick the memories that actually matter for the
// current message, and nothing else.
//
// No embeddings here: Groq has no embeddings API, and this app has no
// vector store. Ranking is keyword overlap (memory key counts double),
// importance, and recency. It is real retrieval over the user's
// approved memories — not "load everything" and not fake.
//
// Only approved memories are ever retrieved. Pending and rejected
// ones never reach the AI.
const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'is', 'are', 'was', 'were', 'be', 'been',
  'to', 'of', 'in', 'on', 'at', 'for', 'with', 'about', 'do', 'does', 'did',
  'i', 'me', 'my', 'you', 'your', 'we', 'us', 'our', 'it', 'its', 'this', 'that',
  'what', 'when', 'where', 'who', 'how', 'why', 'can', 'could', 'would', 'should',
  'please', 'tell', 'give', 'know', 'like', 'just', 'also', 'very', 'really',
]);

function tokenize(text) {
  return (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w));
}

const IMPORTANCE_WEIGHT = { high: 1.3, medium: 1, low: 0.7 };

// Words match exactly, or when they share a word root
// ("explain" matches "explanation", "meeting" matches "meetings").
// Without this, natural phrasing ("how should you explain things")
// would miss a memory stored as "explanation style".
function tokensMatch(a, b) {
  if (a === b) return true;
  return a.length >= 5 && b.length >= 5 && a.slice(0, 5) === b.slice(0, 5);
}

function tokenSetMatches(token, set) {
  for (const t of set) if (tokensMatch(token, t)) return true;
  return false;
}

// Score one approved memory against the user's message (0 = unrelated).
// Signals, strongest first: exact phrase in key/value, key-token
// overlap (the key is what the memory is about), value-token overlap,
// coverage (fraction of the query explained), importance, recency
// decay. Still keyword retrieval — no embeddings, no paid service —
// but ranked so the most relevant memory wins, not just any match.
function scoreMemory(memory, queryTokens, queryText = '') {
  if (!queryTokens.length) return 0;
  const keyTokens = new Set(tokenize(memory.memory_key));
  const valueTokens = new Set(tokenize(memory.memory_value));
  const uniqueQuery = [...new Set(queryTokens)];
  let overlap = 0;
  let matched = 0;
  for (const token of uniqueQuery) {
    if (tokenSetMatches(token, keyTokens)) { overlap += 2; matched += 1; }
    else if (tokenSetMatches(token, valueTokens)) { overlap += 1; matched += 1; }
  }
  if (overlap === 0) return 0;
  const coverage = matched / uniqueQuery.length;
  let phraseBonus = 0;
  const q = (queryText || '').toLowerCase().trim();
  if (q.length >= 8) {
    if ((memory.memory_key || '').toLowerCase().includes(q)) phraseBonus = 4;
    else if ((memory.memory_value || '').toLowerCase().includes(q)) phraseBonus = 2;
  }
  const importance = IMPORTANCE_WEIGHT[memory.importance] || 1;
  // Smooth recency decay: today 1.2x, fading to 1x over ~30 days.
  const ageMs = Date.now() - new Date(memory.updated_at || memory.created_at).getTime();
  const ageDays = Number.isFinite(ageMs) ? Math.max(0, ageMs / 86400000) : 30;
  const recency = 1 + 0.2 * Math.exp(-ageDays / 10);
  return (overlap + phraseBonus) * (0.7 + 0.6 * coverage) * importance * recency;
}

// Rank approved memories for a query; returns at most `limit`, best first.
function rankMemoriesWithScores(memories, query, limit = 5) {
  const queryTokens = tokenize(query);
  return (memories || [])
    .filter((m) => m.status === 'approved')
    .map((m) => ({ memory: m, score: scoreMemory(m, queryTokens, query) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

function rankMemories(memories, query, limit = 5) {
  return rankMemoriesWithScores(memories, query, limit).map((r) => r.memory);
}

// Format ranked memories as a compact system-prompt block, capped so
// long-term memory never eats the model's context.
function formatMemoriesForPrompt(memories, maxChars = 1200) {
  if (!memories.length) return '';
  const lines = memories.map((m) => `- [${m.category}] ${m.memory_key}: ${m.memory_value}`);
  let text = `Things you remember about this user (only use them when relevant to the current message; do not mention them unprompted):\n${lines.join('\n')}`;
  if (text.length > maxChars) text = `${text.slice(0, maxChars)}…`;
  return text;
}

module.exports = { tokenize, tokensMatch, scoreMemory, rankMemories, rankMemoriesWithScores, formatMemoriesForPrompt };
