-- Who does which work (Settings › Tasks & time › Who does what): the kinds of
-- work a person does (social, ad, service, project), so Goals › Set goals shows
-- them only the task types of those kinds. Null: every kind, as before.
alter table public.editor add column if not exists work_kinds text[];
