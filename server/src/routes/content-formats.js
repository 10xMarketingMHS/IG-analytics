import { Router } from "express";
import { z } from "zod";
import { pool } from "../db.js";
import { requirePermission } from "../permissions.js";
import { isSuperHere } from "../super-admin.js";
import { logActivity } from "../activity.js";
import { hasColumn } from "../schema-flags.js";
import { followTypeTick } from "../scheduling.js";
import { followAdTypeTick } from "../ad-uploads.js";
import { headingFieldError, headingTypes } from "../type-tree.js";
import { CHECKLIST_ITEM_MAX, CHECKLIST_MAX, NEEDS_CHECKLIST, cleanChecklist } from "../type-checklist.js";

// What a type is worth is the Super Admin's call; an admin adds, renames and
// times types, and sees their points.
const POINTS_SUPER_ONLY = "Only a Super Admin can change a task type's points.";

export const contentFormatsRouter = Router();

const Schema = z.object({
  name: z.string().trim().min(1).max(40),
  icon: z.string().trim().min(1).max(8).optional(),
  // Which category (Social vs Ads) this content type belongs to — a format
  // lives in exactly one, and the task-creation dropdown pulls the chosen
  // category's list. Required on create; can be changed later — tasks already
  // made keep the category they were made with.
  category: z.enum(["social", "ad", "service", "project"]).optional(),
  // Points Formula base_points for this format — how much a task in it is
  // worth before the on-time/late timing multiplier applies. Independent of
  // budget_hours (task-rules.js) — a format's point value and its time
  // budget are two separate admin decisions.
  points: z.number().nonnegative().max(1000).optional(),
  // Management-metric tag: mark a format as a Key or Critical Metric so
  // Management Performance can report goal-vs-achieved against it. null clears.
  metric_tier: z.enum(["key", "critical"]).nullable().optional(),
  // Project-type-only (category='project'): duration bounds a project's Due
  // Date; metrics_description is free-form documentation ONLY — no scoring
  // logic reads it. Ignored for the other categories.
  duration_days: z.number().int().positive().max(3650).nullable().optional(),
  metrics_description: z.string().max(2000).nullable().optional(),
  // Must a task of this type have a delivery link before going to review?
  review_link_required: z.boolean().optional(),
  // Does approved work of this type go on? A Social type to Scheduling (its
  // post date, then its links — ../scheduling.js): Reels, Carousel, Post yes,
  // Thumbnail no. An Ads type to Ad uploads (../ad-uploads.js).
  to_scheduling: z.boolean().optional(),
  // Is it tracked in goals? Off: not offered in Set goals, never goal work; given
  // to someone, it's Other work (../goal-score.js rule 6). 20261110120000_type_counts_in_goal
  counts_in_goal: z.boolean().optional(),
  // Does its work close without review? On: whoever did it moves it to
  // Completed themselves (routes/tasks.js). 20261116120000_type_self_close
  self_close: z.boolean().optional(),
  // The main type it sits under (Carousel for Video Carousel), or null: on its
  // own. Same category, one level only. 20261114120000_type_parent
  parent_id: z.string().uuid().nullable().optional(),
  // The steps every new task of this type starts with, in order (../type-checklist.js).
  // 20261117120000_type_checklist
  checklist: z.array(z.string().max(CHECKLIST_ITEM_MAX)).max(CHECKLIST_MAX).optional(),
  // Does scheduling its work count as a Schedule job (Settings › Tasks & time ›
  // Scheduling)? null: it follows Next step (../scheduling.js). 20261118120000_type_schedule_job
  schedule_job: z.boolean().nullable().optional(),
  // …and as which schedule type (Reels → Reels schedule); null: the Schedule type. 20261118130000_type_schedule_as
  schedule_as: z.string().uuid().nullable().optional(),
});

