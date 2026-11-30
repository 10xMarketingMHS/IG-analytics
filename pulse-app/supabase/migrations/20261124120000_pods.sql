-- Pods (Team Metrix's Structure, brought into Echo): how the team is organised,
-- one structure per month, so November's pods stay November's however December
-- is rearranged. A pod (organic, ads or floater) has its people, each with their
-- roles in it, and its channels: an Echo channel or an Ads team, each with its
-- owner, a backup, the owner's share of their time and everyone who works on it.
-- Only new tables: goals, scoring and leads read none of this yet.

create table if not exists public.pod (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.org(id) on delete cascade,
  month        date not null,                                -- first of the month
  name         text not null,
  kind         text not null default 'organic' check (kind in ('organic', 'ads', 'floater')),
  color        text not null default '#2f6b4f',
  description  text not null default '',
  sort_order   int not null default 0,
  created_at   timestamptz not null default now()
);
create unique index if not exists pod_name_uq on public.pod (org_id, month, lower(name));

-- who is in which pod that month (one pod each), and their roles in it:
-- lead, owner, editor, qc, floater
create table if not exists public.pod_member (
  org_id     uuid not null references public.org(id) on delete cascade,
  month      date not null,
  editor_id  uuid not null references public.editor(id) on delete cascade,
  pod_id     uuid not null references public.pod(id) on delete cascade,
  roles      text[] not null default '{}',
  primary key (org_id, month, editor_id)
);

-- a channel that month: its pod (none: not in any pod, its setup kept), owner,
-- backup, the owner's time on owning it (%), and everyone on it (the owner too)
create table if not exists public.pod_channel (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.org(id) on delete cascade,
  month       date not null,
  channel_id  uuid references public.workspace(id) on delete cascade,
  ad_team_id  uuid references public.ad_team(id) on delete cascade,
  pod_id      uuid references public.pod(id) on delete set null,
  owner_id    uuid references public.editor(id) on delete set null,
  backup_id   uuid references public.editor(id) on delete set null,
  owner_pct   numeric(5,2) not null default 40 check (owner_pct >= 0 and owner_pct <= 100),
  crew        uuid[] not null default '{}',
  check ((channel_id is null) <> (ad_team_id is null))
);
create unique index if not exists pod_channel_uq on public.pod_channel (org_id, month, (coalesce(channel_id, ad_team_id)));

alter table public.pod enable row level security;
alter table public.pod_member enable row level security;
alter table public.pod_channel enable row level security;
