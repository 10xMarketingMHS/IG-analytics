-- A Team Lead's review of each key result short of its target, like everyone's
-- deviation form: the Problem and the Solution beside the Action plan (and its date)
-- on Goals › Lead goals. The review's decks wait until all three are written.
alter table public.report_plan add column if not exists problem text not null default '';
alter table public.report_plan add column if not exists solution text not null default '';
