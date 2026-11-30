-- A pod's picture (Pods › your pod › Decorate): a team photo or drawing on its
-- banner, and small on its card. Stored inline as a shrunk data URL, like people's
-- photos (the app has no file storage; the browser shrinks it before upload).
-- Next month's copy of the pod keeps it.
alter table public.pod add column if not exists picture text check (picture is null or length(picture) <= 600000);
