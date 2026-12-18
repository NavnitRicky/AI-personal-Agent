-- MyPersonalAI — memory source tracking (Phase 1, 2026-12-18)
-- Run once in the Supabase Dashboard → SQL Editor. Safe to re-run.
-- Adds where a memory came from: which conversation proposed it and
-- a short excerpt of what the user said. The backend already works
-- without this migration (it retries inserts without these columns);
-- running it makes source tracking persistent.

alter table public.memories
  add column if not exists source_conversation_id text,
  add column if not exists source_excerpt text;

create index if not exists memories_source_conversation_idx
  on public.memories (source_conversation_id);
