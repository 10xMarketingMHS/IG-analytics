import { Router } from "express";
import { z } from "zod";
import { pool } from "../db.js";
import { requirePermission } from "../permissions.js";
import { hasColumn } from "../schema-flags.js";
import { logActivity } from "../activity.js";
import { headingError, headingTypes, notHeadingSql } from "../type-tree.js";
import { jobCount } from "../job-count.js";
import { scheduleLinks } from "../scheduling.js";

// Goals › Brand goals: how many jobs of each task type a brand needs in a month
// (Doctor Farmer 30 Reels, My Health School 30 Reels), and for Ads each Ads team
// (Ad tasks are made for a team). Beside them, what's been done there this month,
// and how much of each type the team's goals give out (Set goals shows the same:
// "Brands need 60 · 45 given · 15 to give"). They don't change anyone's score.
// Admins and the goal editors (edit_goals), like Set goals.
//   GET  /brand-goals?month=YYYY-MM-01
//   PUT  /brand-goals        { month, goals: [{ contentFormatId, channelId | adTeamId, jobs | null }] }
//   POST /brand-goals/copy   { month }  — last month's into this one, where this one has none yet
// 20261111120000_brand_goal
export const brandGoalsRouter = Router();

const NEEDS_DB = "Brand goals need a database update first — ask whoever runs the database to apply 20261111120000_brand_goal.";
export const brandGoalsReady = () => hasColumn("brand_goal", "jobs");

// "2026-10" or "2026-10-14" → "2026-10-01"
function monthStart(v) {
  const m = /^(\d{4})-(\d{2})/.exec(String(v ?? ""));
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return null;
  return `${m[1]}-${m[2]}-01`;
}
const prevMonth = (first) => {
  const [y, m] = first.split("-").map(Number);
  return m === 1 ? `${y - 1}-12-01` : `${y}-${String(m - 1).padStart(2, "0")}-01`;
};
const IST_MONTH = (col) => `${col} >= ($2::date)::timestamp at time zone 'Asia/Kolkata'
  and ${col} < ($2::date + interval '1 month')::timestamp at time zone 'Asia/Kolkata'`;
// the types tracked in goals (Settings › Tasks & time › Goal)
const GOAL_TYPE = "active and category in ('social', 'ad', 'service', 'project') and coalesce((to_jsonb(task_content_format)->>'counts_in_goal')::boolean, true)";

// What the team's goals give out, per type (Set goals) — not counting anyone
// exempt from task scoring (Team › Roster › Task score), who isn't given goals.
const GIVEN_SQL = `select g.content_format_id as id, sum(g.jc)::int as n
     from editor_goal g join editor e on e.id = g.editor_id
    where g.org_id = $1 and g.period_month = $2 and g.jc > 0 and e.active
      and coalesce((to_jsonb(e)->>'in_task_score')::boolean, true)
    group by g.content_format_id`;

// The schedule types' needs (Settings › Tasks & time › Scheduling): each needs
// what the Social types that count as it need — Reels schedule what the brands
// need of Reels, brand by brand. A linked type with no brand goal this month
// counts what its editors are given in Set goals instead (in the total only:
// that has no brand). { [scheduleTypeId]: { need, byPlace, from: [{ id, name, n, given }] } }
export async function scheduleNeeds(orgId, month) {
  const links = await scheduleLinks(orgId);
  if (!links.length) return {};
  // a main type's goals from before its sub-types (Carousel's, now Video Carousel's)
  // count toward what its sub-types count as: that work is still to be scheduled
  if (await hasColumn("task_content_format", "parent_id")) {
    const { rows: mains } = await pool.query(
      `select distinct on (p.id) p.id, p.name, s.id as sub from task_content_format s join task_content_format p on p.id = s.parent_id
        where s.id = any($1::uuid[]) and p.active order by p.id, s.sort_order, s.name`,
      [links.map((l) => l.id)],
    );
    for (const m of mains) links.push({ id: m.id, name: m.name, target: links.find((l) => l.id === m.sub).target, main: true });
  }
  const ids = links.map((l) => l.id);
  const [goals, given] = await Promise.all([
    (await brandGoalsReady()) ? pool.query(
      `select content_format_id as id, channel_id as place, sum(jobs)::int as n from brand_goal
        where org_id = $1 and period_month = $2 and content_format_id = any($3::uuid[]) and channel_id is not null group by 1, 2`,
      [orgId, month, ids],
    ) : { rows: [] },
    pool.query(GIVEN_SQL, [orgId, month]),
  ]);
  const givenOf = new Map(given.rows.map((g) => [g.id, g.n]));
  const out = {};
  for (const l of links) {
    const o = (out[l.target] ??= { need: 0, byPlace: {}, from: [] });
    const mine = goals.rows.filter((r) => r.id === l.id);
    if (mine.length) {
      const n = mine.reduce((s, r) => s + r.n, 0);
      for (const r of mine) o.byPlace[r.place] = (o.byPlace[r.place] ?? 0) + r.n;
      o.need += n;
      o.from.push({ id: l.id, name: l.name, n, given: false });
    } else {
      const n = givenOf.get(l.id) ?? 0;
      o.need += n;
      // a main type with nothing of its own from before isn't named
      if (n > 0 || !l.main) o.from.push({ id: l.id, name: l.name, n, given: n > 0 });
    }
  }
  return out;
}