const SELECT = "id, name, icon, sort_order, active, points, category, metric_tier, duration_days, metrics_description, review_link_required";
// to_scheduling comes with the scheduling database update (20261104120000_task_scheduling)
const schedCol = () => hasColumn("task_content_format", "to_scheduling");
const goalCol = () => hasColumn("task_content_format", "counts_in_goal");
const parentCol = () => hasColumn("task_content_format", "parent_id");
const selfCol = () => hasColumn("task_content_format", "self_close");
const checkCol = () => hasColumn("task_content_format", "checklist");
const jobCol = () => hasColumn("task_content_format", "schedule_job");
const asCol = () => hasColumn("task_content_format", "schedule_as");
const select = async () => SELECT + ((await schedCol()) ? ", to_scheduling" : "") + ((await goalCol()) ? ", counts_in_goal" : "") + ((await parentCol()) ? ", parent_id" : "")
  + ((await selfCol()) ? ", self_close" : "") + ((await checkCol()) ? ", checklist" : "") + ((await jobCol()) ? ", schedule_job" : "")
  + ((await asCol()) ? ", schedule_as" : "");
const NEEDS_PARENT = "Sub-types need a database update first — ask whoever runs the database to apply 20261114120000_type_parent.";

// Can this type go under that main type? Null when it can, else what to say.
// The main type: this workspace's, still in use, in the same category, and not
// a sub-type itself; and a type with sub-types of its own can't go under one.
async function parentError(db, orgId, parentId, category, selfId = null) {
  if (!parentId) return null;
  if (parentId === selfId) return "A type can't go under itself.";
  const { rows } = await db.query("select name, category, parent_id, active from task_content_format where id = $1 and org_id = $2", [parentId, orgId]);
  const p = rows[0];
  if (!p || !p.active) return "That main type wasn't found.";
  if (p.parent_id) return `${p.name} is a sub-type itself — put it under ${p.name}'s main type instead.`;
  if (category && p.category !== category) return `A sub-type is in the same category as its main type, and ${p.name} isn't.`;
  if (selfId) {
    const { rowCount } = await db.query("select 1 from task_content_format where parent_id = $1 and active", [selfId]);
    if (rowCount) return "This type has sub-types of its own, so it can't go under another type.";
  }
  return null;
}

// Changes to who sits under whom, one at a time per workspace, each checked and
// written in one transaction: two at once (A under B while B goes under A) can't
// make a loop or a second level, and a main type's move to another category
// happens whole or not at all.
async function treeTx(orgId, fn) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtext('type-tree:' || $1::text))", [orgId]);
    const out = await fn(client);
    await client.query("commit");
    return out;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
const CATEGORIES = ["social", "ad", "service", "project"];

// Org-wide, like editors — every channel picks from the same list.
contentFormatsRouter.get("/content-formats", async (req, res, next) => {
  try {
    // hours: its usual time (the team-wide time rule), shown on the New task sheet's type chips
    const { rows } = await pool.query(
      `select ${await select()},
              (select r.hours::float from task_time_rule r where r.org_id = $1 and r.content_format_id = task_content_format.id and r.editor_id is null limit 1) as hours,
              -- how many people have a goal for it this month (Settings › Tasks & time: "In 3 people's goals")
              (select count(distinct g.editor_id)::int from editor_goal g
                where g.content_format_id = task_content_format.id and g.jc > 0
                  and g.period_month = date_trunc('month', now() at time zone 'Asia/Kolkata')::date) as goal_people
         from task_content_format where org_id = $1 and active order by sort_order, name`,
      [req.orgId],
    );
    res.json({ contentFormats: rows });
  } catch (err) {
    next(err);
  }
});

