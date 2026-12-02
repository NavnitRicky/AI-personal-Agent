-- MyPersonalAI — Personal Memory System (Path B: Supabase)
-- Run this once in the Supabase Dashboard → SQL Editor → New query.
-- It creates the memories table, indexes, and Row Level Security.
--
-- The backend talks to Supabase with the SERVICE-ROLE key only, from
-- the server (backend/.env). Service-role access bypasses RLS by
-- design; the policy below still scopes every row to its owner for
-- any other (anon / authenticated) access path, and the frontend
-- never talks to Supabase directly.

create table if not exists public.memories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  category text not null
    check (category in ('personal', 'preference', 'routine', 'instruction', 'context')),
  memory_key text not null,
  memory_value text not null,
  source text not null default 'suggested'
    check (source in ('user', 'suggested', 'chat')),
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected')),
  importance text not null default 'medium'
    check (importance in ('low', 'medium', 'high')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Efficient retrieval: by owner + status, by owner + category,
-- and full-text search over key + value.
create index if not exists memories_user_status_idx
  on public.memories (user_id, status);
create index if not exists memories_user_category_idx
  on public.memories (user_id, category);
create index if not exists memories_search_idx
  on public.memories
  using gin (to_tsvector('english', memory_key || ' ' || memory_value));

-- Keep updated_at honest on every edit.
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists memories_updated_at on public.memories;
create trigger memories_updated_at
  before update on public.memories
  for each row execute function public.set_updated_at();

-- Row Level Security: on for everyone; each user only sees their own rows.
alter table public.memories enable row level security;

drop policy if exists "Users can only access their own memories" on public.memories;
create policy "Users can only access their own memories"
  on public.memories
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
