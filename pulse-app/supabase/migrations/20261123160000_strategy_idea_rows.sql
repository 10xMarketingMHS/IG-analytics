-- Ideas (Ideas & Strategy › Ideas, server/src/routes/strategy.js): after a review,
-- whoever missed a goal writes, for each goal they missed (its done and target
-- kept as they stood), the Problem, Solution and Action plan, plus one row for
-- all their goals. A lead can apply any row as a strategy (its strategyId is
-- kept on the row). Safe to run more than once.
alter table public.strategy_suggestion add column if not exists rows jsonb not null default '[]'::jsonb;