contentFormatsRouter.post("/content-formats", requirePermission("task_settings"), async (req, res, next) => {
  const parsed = Schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Give the format a name." });
  const category = parsed.data.category;
  if (!CATEGORIES.includes(category)) {
    return res.status(400).json({ error: "Pick a category (Social, Ads, Service or Project) for this content type." });
  }
  try {
    if (parsed.data.points != null && Number(parsed.data.points) !== 1 && !(await isSuperHere(req))) {
      return res.status(403).json({ error: POINTS_SUPER_ONLY });
    }
    const parentId = parsed.data.parent_id ?? null;
    if (parentId && !(await parentCol())) return res.status(409).json({ error: NEEDS_PARENT });
    // a new Social or Ads type goes on unless it's unticked (most of that work is posted or run)
    const sched = await schedCol();
    const cols = await select();
    const add = async (db) => {
      const why = await parentError(db, req.orgId, parentId, category);
      if (why) return { why };
      // Sort order is per category, so each list numbers from 1 independently.
      const { rows: maxRow } = await db.query(
        "select coalesce(max(sort_order), 0) + 1 as n from task_content_format where org_id = $1 and category = $2",
        [req.orgId, category],
      );
      const { rows } = await db.query(
        `insert into task_content_format
           (org_id, name, icon, sort_order, category, metric_tier, points, duration_days, metrics_description${sched ? ", to_scheduling" : ""}${parentId ? ", parent_id" : ""})
         values ($1, $2, $3, $4, $5, $6, coalesce($7, 1), $8, $9${sched ? ", $10" : ""}${parentId ? `, $${sched ? 11 : 10}` : ""}) returning ${cols}`,
        [req.orgId, parsed.data.name, parsed.data.icon || "🔧", maxRow[0].n, category,
         parsed.data.metric_tier ?? null, parsed.data.points ?? null,
         parsed.data.duration_days ?? null, parsed.data.metrics_description ?? null,
         ...(sched ? [parsed.data.to_scheduling ?? (category === "social" || category === "ad")] : []),
         ...(parentId ? [parentId] : [])],
      );
      return { row: rows[0] };
    };
    const out = parentId ? await treeTx(req.orgId, add) : await add(pool);
    if (out.why) return res.status(400).json({ error: out.why });
    res.status(201).json({ contentFormat: out.row });
  } catch (err) {
    if (err.code === "23505") return res.status(409).json({ error: "That format already exists." });
    next(err);
  }
});