// What each place asks for this month, type by type: its own Brand goals, and a schedule
// type wherever the types that count as it are asked for (scheduleNeeds). Set goals shows
// someone only their channels' Social, Ads and schedule types (Pods says which channels),
// and marks red a goal past what they need.
//   → { byPlace: { "c:<channelId>" | "a:<adTeamId>": { [typeId]: jobs } }, scheduleTypes: [typeId] }
//     null when no brand has goals this month (then nothing is narrowed)
export async function typesByPlace(orgId, month) {
  if (!(await brandGoalsReady())) return null;
  const [{ rows }, derived] = await Promise.all([
    pool.query("select content_format_id as id, channel_id, ad_team_id, jobs from brand_goal where org_id = $1 and period_month = $2 and jobs > 0", [orgId, month]),
    scheduleNeeds(orgId, month),
  ]);
  if (!rows.length) return null;
  const byPlace = {};
  const add = (place, id, n) => { const o = (byPlace[place] ??= {}); o[id] = (o[id] ?? 0) + n; };
  for (const r of rows) add(r.channel_id ? `c:${r.channel_id}` : `a:${r.ad_team_id}`, r.id, Number(r.jobs));
  for (const [id, d] of Object.entries(derived)) {
    for (const [place, n] of Object.entries(d.byPlace)) if (n > 0) add(`c:${place}`, id, n);
  }
  return { byPlace, scheduleTypes: Object.keys(derived) };
}

// Each brand's goals per type: { [contentFormatId]: jobs } summed (for Set goals);
// a schedule type's is what the types counting as it need (scheduleNeeds)
export async function brandNeedByType(orgId, month) {
  const derived = await scheduleNeeds(orgId, month);
  const own = !(await brandGoalsReady()) ? [] : (await pool.query(
    "select content_format_id as id, sum(jobs)::int as n from brand_goal where org_id = $1 and period_month = $2 group by content_format_id",
    [orgId, month],
  )).rows;
  return { ...Object.fromEntries(own.map((r) => [r.id, r.n])), ...Object.fromEntries(Object.entries(derived).map(([id, d]) => [id, d.need])) };
}

// Which brands and ad teams ask for each type this month, by name, for Set goals' line
// on someone in no pod ("Doctor Farmer and My Health School need 60"): { [typeId]: [names] },
// brands as Brand goals lists them, then the ad teams. A schedule type's are the brands whose
// types count as it; left out when part of its need has no brand (what its editors are given
// in Set goals), so that line still says "Brands need".
export async function brandNamesByType(orgId, month) {
  if (!(await brandGoalsReady())) return {};
  const [{ rows }, { rows: brands }, { rows: teams }, derived] = await Promise.all([
    pool.query("select content_format_id as id, channel_id, ad_team_id from brand_goal where org_id = $1 and period_month = $2 and jobs > 0", [orgId, month]),
    pool.query("select id, name from workspace where org_id = $1 order by created_at", [orgId]),
    pool.query("select id, name from ad_team where org_id = $1 order by sort_order, name", [orgId]),
    scheduleNeeds(orgId, month),
  ]);
  const order = [
    ...brands.map((b) => [b.id, b.name]),
    ...teams.map((t) => [t.id, /\bads$/i.test(String(t.name).trim()) ? t.name : `${t.name} (Ads)`]),
  ];
  const placesOf = {};
  for (const r of rows) (placesOf[r.id] ??= new Set()).add(r.channel_id ?? r.ad_team_id);
  for (const [id, d] of Object.entries(derived)) {
    if (d.from.some((f) => f.given)) delete placesOf[id];
    else placesOf[id] = new Set(Object.entries(d.byPlace).filter(([, n]) => n > 0).map(([p]) => p));
  }
  const out = {};
  for (const [id, set] of Object.entries(placesOf)) {
    const names = order.filter(([p]) => set.has(p)).map(([, name]) => name);
    if (names.length) out[id] = names;
  }
  return out;
}

