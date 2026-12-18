// Personal Memory System — storage layer (Supabase).
//
// This is the ONLY file that talks to Supabase. Everything else
// (extraction, retrieval, controllers) goes through these functions,
// so the store can be swapped later without touching the rest.
// Memories live in the public.memories table — see
// backend/supabase/migrations/001_create_memories.sql (run it once in
// the Supabase SQL Editor). The service-role key stays on the server.
//
// Phase 3 account isolation: every function takes the account's
// Supabase owner id (req.user.supabaseOwnerId — the first account
// inherited the legacy memory owner id, later accounts have their
// own) and every query filters on it, so one account can never read
// or modify another's memories. The legacy default only serves
// internal callers and older tests.
const { getSupabase, OWNER_ID } = require('../config/supabase');
const { tokenize, tokensMatch } = require('./memoryRetrieval');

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

function validationError(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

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
    // Source tracking (migration 003; null until it is run).
    source_conversation_id: row.source_conversation_id || null,
    source_excerpt: row.source_excerpt || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function handleError(err, action) {
  if (err && err.message) throw err;
  throw new Error(`Could not ${action} memory: ${err?.message || 'Supabase error'}`);
}

// A missing row is a 404, not a 500 — and a real Supabase failure
// must never be misreported as "not found". Supabase's .single()
// returns error code PGRST116 when no row matches.
function notFoundError() {
  const err = new Error('Memory not found.');
  err.status = 404;
  return err;
}

function isNoRow(error) {
  return error && error.code === 'PGRST116';
}

async function listMemories({ category, status, search, limit = 100, ownerId = OWNER_ID } = {}) {
  const supabase = getSupabase();
  let query = supabase
    .from('memories')
    .select('*')
    .eq('user_id', ownerId)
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

async function getMemory(id, ownerId = OWNER_ID) {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('memories')
    .select('*')
    .eq('user_id', ownerId)
    .eq('id', id)
    .single();
  if (error) {
    if (isNoRow(error)) throw notFoundError();
    throw error;
  }
  return cleanRow(data);
}

async function createMemory({ category, memory_key, memory_value, source = 'suggested', status = 'pending', importance = 'medium', source_conversation_id = null, source_excerpt = null, ownerId = OWNER_ID }) {
  if (!CATEGORIES.includes(category)) throw validationError(`Category must be one of: ${CATEGORIES.join(', ')}.`);
  if (!memory_key || !memory_key.trim()) throw validationError('Memory needs a short key (what it is about).');
  if (!memory_value || !memory_value.trim()) throw validationError('Memory needs a value (what to remember).');
  if (!STATUSES.includes(status)) throw validationError(`Status must be one of: ${STATUSES.join(', ')}.`);
  if (!IMPORTANCES.includes(importance)) throw validationError(`Importance must be one of: ${IMPORTANCES.join(', ')}.`);
  if (isSensitive(`${memory_key} ${memory_value}`)) {
    throw validationError('That looks like a password, key, or secret — memories never store those.');
  }
  const supabase = getSupabase();
  const row = {
    user_id: ownerId,
    category,
    memory_key: memory_key.trim().slice(0, 120),
    memory_value: memory_value.trim().slice(0, 1000),
    source,
    status,
    importance,
  };
  // Source tracking columns arrive with migration 003. Try with
  // them; if the migration has not been run yet, retry without so
  // memory saving never breaks on an un-run migration.
  const withSource = {
    ...row,
    source_conversation_id: source_conversation_id ? String(source_conversation_id).slice(0, 120) : null,
    source_excerpt: source_excerpt ? String(source_excerpt).slice(0, 300) : null,
  };
  let { data, error } = await supabase.from('memories').insert(withSource).select().single();
  if (error && /source_conversation_id|source_excerpt|column/i.test(error.message || '')) {
    ({ data, error } = await supabase.from('memories').insert(row).select().single());
  }
  if (error) handleError(error, 'save');
  return cleanRow(data);
}

async function updateMemory(id, patch, ownerId = OWNER_ID) {
  const updates = {};
  if (patch.category !== undefined) {
    if (!CATEGORIES.includes(patch.category)) throw validationError(`Category must be one of: ${CATEGORIES.join(', ')}.`);
    updates.category = patch.category;
  }
  if (patch.memory_key !== undefined) updates.memory_key = String(patch.memory_key).trim().slice(0, 120);
  if (patch.memory_value !== undefined) updates.memory_value = String(patch.memory_value).trim().slice(0, 1000);
  if (patch.status !== undefined) {
    if (!STATUSES.includes(patch.status)) throw validationError(`Status must be one of: ${STATUSES.join(', ')}.`);
    updates.status = patch.status;
  }
  if (patch.importance !== undefined) {
    if (!IMPORTANCES.includes(patch.importance)) throw validationError(`Importance must be one of: ${IMPORTANCES.join(', ')}.`);
    updates.importance = patch.importance;
  }
  if (isSensitive(`${updates.memory_key || ''} ${updates.memory_value || ''}`) && (updates.memory_key || updates.memory_value)) {
    throw validationError('That looks like a password, key, or secret — memories never store those.');
  }
  if (!Object.keys(updates).length) throw validationError('Nothing to update.');
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('memories')
    .update(updates)
    .eq('user_id', ownerId)
    .eq('id', id)
    .select()
    .single();
  if (error) {
    if (isNoRow(error)) throw notFoundError();
    throw error;
  }
  return cleanRow(data);
}

async function deleteMemory(id, ownerId = OWNER_ID) {
  const supabase = getSupabase();
  const { error, count } = await supabase
    .from('memories')
    .delete({ count: 'exact' })
    .eq('user_id', ownerId)
    .eq('id', id);
  if (error) handleError(error, 'delete');
  return count > 0;
}

// Duplicate check: same key, or a memory that is clearly the same
// thing in different words. Deliberately strict — a shared generic
// word like "preferred" must NOT count, or one preference would block
// every other preference from ever being remembered. A duplicate is:
// the same key, 2+ meaningful shared key words, or 1 shared key word
// plus a shared value word.
const GENERIC_KEY_WORDS = new Set(['preferred', 'favourite', 'favorite', 'usual', 'usually', 'normal', 'regular', 'general', 'personal']);

function findSimilar(candidate, existing) {
  const candidateKeyTokens = tokenize(candidate.memory_key);
  const candidateValueTokens = tokenize(candidate.memory_value);
  for (const m of existing || []) {
    if (m.status === 'rejected') continue;
    if (m.memory_key.toLowerCase() === candidate.memory_key.toLowerCase()) return m;
    const keyOverlap = tokenize(m.memory_key).filter(
      (t) => !GENERIC_KEY_WORDS.has(t) && candidateKeyTokens.some((c) => tokensMatch(c, t))
    );
    const valueOverlap = tokenize(m.memory_value).filter(
      (t) => candidateValueTokens.some((c) => tokensMatch(c, t))
    );
    if (keyOverlap.length >= 2 || (keyOverlap.length >= 1 && valueOverlap.length >= 1)) return m;
  }
  return null;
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