contentFormatsRouter.patch("/content-formats/:id", requirePermission("task_settings"), async (req, res, next) => {
  const parsed = Schema.partial().safeParse(req.body);
  if (!parsed.success) {
    const onList = parsed.error.issues.some((i) => i.path[0] === "checklist");
    return res.status(400).json({ error: onList ? `A checklist has up to ${CHECKLIST_MAX} items, each up to ${CHECKLIST_ITEM_MAX} characters.` : "Invalid update." });
  }
  const sets = [];
  const vals = [];
  if (parsed.data.name !== undefined) { vals.push(parsed.data.name); sets.push(`name = $${vals.length}`); }
  if (parsed.data.icon !== undefined) { vals.push(parsed.data.icon); sets.push(`icon = $${vals.length}`); }
  if (parsed.data.category !== undefined) { vals.push(parsed.data.category); sets.push(`category = $${vals.length}`); }
  if (parsed.data.points !== undefined) { vals.push(parsed.data.points); sets.push(`points = $${vals.length}`); }
  if (parsed.data.metric_tier !== undefined) { vals.push(parsed.data.metric_tier); sets.push(`metric_tier = $${vals.length}`); }
  if (parsed.data.duration_days !== undefined) { vals.push(parsed.data.duration_days); sets.push(`duration_days = $${vals.length}`); }
  if (parsed.data.metrics_description !== undefined) { vals.push(parsed.data.metrics_description); sets.push(`metrics_description = $${vals.length}`); }
  if (parsed.data.review_link_required !== undefined) { vals.push(parsed.data.review_link_required); sets.push(`review_link_required = $${vals.length}`); }
  if (parsed.data.counts_in_goal !== undefined) {
    if (!(await goalCol())) return res.status(409).json({ error: "The Goal switch needs a database update first — ask whoever runs the database to apply 20261110120000_type_counts_in_goal." });
    vals.push(parsed.data.counts_in_goal); sets.push(`counts_in_goal = $${vals.length}`);
  }
  if (parsed.data.self_close !== undefined) {
    if (!(await selfCol())) return res.status(409).json({ error: "Self close needs a database update first — ask whoever runs the database to apply 20261116120000_type_self_close." });
    vals.push(parsed.data.self_close); sets.push(`self_close = $${vals.length}`);
  }
  if (parsed.data.schedule_job !== undefined) {
    if (!(await jobCol())) return res.status(409).json({ error: "Choosing which types count as Schedule jobs needs a database update first — ask whoever runs the database to apply 20261118120000_type_schedule_job." });
    vals.push(parsed.data.schedule_job); sets.push(`schedule_job = $${vals.length}`);
  }
  const asIn = parsed.data.schedule_as;
  if (asIn !== undefined) {
    if (!(await asCol())) return res.status(409).json({ error: "Choosing what a type's scheduling counts as needs a database update first — ask whoever runs the database to apply 20261118130000_type_schedule_as." });
    if (asIn) {
      // a type of this workspace, in use, not itself, and not a heading (its sub-types take the jobs)
      if (asIn === req.params.id) return res.status(400).json({ error: "A type's scheduling can't count as itself." });
      const { rows: [to] } = await pool.query("select name from task_content_format where id = $1 and org_id = $2 and active", [asIn, req.orgId]);
      if (!to) return res.status(400).json({ error: "That schedule type wasn't found." });
      const heading = (await headingTypes(req.orgId, [asIn])).get(asIn);
      if (heading) return res.status(400).json({ error: `${to.name} has sub-types, so it's only a heading. Pick one of them.` });
    }
    vals.push(asIn); sets.push(`schedule_as = $${vals.length}`);
  }
  if (parsed.data.checklist !== undefined) {
    if (!(await checkCol())) return res.status(409).json({ error: NEEDS_CHECKLIST });
    vals.push(JSON.stringify(cleanChecklist(parsed.data.checklist))); sets.push(`checklist = $${vals.length}::jsonb`);
  }
  const parentIn = parsed.data.parent_id;
  if (parentIn !== undefined) {
    if (!(await parentCol())) return res.status(409).json({ error: NEEDS_PARENT });
    vals.push(parentIn); sets.push(`parent_id = $${vals.length}`);
  }
  // who sits under whom may change: checked and written together (treeTx)
  const tree = (parentIn !== undefined || parsed.data.category !== undefined) && (await parentCol());
  const tick = parsed.data.to_scheduling;
  if (tick !== undefined) {
    if (!(await schedCol())) return res.status(409).json({ error: "Scheduling needs a database update first — ask whoever runs the database to apply 20261104120000_task_scheduling." });
    vals.push(tick); sets.push(`to_scheduling = $${vals.length}`);
  }
  if (!sets.length) return res.status(400).json({ error: "Nothing to update." });
  vals.push(req.params.id, req.orgId);
  try {
    // a main type with sub-types keeps only its name, icon and category (../type-tree.js)
    if (["points", "metric_tier", "duration_days", "review_link_required", "counts_in_goal", "to_scheduling", "self_close", "checklist", "schedule_job", "schedule_as"].some((k) => parsed.data[k] !== undefined)) {
      const heading = (await headingTypes(req.orgId, [req.params.id])).get(req.params.id);
      if (heading) return res.status(400).json({ error: headingFieldError(heading) });
    }
    if (parsed.data.points !== undefined) {
      const { rows: cur } = await pool.query("select points from task_content_format where id = $1 and org_id = $2", [req.params.id, req.orgId]);
      if (cur[0] && Number(cur[0].points) !== Number(parsed.data.points) && !(await isSuperHere(req))) {
        return res.status(403).json({ error: POINTS_SUPER_ONLY });
      }
    }
    const { rows: was } = tick !== undefined
      ? await pool.query("select to_scheduling from task_content_format where id = $1 and org_id = $2", [req.params.id, req.orgId]) : { rows: [] };
    const cols = await select();
    const write = async (db) => {
      if (parentIn !== undefined) {
        const { rows: me } = await db.query("select category from task_content_format where id = $1 and org_id = $2", [req.params.id, req.orgId]);
        if (!me.length) return { status: 404, error: "Format not found." };
        const why = await parentError(db, req.orgId, parentIn, parsed.data.category ?? me[0].category, req.params.id);
        if (why) return { status: 400, error: why };
      }
      const { rows } = await db.query(
        `update task_content_format set ${sets.join(", ")}
         where id = $${vals.length - 1} and org_id = $${vals.length} returning ${cols}`,
        vals,
      );
      if (!rows.length) return { status: 404, error: "Format not found." };
      // A main type moved to another category takes its sub-types with it; a
      // sub-type moved away from its main type's category leaves it.
      if (tree && parsed.data.category !== undefined) {
        await db.query("update task_content_format set category = $1 where parent_id = $2 and org_id = $3", [parsed.data.category, req.params.id, req.orgId]);
        const { rows: left } = await db.query(
          `update task_content_format c set parent_id = null from task_content_format p
            where c.id = $1 and c.org_id = $2 and p.id = c.parent_id and p.category is distinct from c.category returning c.id`,
          [req.params.id, req.orgId],
        );
        if (left.length) rows[0].parent_id = null;
      }
      return { row: rows[0] };
    };
    const out = tree ? await treeTx(req.orgId, write) : await write(pool);
    if (out.error) return res.status(out.status).json({ error: out.error });
    // the Scheduling and Ad uploads lists follow the tick: how many tasks came in or went out
    const moved = was[0] && was[0].to_scheduling !== tick
      ? (await followTypeTick(req.orgId, req.params.id, tick)) + (await followAdTypeTick(req.orgId, req.params.id, tick)) : 0;
    res.json({ contentFormat: out.row, ...(tick !== undefined ? { schedulingMoved: moved } : {}) });
  } catch (err) {
    if (err.code === "23505") return res.status(409).json({ error: "That format already exists." });
    next(err);
  }
});

