-- MyPersonalAI — Stage 4 AI Agent task history (Path B: Supabase)
-- Run this once in the Supabase Dashboard → SQL Editor → New query.
-- It creates the agent_tasks table, indexes, and Row Level Security.
--
-- Same pattern as 001_create_memories.sql: the backend talks to
-- Supabase with the SERVICE-ROLE key only, from the server
-- (backend/.env). The frontend never talks to Supabase directly; it
-- reaches tasks only through this backend's /api/agent routes.

create table if not exists public.agent_tasks (
  id uuid primary key,
  user_id uuid not null,
  instruction text not null,
  execution_plan jsonb,
  status text not null default 'pending'
    check (status in ('pending', 'planning', 'awaiting_approval', 'running', 'completed', 'failed', 'cancelled')),
  current_step text,
  tool_name text,
  tool_results jsonb,
  approval_required boolean not null default false,
  approved_at timestamptz,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);

-- History lookup: newest tasks first, and by status.
create index if not exists agent_tasks_user_created_idx
  on public.agent_tasks (user_id, created_at desc);
create index if not exists agent_tasks_user_status_idx
  on public.agent_tasks (user_id, status);

-- Keep updated_at honest on every edit.
create or replace function public.set_agent_task_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists agent_tasks_updated_at on public.agent_tasks;
create trigger agent_tasks_updated_at
  before update on public.agent_tasks
  for each row execute function public.set_agent_task_updated_at();

-- Row Level Security: on for everyone; each user only sees their own rows.
alter table public.agent_tasks enable row level security;

drop policy if exists "Users can only access their own agent tasks" on public.agent_tasks;
create policy "Users can only access their own agent tasks"
  on public.agent_tasks
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
