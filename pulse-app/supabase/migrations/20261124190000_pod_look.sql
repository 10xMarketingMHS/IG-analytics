-- A pod's look, set by its people (Pods › your pod › Decorate): an emoji and a
-- cover pattern on its banner, in the pod's colour, with its tagline (the pod's
-- description). Next month's copy of the pod keeps them.
alter table public.pod add column if not exists emoji text;
alter table public.pod add column if not exists cover text check (cover is null or cover in ('glow', 'waves', 'dots', 'stripes', 'plain'));
