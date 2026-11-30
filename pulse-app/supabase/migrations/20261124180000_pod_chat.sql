-- A pod's chat (Pods › a pod › Pod chat): a private Team Chat channel for the
-- pod's people, made by the pod's lead (or an admin). It follows the pod: its
-- name, and who's in it. Next month's copy of the pod keeps the same chat.
alter table public.pod add column if not exists chat_channel_id uuid references public.chat_channel(id) on delete set null;
