-- The pod review chain (Settings › Tasks & time › Pod review chain; the user's ask, 30 Nov
-- 2026): a pod member's Social or Ads task is reviewed in turn — its pod's lead, then their
-- Team Lead, then (when set to approve) a Manager — and counts only at the last approval.
-- review_stage is the step a task in Review has reached ('pod', 'lead' or 'manager'); null
-- when it isn't in the chain (any other review, as before). See server/src/review-route.js.
alter table public.task add column if not exists review_stage text check (review_stage in ('pod', 'lead', 'manager'));
