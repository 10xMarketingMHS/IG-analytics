-- A type's time to the minute (Settings › Tasks & time › Scheduling now steps by 1 minute;
-- the user's ask, 28 Nov 2026). Two decimals of an hour can't hold a minute: 1 min is
-- 0.0167 h, which was kept as 0.02 (1.2 min), so 90 one-minute posts planned 108 minutes.
-- The time a job, the hours a job a goal was saved with, and a task's time budget now keep
-- four decimals (to the second). Values already saved don't change.
alter table public.task_time_rule alter column hours type numeric(8,4);
alter table public.editor_goal alter column jph type numeric(8,4);
alter table public.task alter column budget_hours type numeric(8,4);
