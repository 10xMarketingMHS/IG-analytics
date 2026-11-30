-- Ideas & Strategy as the team's "Strategy meeting action plan tracker" sheet
-- (server/src/routes/strategy.js). A gap is a key metric short of its target
-- (Department, Metric, Target/MPI, Actual; the gap is worked out); under it,
-- one or more numbered strategies, each with its Category (System / Strategy),
-- Task owner, Start / End / Revised / Done dates and the sheet's Status (Open /
-- Ongoing / Hold / Closed). Suggestions: after each review (Review 1, the 1st–
-- 15th; Review 2, the 16th–end) whoever missed their goal sends theirs (why,
-- their solution, their action plan); a lead reads them and applies the good
-- ones as strategies. Safe to run more than once.

create table if not exists public.strategy_gap (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.org(id) on delete cascade,
  department text not null default '',
  metric     text not null,
  target     numeric,
  actual     numeric,
  created_by uuid references public.app_user(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists strategy_gap_org_idx on public.strategy_gap(org_id, created_at);

alter table public.strategy add column if not exists gap_id uuid references public.strategy_gap(id) on delete cascade;
alter table public.strategy add column if not exists number int;
alter table public.strategy add column if not exists category text;
alter table public.strategy add column if not exists owner_id uuid references public.editor(id) on delete set null;
alter table public.strategy add column if not exists start_date date;
alter table public.strategy add column if not exists end_date date;
alter table public.strategy add column if not exists revised_date date;
alter table public.strategy add column if not exists done_date date;

-- the sheet's status words
alter table public.strategy drop constraint if exists strategy_status_check;
update public.strategy
   set status = case status when 'planning' then 'open' when 'doing' then 'ongoing' when 'done' then 'closed' when 'dropped' then 'hold' else status end
 where status in ('planning', 'doing', 'done', 'dropped');
alter table public.strategy alter column status set default 'open';
alter table public.strategy add constraint strategy_status_check check (status in ('open', 'ongoing', 'hold', 'closed'));
alter table public.strategy drop constraint if exists strategy_category_check;
alter table public.strategy add constraint strategy_category_check check (category is null or category in ('system', 'strategy'));

create table if not exists public.strategy_suggestion (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.org(id) on delete cascade,
  editor_id   uuid not null references public.editor(id) on delete cascade,
  month       date not null,
  half        text not null check (half in ('h1', 'h2')),
  score_pct   numeric,
  problem     text not null default '',
  solution    text not null default '',
  action_plan text not null default '',
  status      text not null default 'new' check (status in ('new', 'applied', 'not_now')),
  reply       text,
  strategy_id uuid references public.strategy(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index if not exists strategy_suggestion_one on public.strategy_suggestion(editor_id, month, half);
create index if not exists strategy_suggestion_org_idx on public.strategy_suggestion(org_id, month desc, half);

alter table public.strategy_gap enable row level security;
alter table public.strategy_suggestion enable row level security;