// Soft-delete — tasks and rules already using it keep displaying correctly
// (name/icon still resolve); it just stops being offered for new ones.
// Merge a main type's sub-types into it (Settings › Tasks & time › Ads teams): for
// sub-types that only said the brand (VSL Ad, MHS Ad, LLW Ad under OG Ad Video)
// when the Ads team already says it. Their tasks move to the main type (each keeps
// its Ads team), people's goals and the brand goals add up on it (a goal's frozen
// points per job averaged by jobs, so nobody's goal points change), it takes the
// busiest sub-type's points, time and settings, and the sub-types are switched off
// (removed from the lists; history kept). The Super Admin's: it moves tasks and goals.
//   POST /content-formats/:id/merge-subtypes   { dryRun? } → what moves (and, not a dry run, does it)
contentFormatsRouter.post("/content-formats/:id/merge-subtypes", requirePermission("task_settings"), async (req, res, next) => {
  if (!z.string().uuid().safeParse(req.params.id).success) return res.status(404).json({ error: "Type not found." });
  const dryRun = req.body?.dryRun === true;
  try {
    if (!(await parentCol())) return res.status(409).json({ error: "Sub-types need a database update first." });
    if (!(await isSuperHere(req))) return res.status(403).json({ error: "Only a Super Admin can merge task types: it moves tasks and goals." });
    const withBrand = await hasColumn("brand_goal", "jobs");
    const pts = (await hasColumn("editor_goal", "points")) ? "points" : null;
    const cols = [];
    for (const c of ["counts_in_goal", "review_link_required", "to_scheduling", "self_close", "checklist", "metric_tier", "schedule_job"]) {
      if (await hasColumn("task_content_format", c)) cols.push(c);
    }
    const withScheduleAs = await hasColumn("task_content_format", "schedule_as");
    const out = await treeTx(req.orgId, async (db) => {
      const { rows: [main] } = await db.query(
        "select id, name, points::float as points from task_content_format where id = $1 and org_id = $2 and active and parent_id is null",
        [req.params.id, req.orgId],
      );
      if (!main) return { status: 404, error: "That main type wasn't found." };
      const { rows: subs } = await db.query(
        `select f.id, f.name, f.points::float as points, (select count(*)::int from task t where t.content_format_id = f.id) as tasks
           from task_content_format f where f.parent_id = $1 and f.org_id = $2 and f.active order by tasks desc, f.name`,
        [main.id, req.orgId],
      );
      if (!subs.length) return { status: 400, error: `${main.name} has no sub-types to merge.` };
      const ids = subs.map((s) => s.id);
      const goals = await db.query("select count(*)::int as n, count(distinct editor_id)::int as people from editor_goal where content_format_id = any($1::uuid[]) and jc > 0", [ids]);
      const brand = withBrand ? await db.query("select count(*)::int as n from brand_goal where content_format_id = any($1::uuid[])", [ids]) : { rows: [{ n: 0 }] };
      const rule = await db.query("select hours::float as hours from task_time_rule where content_format_id = $1 and editor_id is null", [subs[0].id]);
      const plan = {
        main: main.name, subTypes: subs.map((s) => ({ name: s.name, tasks: s.tasks })),
        tasks: subs.reduce((n, s) => n + s.tasks, 0), goals: goals.rows[0].n, people: goals.rows[0].people, brandGoals: brand.rows[0].n,
        // the busiest sub-type's points and time become the main type's
        takesFrom: subs[0].name, points: subs[0].points, hours: rule.rows[0]?.hours ?? null,
      };
      if (dryRun) return { plan };
      await db.query("update task set content_format_id = $1 where content_format_id = any($2::uuid[]) and org_id = $3", [main.id, ids, req.orgId]);
      // people's goals: added up per person and month; points per job averaged by jobs
      const ptsIns = pts ? ", sum(jc * coalesce(points, $3)) / nullif(sum(jc), 0)" : "";
      const ptsSet = pts
        ? `points = case when editor_goal.jc + excluded.jc = 0 then coalesce(excluded.points, editor_goal.points)
             else (editor_goal.jc * coalesce(editor_goal.points, $3) + excluded.jc * coalesce(excluded.points, $3)) / (editor_goal.jc + excluded.jc) end,`
        : "";
      await db.query(
        `insert into editor_goal (org_id, editor_id, content_format_id, period_month, jc, jph${pts ? ", points" : ""})
         select org_id, editor_id, $1, period_month, sum(jc)::int, max(jph)${ptsIns}
           from editor_goal where content_format_id = any($2::uuid[]) group by org_id, editor_id, period_month
         on conflict (org_id, editor_id, content_format_id, period_month) do update set
           ${ptsSet}
           jph = case when editor_goal.jc = 0 then excluded.jph else editor_goal.jph end,
           jc = editor_goal.jc + excluded.jc, updated_at = now()`,
        pts ? [main.id, ids, plan.points] : [main.id, ids],
      );
      await db.query("delete from editor_goal where content_format_id = any($1::uuid[])", [ids]);
      if (withBrand) {
        await db.query(
          `insert into brand_goal (org_id, period_month, content_format_id, channel_id, ad_team_id, jobs)
           select org_id, period_month, $1, channel_id, ad_team_id, sum(jobs)::int from brand_goal
            where content_format_id = any($2::uuid[]) group by org_id, period_month, channel_id, ad_team_id
           on conflict (org_id, period_month, content_format_id, (coalesce(channel_id, ad_team_id))) do update set jobs = brand_goal.jobs + excluded.jobs`,
          [main.id, ids],
        );
        await db.query("delete from brand_goal where content_format_id = any($1::uuid[])", [ids]);
      }
      // the main type takes the busiest sub-type's points, time and settings (it was only a heading)
      await db.query(
        `update task_content_format m set points = s.points${cols.map((c) => `, ${c} = s.${c}`).join("")}
           from task_content_format s where m.id = $1 and s.id = $2`,
        [main.id, subs[0].id],
      );
      if (plan.hours != null) {
        const { rowCount } = await db.query("update task_time_rule set hours = $2, updated_at = now() where content_format_id = $1 and editor_id is null", [main.id, plan.hours]);
        if (!rowCount) await db.query("insert into task_time_rule (org_id, content_format_id, hours) values ($1, $2, $3)", [req.orgId, main.id, plan.hours]);
      }
      if (withScheduleAs) await db.query("update task_content_format set schedule_as = $1 where schedule_as = any($2::uuid[])", [main.id, ids]);
      await db.query("update task_content_format set active = false, parent_id = null where id = any($1::uuid[])", [ids]);
      await logActivity({
        orgId: req.orgId, actorId: req.user.sub, verb: "types_merged", entityType: "content_format", entityId: main.id,
        summary: `Merged ${subs.map((s) => s.name).join(", ")} into ${main.name}`, meta: plan,
      }, db);
      return { plan, done: true };
    });
    if (out.error) return res.status(out.status).json({ error: out.error });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

contentFormatsRouter.delete("/content-formats/:id", requirePermission("task_settings"), async (req, res, next) => {
  try {
    const tree = await parentCol();
    const remove = async (db) => {
      const { rowCount } = await db.query(
        "update task_content_format set active = false where id = $1 and org_id = $2",
        [req.params.id, req.orgId],
      );
      // its sub-types stay, on their own
      if (rowCount && tree) await db.query("update task_content_format set parent_id = null where parent_id = $1 and org_id = $2", [req.params.id, req.orgId]);
      return rowCount;
    };
    if (!(tree ? await treeTx(req.orgId, remove) : await remove(pool))) return res.status(404).json({ error: "Format not found." });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});
