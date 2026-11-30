-- Pod goals (Goals › Pod goals): each pod's results for the month — Followers,
-- Leads, Conversions, cost per lead, ROAS, hook and hold rate, or anything typed
-- in — reviewed at the Tactical meetings (Review 1: 1–15, Review 2: 16–end).
-- Followers fill themselves from the pod's own channels, the ad numbers from its
-- Ads teams (Ads performance); a typed-in count is entered at each review. A pod
-- is one month's (pods.js), so its goals are that month's too, and go with it.
-- hook and hold targets are in % (30 = 30%); cpl and a count's value in ₹.
create table if not exists public.pod_goal (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.org(id) on delete cascade,
  pod_id      uuid not null references public.pod(id) on delete cascade,
  month       date not null,
  name        text not null,
  kind        text not null default 'count'
              check (kind in ('count', 'followers', 'leads', 'conversions', 'cpl', 'roas', 'hook', 'hold')),
  target      numeric not null check (target >= 0),
  unit_value  numeric check (unit_value >= 0),
  r1_actual   numeric check (r1_actual >= 0),
  r2_actual   numeric check (r2_actual >= 0),
  sort_order  int not null default 0,
  updated_by  uuid references public.app_user(id) on delete set null,
  updated_at  timestamptz not null default now(),
  created_at  timestamptz not null default now()
);
create index if not exists pod_goal_pod_idx on public.pod_goal (pod_id, sort_order);
create index if not exists pod_goal_month_idx on public.pod_goal (org_id, month);
alter table public.pod_goal enable row level security;
