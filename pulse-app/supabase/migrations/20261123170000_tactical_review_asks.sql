-- Tactical review asks (Ideas & Strategy → Ideas): an admin asks one person, or
-- everyone who hasn't written theirs, to fill in their tactical review for a
-- review now. That person's screen opens the Goals page on it, and the review
-- stays open for them to write for an hour, even after the review's own days
-- (the last 3 of each review) have passed. After the hour, asking again adds a
-- new row. Rows are kept, so the page can say who was asked and when.
create table if not exists public.strategy_review_ask (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.org(id) on delete cascade,
  editor_id  uuid not null references public.editor(id) on delete cascade,
  month      date not null,
  half       text not null check (half in ('h1', 'h2')),
  asked_by   uuid references public.app_user(id) on delete set null,
  asked_at   timestamptz not null default now(),
  ends_at    timestamptz not null
);
create index if not exists strategy_review_ask_who on public.strategy_review_ask(editor_id, ends_at desc);
create index if not exists strategy_review_ask_review on public.strategy_review_ask(org_id, month, half);

alter table public.strategy_review_ask enable row level security;
