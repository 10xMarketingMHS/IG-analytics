-- The Team Lead's action plans for the Management deck (Team › Report › Management):
-- for each review (Review 1 = the 1st–15th, Review 2 = the 16th–end), what they'll do
-- about each goal and by when — each key result (kind 'result') and each of the deck's
-- effort rows (kind 'effort'), keyed by the row's name in lower case. Written on
-- Goals › Lead goals by the lead (or whoever sets the goals, for them). One row per
-- lead, review and goal.
create table if not exists public.report_plan (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.org(id) on delete cascade,
  month      date not null,
  half       text not null check (half in ('h1', 'h2')),
  kind       text not null check (kind in ('effort', 'result')),
  key        text not null,
  editor_id  uuid not null references public.editor(id) on delete cascade,
  plan       text not null default '',
  due        date,
  updated_by uuid references public.app_user(id) on delete set null,
  updated_at timestamptz not null default now()
);
create unique index if not exists report_plan_one on public.report_plan(org_id, month, half, kind, key, editor_id);
create index if not exists report_plan_month on public.report_plan(org_id, month);

alter table public.report_plan enable row level security;
