// Personal Memory System — storage layer (Supabase).
//
// This is the ONLY file that talks to Supabase. Everything else
// (extraction, retrieval, controllers) goes through these functions,
// so the store can be swapped later without touching the rest.
// Memories live in the public.memories table — see
// backend/supabase/migrations/001_create_memories.sql (run it once in
// the Supabase SQL Editor). The service-role key stays on the server.
const { getSupabase, OWNER_ID } = require('../config/supabase');
const { scoreMemory, tokenize } = require('./memoryRetrieval');

const CATEGORIES = ['personal', 'preference', 'routine', 'instruction', 'context'];
const STATUSES = ['pending', 'approved', 'rejected'];
const IMPORTANCES = ['low', 'medium', 'high'];

// Never store secrets as memories — not even if the user asks.
// Checked on every create/update and during extraction.
const SENSITIVE_PATTERNS = [
  /password/i,
  /api[-_ ]?key/i,
  /\bsk-[a-z0-9_-]{8,}/i,
  /\bgsk_[a-z0-9_-]{8,}/i,
  /\botp\b/i,
  /secret/i,
  /auth[-_ ]?token/i,
  /credit[-_ ]?card/i,
  /\b\d{4}[- ]\d{4}[- ]\d{4}[- ]\d{4}\b/,
];

function isSensitive(text) {
  return SENSITIVE_PATTERNS.some((re) => re.test(text || ''));
}

function cleanRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    category: row.category,
    memory_key: row.memory_key,
    memory_value: row.memory_value,
    source: row.source,
    status: row.status,
    importance: row.importance,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function handleError(err, action) {
  if (err && err.message) throw err;
  throw new Error(`Could not ${action} memory: ${err?.message || 'Supabase error'}`);
}

async function listMemories({ category, status, search, limit = 100 } = {}) {
  const supabase = getSupabase();
  let query = supabase
    .from('memories')
    .select('*')
    .eq('user_id', OWNER_ID)
    .order('created_at', { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 200));
  if (category) query = query.eq('category', category);
  if (status) query = query.eq('status', status);
  if (search) {
    const term = `%${search.replace(/[%_]/g, '')}%`;
    query = query.or(`memory_key.ilike.${term},memory_value.ilike.${term}`);
  }
  const { data, error } = await query;
  if (error) handleError(error, 'list');
  return (data || []).map(cleanRow);
}

async function getMemory(id) {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('memories')
    .select('*')
    .eq('user_id', OWNER_ID)
    .eq('id', id)
    .single();
  if (error) throw new Error('Memory not found.');
  return cleanRow(data);
}

async function createMemory({ category, memory_key, memory_value, source = 'suggested', status = 'pending', importance = 'medium' }) {
  if (!CATEGORIES.includes(category)) throw new Error(`Category must be one of: ${CATEGORIES.join(', ')}.`);
  if (!memory_key || !memory_key.trim()) throw new Error('Memory needs a short key (what it is about).');
  if (!memory_value || !memory_value.trim()) throw new Error('Memory needs a value (what to remember).');
  if (!STATUSES.includes(status)) throw new Error(`Status must be one of: ${STATUSES.join(', ')}.`);
  if (!IMPORTANCES.includes(importance)) throw new Error(`Importance must be one of: ${IMPORTANCES.join(', ')}.`);
  if (isSensitive(`${memory_key} ${memory_value}`)) {
    throw new Error('That looks like a password, key, or secret — memories never store those.');
  }
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('memories')
    .insert({
      user_id: OWNER_ID,
      category,
      memory_key: memory_key.trim().slice(0, 120),
      memory_value: memory_value.trim().slice(0, 1000),
      source,
      status,
      importance,
    })
    .select()
    .single();
  if (error) handleError(error, 'save');
  return cleanRow(data);
}

async function updateMemory(id, patch) {
  const updates = {};
  if (patch.category !== undefined) {
    if (!CATEGORIES.includes(patch.category)) throw new Error(`Category must be one of: ${CATEGORIES.join(', ')}.`);
    updates.category = patch.category;
  }
  if (patch.memory_key !== undefined) updates.memory_key = String(patch.memory_key).trim().slice(0, 120);
  if (patch.memory_value !== undefined) updates.memory_value = String(patch.memory_value).trim().slice(0, 1000);
  if (patch.status !== undefined) {
    if (!STATUSES.includes(patch.status)) throw new Error(`Status must be one of: ${STATUSES.join(', ')}.`);
    updates.status = patch.status;
  }
  if (patch.importance !== undefined) {
    if (!IMPORTANCES.includes(patch.importance)) throw new Error(`Importance must be one of: ${IMPORTANCES.join(', ')}.`);
    updates.importance = patch.importance;
  }
  if (isSensitive(`${updates.memory_key || ''} ${updates.memory_value || ''}`) && (updates.memory_key || updates.memory_value)) {
    throw new Error('That looks like a password, key, or secret — memories never store those.');
  }
  if (!Object.keys(updates).length) throw new Error('Nothing to update.');
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('memories')
    .update(updates)
    .eq('user_id', OWNER_ID)
    .eq('id', id)
    .select()
    .single();
  if (error) throw new Error('Memory not found.');
  return cleanRow(data);
}

async function deleteMemory(id) {
  const supabase = getSupabase();
  const { error, count } = await supabase
    .from('memories')
    .delete({ count: 'exact' })
    .eq('user_id', OWNER_ID)
    .eq('id', id);
  if (error) handleError(error, 'delete');
  return count > 0;
}

// Duplicate check: same key, or a memory whose key+value overlaps
// heavily with the candidate. Used before proposing a new memory so
// the user is never asked twice about the same preference.
function findSimilar(candidate, existing) {
  const queryTokens = tokenize(`${candidate.memory_key} ${candidate.memory_value}`);
  let best = null;
  let bestScore = 0;
  for (const m of existing || []) {
    if (m.status === 'rejected') continue;
    if (m.memory_key.toLowerCase() === candidate.memory_key.toLowerCase()) return m;
    const score = scoreMemory(m, queryTokens);
    if (score > bestScore) {
      bestScore = score;
      best = m;
    }
  }
  // Overlap of 3+ weighted points means "same thing, different words".
  return bestScore >= 3 ? best : null;
}

module.exports = {
  CATEGORIES,
  STATUSES,
  IMPORTANCES,
  isSensitive,
  listMemories,
  getMemory,
  createMemory,
  updateMemory,
  deleteMemory,
  findSimilar,
};
