-- Pod goals: Impressions too — what an Ads pod's ads were shown, added up from its
-- ad brands (as Animus or the ad's own results record them), beside hook and hold rate.
alter table public.pod_goal drop constraint if exists pod_goal_kind_check;
alter table public.pod_goal add constraint pod_goal_kind_check
  check (kind in ('count', 'followers', 'leads', 'conversions', 'impressions', 'cpl', 'roas', 'hook', 'hold'));