brandGoalsRouter.get("/brand-goals", requirePermission("edit_goals"), async (req, res, next) => {
  const month = monthStart(req.query.month);
  if (!month) return res.status(400).json({ error: "That month couldn't be read." });
  try {
    if (!(await brandGoalsReady())) return res.json({ ready: false, month, error: NEEDS_DB });
    const teamsOn = await hasColumn("ad_team", "active");
    const [types, brands, teams, goals, done, given] = await Promise.all([
      pool.query(`select id, name, icon, category from task_content_format where org_id = $1 and ${GOAL_TYPE} order by category, sort_order, name`, [req.orgId]),
      pool.query("select id, name from workspace where org_id = $1 order by created_at", [req.orgId]),
      teamsOn ? pool.query("select id, name, lead_name as \"leadName\" from ad_team where org_id = $1 and active order by sort_order, name", [req.orgId]) : { rows: [] },
      pool.query(
        `select content_format_id as "contentFormatId", channel_id as "channelId", ad_team_id as "adTeamId", jobs
           from brand_goal where org_id = $1 and period_month = $2`,
        [req.orgId, month],
      ),
      // done this month (India time): Ads by their team, everything else by its brand
      pool.query(
        `select t.content_format_id as "contentFormatId",
                case when t.task_type = 'ad' then null else t.channel_id end as "channelId",
                case when t.task_type = 'ad' then (to_jsonb(t)->>'ad_team_id')::uuid end as "adTeamId",
                -- bulk work counts its jobs on its own brand; its own-brand pieces (meta.pieceOf) are in that count
                sum(case when t.meta ? 'pieceOf' then 0 else ${jobCount("t")} end)::int as n
           from task t
          where t.org_id = $1 and t.status = 'done' and t.content_format_id is not null and ${IST_MONTH("t.completed_at")}
          group by 1, 2, 3`,
        [req.orgId, month],
      ),
      // what the team's goals give out, per type (Set goals)
      pool.query(GIVEN_SQL, [req.orgId, month]),
    ]);
    // the schedule types' needs follow the types that count as them; theirs aren't typed in
    const derived = await scheduleNeeds(req.orgId, month);
    res.json({
      ready: true, month, prevMonth: prevMonth(month),
      types: types.rows, brands: brands.rows, teams: teams.rows,
      goals: goals.rows.filter((g) => !derived[g.contentFormatId]),
      done: done.rows.filter((d) => d.channelId || d.adTeamId),
      given: Object.fromEntries(given.rows.map((g) => [g.id, g.n])),
      derived,
    });
  } catch (err) {
    next(err);
  }
});

const SaveSchema = z.object({
  month: z.string(),
  goals: z.array(z.object({
    contentFormatId: z.string().uuid(),
    channelId: z.string().uuid().nullable().optional(),
    adTeamId: z.string().uuid().nullable().optional(),
    jobs: z.number().int().min(0).max(100000).nullable(),
  })).max(2000),
});

