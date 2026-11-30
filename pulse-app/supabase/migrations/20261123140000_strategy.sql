-- Ideas & Strategy (server/src/routes/strategy.js). A strategy answers one
-- purpose (say, followers dropping on a brand): its Problem statement, its
-- Solution, and an Action plan of steps, each with who does it and by when,
-- ticked off as they're done (a step can become a task on the Task Board).
-- Ideas are quick notes anyone on the team drops; a lead can turn one into a
-- strategy. The Managers, Asst. Managers, Team Leads and admins write the
-- strategies (Settings › Page access can change who). Safe to run more than once.

create table if not exists public.strategy (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.org(id) on delete cascade,
  title      text not null,
  purpose    text,
  brand_id   uuid references public.workspace(id) on delete set null,
  problem    text not null default '',
  solution   text not null default '',
  status     text not null default 'planning' check (status in ('planning', 'doing', 'done', 'dropped')),
  result     text,
  created_by uuid references public.app_user(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists strategy_org_idx on public.strategy(org_id, updated_at desc);

create table if not exists public.strategy_step (
  id          uuid primary key default gen_random_uuid(),
  strategy_id uuid not null references public.strategy(id) on delete cascade,
  text        text not null,
  editor_id   uuid references public.editor(id) on delete set null,
  due_date    date,
  done_at     timestamptz,
  task_id     uuid references public.task(id) on delete set null,
  sort_order  int not null default 0,
  created_at  timestamptz not null default now()
);
create index if not exists strategy_step_idx on public.strategy_step(strategy_id, sort_order);

create table if not exists public.strategy_idea (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.org(id) on delete cascade,
  text        text not null,
  purpose     text,
  strategy_id uuid references public.strategy(id) on delete set null,
  created_by  uuid references public.app_user(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists strategy_idea_org_idx on public.strategy_idea(org_id, created_at desc);

alter table public.strategy enable row level security;
alter table public.strategy_step enable row level security;
alter table public.strategy_idea enable row level security;
