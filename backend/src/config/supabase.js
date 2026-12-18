// Supabase client for the Personal Memory System.
//
// The backend — and only the backend — talks to Supabase, using the
// SERVICE-ROLE key from backend/.env. That key bypasses Row Level
// Security by design and must never appear in frontend code, in git,
// or in chat. The frontend reaches memories only through this
// backend's /api/memory routes.
//
// Phase 3: accounts exist. OWNER_ID is now the LEGACY owner id — the
// first registered account inherits it (so pre-auth memories/tasks
// are already theirs), and every later account gets its own owner id
// (see authService). Queries always filter on the account's owner id.
const { createClient } = require('@supabase/supabase-js');

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const OWNER_ID = process.env.MEMORY_OWNER_ID || '00000000-0000-0000-0000-000000000001';

let client = null;

function isSupabaseConfigured() {
  return Boolean(SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY);
}

function getSupabase() {
  if (!isSupabaseConfigured()) {
    const err = new Error(
      'Supabase is not configured. Add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to backend/.env — see backend/.env.example and backend/supabase/migrations/001_create_memories.sql.'
    );
    err.status = 503;
    err.expose = true; // deliberate setup guidance, safe to show
    throw err;
  }
  if (!client) {
    client = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return client;
}

module.exports = { getSupabase, isSupabaseConfigured, OWNER_ID };