brandGoalsRouter.put("/brand-goals", requirePermission("edit_goals"), async (req, res, next) => {
  const parsed = SaveSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Each brand goal is a whole number of jobs." });
  const month = monthStart(parsed.data.month);
  if (!month) return res.status(400).json({ error: "That month couldn't be read." });
  const cells = parsed.data.goals;
  const client = await pool.connect();
  try {
    if (!(await brandGoalsReady())) return res.status(409).json({ error: NEEDS_DB });
    // every type, brand and team must be this organisation's; Ads go on a team, the rest on a brand
    const typeIds = [...new Set(cells.map((c) => c.contentFormatId))];
    const [types, brands, teams] = await Promise.all([
      pool.query(`select id, category from task_content_format where org_id = $1 and id = any($2::uuid[]) and ${GOAL_TYPE}`, [req.orgId, typeIds]),
      pool.query("select id from workspace where org_id = $1", [req.orgId]),
      (await hasColumn("ad_team", "active")) ? pool.query("select id from ad_team where org_id = $1", [req.orgId]) : { rows: [] },
    ]);
    const kind = new Map(types.rows.map((t) => [t.id, t.category]));
    const brandIds = new Set(brands.rows.map((b) => b.id)), teamIds = new Set(teams.rows.map((t) => t.id));
    const derived = await scheduleNeeds(req.orgId, month);
    for (const c of cells) {
      const cat = kind.get(c.contentFormatId);
      if (!cat) return res.status(400).json({ error: "That task type isn't one tracked in goals." });
      if (derived[c.contentFormatId] && c.jobs != null) {
        return res.status(400).json({ error: "A schedule type's need follows the types that count as it (Settings › Tasks & time › Scheduling), so it isn't typed in." });
      }
      if (cat === "ad" ? !(c.adTeamId && teamIds.has(c.adTeamId) && !c.channelId) : !(c.channelId && brandIds.has(c.channelId) && !c.adTeamId)) {
        return res.status(400).json({ error: cat === "ad" ? "Ads goals go on an ad brand." : "That goal needs one of your brands." });
      }
    }
    // a heading takes no new goal (../type-tree.js)
    const headings = await headingTypes(req.orgId, typeIds);
    if (headings.size) {
      const { rows: had } = await pool.query(
        "select content_format_id, coalesce(channel_id, ad_team_id) as place, jobs from brand_goal where org_id = $1 and period_month = $2 and content_format_id = any($3::uuid[])",
        [req.orgId, month, [...headings.keys()]],
      );
      const was = new Map(had.map((r) => [`${r.content_format_id}:${r.place}`, r.jobs]));
      const up = cells.find((c) => c.jobs != null && headings.has(c.contentFormatId) && c.jobs > (was.get(`${c.contentFormatId}:${c.adTeamId ?? c.channelId}`) ?? -1));
      if (up) return res.status(400).json({ error: headingError(headings.get(up.contentFormatId)) });
    }
    await client.query("begin");
    let saved = 0;
    for (const c of cells) {
      const where = c.adTeamId ? "ad_team_id = $4" : "channel_id = $4";
      if (c.jobs == null) {
        await client.query(
          `delete from brand_goal where org_id = $1 and period_month = $2 and content_format_id = $3 and ${where}`,
          [req.orgId, month, c.contentFormatId, c.adTeamId ?? c.channelId],
        );
      } else {
        await client.query(
          `insert into brand_goal (org_id, period_month, content_format_id, channel_id, ad_team_id, jobs, updated_by)
           values ($1, $2, $3, $4, $5, $6, $7)
           on conflict (org_id, period_month, content_format_id, (coalesce(channel_id, ad_team_id)))
           do update set jobs = excluded.jobs, updated_by = excluded.updated_by, updated_at = now()`,
          [req.orgId, month, c.contentFormatId, c.adTeamId ? null : c.channelId, c.adTeamId ?? null, c.jobs, req.user.sub],
        );
      }
      saved++;
    }
    await client.query("commit");
    await logActivity({
      orgId: req.orgId, actorId: req.user.sub, verb: "brand_goals_saved", entityType: "brand_goal",
      summary: `Saved brand goals for ${month.slice(0, 7)}`, meta: { month, cells: saved },
    });
    res.json({ ok: true, saved });
  } catch (err) {
    await client.query("rollback").catch(() => {});
    next(err);
  } finally {
    client.release();
  }
});

brandGoalsRouter.post("/brand-goals/copy", requirePermission("edit_goals"), async (req, res, next) => {
  const month = monthStart(req.body?.month);
  if (!month) return res.status(400).json({ error: "That month couldn't be read." });
  try {
    if (!(await brandGoalsReady())) return res.status(409).json({ error: NEEDS_DB });
    // last month's goals, for the types still tracked (and not only a heading now) and the teams still active; this month's own stay
    const notHeading = await notHeadingSql("f");
    const { rowCount } = await pool.query(
      `insert into brand_goal (org_id, period_month, content_format_id, channel_id, ad_team_id, jobs, updated_by)
       select b.org_id, $2::date, b.content_format_id, b.channel_id, b.ad_team_id, b.jobs, $4
         from brand_goal b join task_content_format f on f.id = b.content_format_id
        where b.org_id = $1 and b.period_month = $3::date
          and f.active and f.category in ('social', 'ad', 'service', 'project') and coalesce((to_jsonb(f)->>'counts_in_goal')::boolean, true)${notHeading}
          and (b.ad_team_id is null or exists (select 1 from ad_team a where a.id = b.ad_team_id and a.active))
       on conflict (org_id, period_month, content_format_id, (coalesce(channel_id, ad_team_id))) do nothing`,
      [req.orgId, month, prevMonth(month), req.user.sub],
    );
    res.json({ ok: true, copied: rowCount });
  } catch (err) {
    next(err);
  }
});
