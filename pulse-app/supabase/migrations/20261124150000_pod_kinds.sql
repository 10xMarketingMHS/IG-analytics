-- A pod's kinds of work (Pods › a pod › This pod): Social, Ads, Service, Project.
-- Set goals offers the pod's people only those task types (narrowed further by
-- each person's own Who does what), and marks red a goal outside them; the
-- Pods checks warn about one. Null: every kind, as before.
alter table public.pod add column if not exists work_kinds text[];
