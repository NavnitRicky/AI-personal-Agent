// Supabase client for the Personal Memory System.
//
// The backend — and only the backend — talks to Supabase, using the
// SERVICE-ROLE key from backend/.env. That key bypasses Row Level
// Security by design and must never appear in frontend code, in git,
// or in chat. The frontend reaches memories only through this
// backend's /api/memory routes.
//
// Single-user app: there is no login yet, so every memory belongs to
// one fixed owner id. When auth is added, replace OWNER_ID with the
// logged-in user's id (auth.uid()) and the RLS policy in
// backend/supabase/migrations/001_create_memories.sql already scopes
// rows to their owner.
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
    throw new Error(
      'Supabase is not configured. Add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to backend/.env — see backend/.env.example and backend/supabase/migrations/001_create_memories.sql.'
    );
  }
  if (!client) {
    client = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return client;
}

module.exports = { getSupabase, isSupabaseConfigured, OWNER_ID };
