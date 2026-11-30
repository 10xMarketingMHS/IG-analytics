-- Ad formats and ad brands, once and for all (one-time tidy-up). The ad brand
-- (the Ads team on each task: VSL_mhs, Webinar Ads, Longer Life, MHS Diabetes)
-- says who an ad is for; the Ads task type is its format (OG Ad Video, Ad Images,
-- Ad Carousel, CTA Change Ad). Ads types split into brand sub-types (VSL Ad,
-- LLW Ad, MHS Ad; VSL/LLW/MHS CTA Ad) said the brand twice, so each Ads main type
-- takes its sub-types back:
--   · their tasks become the main type, each keeping its ad brand;
--   · people's goals add up on it per person and month, points per job averaged
--     by jobs (nobody's goal points change); brand goals add up the same way;
--   · it takes the busiest sub-type's points, time and settings (it was only a heading);
--   · the sub-types are switched off (kept for history, gone from the lists).
-- Only Ads types; Social, Service and Project sub-types (Carousel's, Reels') stay.
-- Running it again changes nothing: no Ads sub-types are left.
do $$
declare
  m record;
  subs uuid[];
  top uuid;
  pts numeric;
  hrs numeric;
begin
  for m in
    select f.id, f.org_id from public.task_content_format f
     where f.category = 'ad' and f.active and f.parent_id is null
       and exists (select 1 from public.task_content_format s where s.parent_id = f.id and s.active)
  loop
    select array_agg(s.id) into subs from public.task_content_format s where s.parent_id = m.id and s.active;
    -- the busiest sub-type sets the format's points, time and settings
    select s.id into top from public.task_content_format s where s.id = any(subs)
     order by (select count(*) from public.task t where t.content_format_id = s.id) desc, s.name limit 1;
    select s.points into pts from public.task_content_format s where s.id = top;
    select r.hours into hrs from public.task_time_rule r where r.content_format_id = top and r.editor_id is null;

    update public.task set content_format_id = m.id where content_format_id = any(subs);

    insert into public.editor_goal (org_id, editor_id, content_format_id, period_month, jc, jph, points)
    select g.org_id, g.editor_id, m.id, g.period_month, sum(g.jc)::int, max(g.jph),
           sum(g.jc * coalesce(g.points, pts)) / nullif(sum(g.jc), 0)
      from public.editor_goal g where g.content_format_id = any(subs)
     group by g.org_id, g.editor_id, g.period_month
    on conflict (org_id, editor_id, content_format_id, period_month) do update set
      points = case when editor_goal.jc + excluded.jc = 0 then coalesce(excluded.points, editor_goal.points)
               else (editor_goal.jc * coalesce(editor_goal.points, pts) + excluded.jc * coalesce(excluded.points, pts)) / (editor_goal.jc + excluded.jc) end,
      jph = case when editor_goal.jc = 0 then excluded.jph else editor_goal.jph end,
      jc = editor_goal.jc + excluded.jc,
      updated_at = now();
    delete from public.editor_goal where content_format_id = any(subs);

    insert into public.brand_goal (org_id, period_month, content_format_id, channel_id, ad_team_id, jobs)
    select b.org_id, b.period_month, m.id, b.channel_id, b.ad_team_id, sum(b.jobs)::int
      from public.brand_goal b where b.content_format_id = any(subs)
     group by b.org_id, b.period_month, b.channel_id, b.ad_team_id
    on conflict (org_id, period_month, content_format_id, (coalesce(channel_id, ad_team_id))) do update set jobs = brand_goal.jobs + excluded.jobs;
    delete from public.brand_goal where content_format_id = any(subs);

    update public.task_content_format t
       set points = s.points, counts_in_goal = s.counts_in_goal, review_link_required = s.review_link_required,
           to_scheduling = s.to_scheduling, self_close = s.self_close, checklist = s.checklist, metric_tier = s.metric_tier
      from public.task_content_format s where t.id = m.id and s.id = top;
    if hrs is not null then
      update public.task_time_rule set hours = hrs, updated_at = now() where content_format_id = m.id and editor_id is null;
      if not found then
        insert into public.task_time_rule (org_id, content_format_id, hours) values (m.org_id, m.id, hrs);
      end if;
    end if;
    update public.task_content_format set schedule_as = m.id where schedule_as = any(subs);
    update public.task_content_format set active = false, parent_id = null where id = any(subs);
  end loop;
end $$;
