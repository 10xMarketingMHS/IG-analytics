-- Ads tracker (Ads › Tracker): Echo's own copy of the team's "VSL Ads
-- Tracker" sheet, which it replaces. One row per finished ad, numbered
-- AD 1, AD 2… across every Ads team. An approved Ad task gets its row (and the
-- next number) the moment it's approved; rows can also be brought in from the
-- sheet once, or added by hand. The Managers and Team Leads fill each row's
-- details from dropdown lists, as in the sheet, and its results: typed in, or
-- sent by Animus for the row's Animus numbers (task_ad), which then win.
-- Run after 20261107120000_ad_results. Safe to run more than once.

-- The org's tracker: the next number to give (null until it's started — by
-- bringing in the sheet, or setting it by hand), and the dropdown lists.
create table if not exists public.ad_tracker (
  org_id      uuid primary key references public.org(id) on delete cascade,
  next_no     int,
  lists       jsonb not null default '{}'::jsonb,
  imported_at timestamptz,
  imported_by uuid references public.app_user(id) on delete set null,
  updated_at  timestamptz not null default now()
);
alter table public.ad_tracker enable row level security;

-- The rows. An ad made in Echo keeps its task; one brought in from the sheet
-- or added by hand has none, and keeps its editor's name as written there
-- when it isn't an Echo person.
create table if not exists public.ad_entry (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.org(id) on delete cascade,
  ad_no         int,
  task_id       uuid references public.task(id) on delete set null,
  ad_team_id    uuid references public.ad_team(id) on delete set null,
  made_on       date,
  editor_id     uuid references public.editor(id) on delete set null,
  editor_name   text not null default '',
  title         text not null default '',
  category      text,
  persona       text,
  angle         text,
  format        text,
  raw_link      text,
  link          text,
  -- the sheet's Status: Publish, Pending or Done
  status        text,
  notes         text,
  -- results as typed in (an Animus number's results, sent by Animus, win)
  published_on  date,
  ad_status     text,
  hook_rate     numeric,
  hold_rate     numeric,
  leads         int,
  conversions   int,
  roas          numeric,
  -- where the row came from: echo (an approved task), sheet (brought in), manual (added by hand)
  source        text not null default 'echo',
  -- its place in the sheet, for rows brought in (keeps the sheet's order)
  sheet_row     int,
  created_by    uuid references public.app_user(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index if not exists ad_entry_task_uq on public.ad_entry(task_id) where task_id is not null;
create index if not exists ad_entry_org_no_idx on public.ad_entry(org_id, ad_no);
alter table public.ad_entry enable row level security;

-- An Animus number now belongs to a tracker row; a row brought in from the
-- sheet has no task, so its numbers have none either.
alter table public.task_ad add column if not exists entry_id uuid references public.ad_entry(id) on delete cascade;
alter table public.task_ad alter column task_id drop not null;
create index if not exists task_ad_entry_idx on public.task_ad(entry_id) where entry_id is not null;
