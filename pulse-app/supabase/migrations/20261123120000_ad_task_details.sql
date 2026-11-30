-- An Ad task's Persona, Angle and Format (server/src/ad-tracker.js AD_DETAIL_KEYS):
-- picked from the Ads tracker's lists (Ads › Tracker › Lists, kept by the Admins
-- and the Super Admin) when it's made, needed before it's handed in, and its
-- tracker row starts with them once it's approved.
alter table public.task add column if not exists ad_persona text;
alter table public.task add column if not exists ad_angle text;
alter table public.task add column if not exists ad_format text;
