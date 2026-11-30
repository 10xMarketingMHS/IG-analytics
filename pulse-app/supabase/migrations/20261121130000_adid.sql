-- One number per ad: ADID (server/src/ad-tracker.js). An Ad task takes the Ads
-- tracker's next number when it's made ("ADID 213") and keeps it as its tracker
-- row's number once approved. Before this, Ad tasks were counted per team
-- (AID-00107) apart from the tracker (AD 212).

-- 1. Every Ad task's old number keeps its digits under the new name:
--    AID-00107 (or the older AdID-00107) becomes ADID-00107. History only.
update public.task set ad_id = regexp_replace(ad_id, '^(AID|AdID)-', 'ADID-')
 where ad_id ~ '^(AID|AdID)-';

-- 2. A task already on the tracker carries its row's number.
update public.task k set ad_id = 'ADID ' || x.ad_no
  from public.ad_entry x
 where x.task_id = k.id and x.ad_no is not null and k.ad_id is distinct from 'ADID ' || x.ad_no;

-- 3. Where the tracker is counting already, Ad tasks still being made take the
--    next ADIDs, oldest first. (Not started yet: they get theirs when it starts,
--    as the sheet comes in or its first number is set.)
with w as (
  select k.id, k.org_id,
         a.next_no + row_number() over (partition by k.org_id order by k.created_at, k.id) - 1 as n
    from public.task k
    join public.ad_tracker a on a.org_id = k.org_id
   where a.next_no is not null and k.task_type = 'ad' and k.status <> 'done'
     and coalesce(k.ad_id, '') !~ '^ADID [0-9]+$'
     and not exists (select 1 from public.ad_entry x where x.task_id = k.id)
), u as (
  update public.task k set ad_id = 'ADID ' || w.n from w where k.id = w.id returning w.org_id
)
update public.ad_tracker a set next_no = a.next_no + c.cnt, updated_at = now()
  from (select org_id, count(*) as cnt from u group by org_id) c
 where a.org_id = c.org_id;
