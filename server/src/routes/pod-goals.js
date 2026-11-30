import { Router } from "express";
import { z } from "zod";
import { pool } from "../db.js";
import { hasColumn } from "../schema-flags.js";
import { requirePermission } from "../permissions.js";
import { logActivity } from "../activity.js";
import { jobCount } from "../job-count.js";
import { summarize, resultsReady } from "../ad-results.js";
import { uploadsReady } from "../ad-uploads.js";
import { followerTotals, teamReviews } from "./lead-goals.js";
import { adRowsIn } from "./ads-performance.js";
import { madeKinds } from "../pod-model.js";

// Goals › Pod goals: each pod's results for the month (its pod goals) beside the
// effort that makes them — Pods (routes/pods.js) joined to Goals. A pod goal is
// Followers, Leads, Conversions, cost per lead, ROAS, hook or hold rate, or a
// count typed in, with a target, looked at in the Tactical meetings: Review 1
// (1–15) and Review 2 (16–month end).
//   followers: the new followers of the pod's own channels (Lead goals' count)
//   leads, conversions, cpl, roas, hook, hold: the pod's Ads teams' ads in
//     those days, added up as Ads performance does (adRowsIn, summarize)
//   count: typed in at each review; it can carry a value (₹ each), for revenue
// Beside them: each person in the pod and how their own goals stand in each
// review (Team goals' rule), and how far the pod's channels are on their brand
// goals (jobs done of jobs needed). Nothing here changes anyone's score.
// The goal editors (edit_goals) set them for every pod; a pod's lead (Pods: the
// Pod lead role) types in its numbers; everyone else in the pod sees them.
//   GET  /pod-goals?month=YYYY-MM
//   PUT  /pod-goals        { month, podId, goals: [{ id?, name, kind, target, value?, r1Actual?, r2Actual? }] }
//   POST /pod-goals/copy   { month, podId } — last month's goals of the pod with the same name, without the numbers
export const podGoalsRouter = Router();

const NEEDS_DB = "Pod goals need a database update first — ask whoever runs the database to apply 20261124140000_pod_goals.";
const ready = async () => (await hasColumn("pod_channel", "crew")) && hasColumn("pod_goal", "r2_actual");
export const KINDS = ["count", "followers", "leads", "conversions", "impressions", "cpl", "roas", "hook", "hold"];
const AD_KINDS = new Set(["leads", "conversions", "impressions", "cpl", "roas", "hook", "hold"]);

function monthStart(v) {
  const m = /^(\d{4})-(\d{2})/.exec(String(v ?? ""));
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return null;
  return `${m[1]}-${m[2]}-01`;
}
const prevMonth = (first) => {
  const [y, m] = first.split("-").map(Number);
  return m === 1 ? `${y - 1}-12-01` : `${y}-${String(m - 1).padStart(2, "0")}-01`;
};
const lastDayOf = (first) => {
  const [y, m] = first.split("-").map(Number);
  return `${first.slice(0, 8)}${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
};
const IST_MONTH = (col) => `${col} >= ($2::date)::timestamp at time zone 'Asia/Kolkata'
  and ${col} < ($2::date + interval '1 month')::timestamp at time zone 'Asia/Kolkata'`;

// May the caller set goals (Set goals' permission)? Asked of the same check the routes use.
function mayEditGoals(req) {
  return new Promise((resolve, reject) => {
    const res = { status: () => ({ json: () => resolve(false) }) };
    requirePermission("edit_goals", { mode: "change" })(req, res, (err) => (err ? reject(err) : resolve(true)));
  });
}
async function callerEditor(req) {
  const { rows } = await pool.query("select editor_id from app_user where id = $1", [req.user.sub]);
  return rows[0]?.editor_id ?? null;
}

// The month's pods: their channels (key c:<channel> or a:<Ads team>), people and leads.
async function podsOf(orgId, month) {
  const [pods, members, channels] = await Promise.all([
    pool.query(`select id, name, kind, color, ${(await hasColumn("pod", "work_kinds")) ? "work_kinds" : "null::text[]"} as "workKinds" from pod where org_id = $1 and month = $2 order by sort_order, lower(name)`, [orgId, month]),
    pool.query(
      `select pm.pod_id, pm.editor_id, pm.roles from pod_member pm join editor e on e.id = pm.editor_id and e.active
        where pm.org_id = $1 and pm.month = $2`,
      [orgId, month],
    ),
    pool.query(
      `select pc.pod_id, pc.channel_id, pc.ad_team_id, coalesce(w.name, tm.name) as name
         from pod_channel pc left join workspace w on w.id = pc.channel_id left join ad_team tm on tm.id = pc.ad_team_id
        where pc.org_id = $1 and pc.month = $2 and pc.pod_id is not null order by lower(coalesce(w.name, tm.name))`,
      [orgId, month],
    ),
  ]);
  return pods.rows.map((p) => {
    const mine = members.rows.filter((m) => m.pod_id === p.id);
    const places = channels.rows.filter((c) => c.pod_id === p.id).map((c) => (c.channel_id ? `c:${c.channel_id}` : `a:${c.ad_team_id}`));
    return {
      ...p,
      // what it makes: what's ticked, and Social/Ads too when it holds a channel/an ad brand
      workKinds: madeKinds(p.workKinds, places),
      memberIds: mine.map((m) => m.editor_id),
      leadIds: mine.filter((m) => (m.roles ?? []).includes("lead")).map((m) => m.editor_id),
      channels: channels.rows.filter((c) => c.pod_id === p.id).map((c) => ({
        key: c.channel_id ? `c:${c.channel_id}` : `a:${c.ad_team_id}`, kind: c.channel_id ? "channel" : "ads", id: c.channel_id ?? c.ad_team_id, name: c.name,
      })),
    };
  });
}

// A pod's ad numbers from rows of Ads performance: its Ads teams' ads (and ads
// made for one of its channels before there were teams). Hook and hold in %.
function adNumbers(rows, ids) {
  const mine = rows.filter((r) => r.teamId && ids.has(r.teamId));
  if (!mine.length) return { ads: 0, leads: null, conversions: null, impressions: null, spend: null, cpl: null, roas: null, hook: null, hold: null };
  const s = summarize(mine, () => "pod", () => "pod")[0];
  const shown = mine.map((r) => r.results?.impressions).filter((v) => v != null);
  const pct = (v) => (v == null ? null : Math.round(v * 1000) / 10);
  return {
    ads: s.ads, leads: s.leads, conversions: s.conversions, spend: s.spend,
    impressions: shown.length ? shown.reduce((n, v) => n + Number(v), 0) : null,
    cpl: s.spend != null && s.leads ? Math.round((s.spend / s.leads) * 100) / 100 : null,
    roas: s.avgRoas == null ? null : Math.round(s.avgRoas * 100) / 100, hook: pct(s.avgHook), hold: pct(s.avgHold),
  };
}

// How far each pod's channels are on their brand goals this month: per channel,
// the jobs its brand goals need and how many of those are done (each type counted
// up to what it needs) — Brand goals' count (done: Ads by their team, the rest by brand).
async function channelPlans(orgId, month) {
  if (!(await hasColumn("brand_goal", "jobs"))) return new Map();
  const [goals, done] = await Promise.all([
    pool.query("select content_format_id as cf, coalesce(channel_id, ad_team_id) as ref, jobs from brand_goal where org_id = $1 and period_month = $2", [orgId, month]),
    pool.query(
      `select t.content_format_id as cf,
              case when t.task_type = 'ad' then (to_jsonb(t)->>'ad_team_id')::uuid else t.channel_id end as ref,
              sum(case when t.meta ? 'pieceOf' then 0 else ${jobCount("t")} end)::int as n
         from task t
        where t.org_id = $1 and t.status = 'done' and t.content_format_id is not null and ${IST_MONTH("t.completed_at")}
        group by 1, 2`,
      [orgId, month],
    ),
  ]);
  const doneOf = new Map(done.rows.map((d) => [`${d.ref}:${d.cf}`, d.n]));
  const out = new Map();
  for (const g of goals.rows) {
    if (!g.ref || !(g.jobs > 0)) continue;
    const cur = out.get(g.ref) ?? { need: 0, done: 0 };
    cur.need += g.jobs;
    cur.done += Math.min(doneOf.get(`${g.ref}:${g.cf}`) ?? 0, g.jobs);
    out.set(g.ref, cur);
  }
  return out;
}

const GOAL_SELECT = `select id, pod_id as "podId", name, kind, target::float as target, unit_value::float as value,
  r1_actual::float as "r1Actual", r2_actual::float as "r2Actual" from pod_goal`;

podGoalsRouter.get("/pod-goals", async (req, res, next) => {
  const month = monthStart(req.query.month);
  if (!month) return res.status(400).json({ error: "That month couldn't be read." });
  try {
    if (!(await ready())) return res.json({ ready: false, month, error: NEEDS_DB });
    const [canEdit, me, all] = await Promise.all([mayEditGoals(req), callerEditor(req), podsOf(req.orgId, month)]);
    // the goal editors see every pod; anyone else, their own
    const pods = canEdit ? all : all.filter((p) => me && p.memberIds.includes(me));
    const base = { ready: true, month, prevMonth: prevMonth(month), canEdit, me, inPods: all.length };
    if (!pods.length) return res.json({ ...base, pods: [] });
    res.json({ ...base, ...(await withGoals(req.orgId, month, pods, { canEdit, me })) });
  } catch (err) {
    next(err);
  }
});

// Pods with their goals and what fills them: followers from their channels, ad
// numbers from their ad brands; with effort, each person's goals and the
// channels' brand goals too (Goals › Pod goals). Lead goals uses it without.
async function withGoals(orgId, month, pods, { canEdit = false, me = null, effort: withEffort = true } = {}) {
  const { rows: goals } = await pool.query(`${GOAL_SELECT} where org_id = $1 and pod_id = any($2::uuid[]) order by sort_order, created_at`, [orgId, pods.map((p) => p.id)]);
  // ad numbers: when some pod has an ad brand (or an ad goal); three ranges, as Ads performance would count them
  const wantAds = (pods.some((p) => p.channels.some((c) => c.kind === "ads")) || goals.some((g) => AD_KINDS.has(g.kind)))
    && (await uploadsReady()) && (await resultsReady());
  const [r1Ads, r2Ads, mAds] = wantAds ? await Promise.all([
    adRowsIn(orgId, { from: month, to: `${month.slice(0, 8)}15` }),
    adRowsIn(orgId, { from: `${month.slice(0, 8)}16`, to: lastDayOf(month) }),
    adRowsIn(orgId, { from: month, to: lastDayOf(month) }),
  ]) : [null, null, null];
  const people = [...new Set(pods.flatMap((p) => p.memberIds))];
  const [effort, plans, followers] = await Promise.all([
    withEffort && people.length ? teamReviews(orgId, month, people) : [],
    withEffort ? channelPlans(orgId, month) : new Map(),
    Promise.all(pods.map((p) => (goals.some((g) => g.podId === p.id && g.kind === "followers")
      ? followerTotals(orgId, month, p.channels.filter((c) => c.kind === "channel").map((c) => c.id))
      : null))),
  ]);
  return {
    adsReady: wantAds,
    pods: pods.map((p, i) => {
      const ids = new Set(p.channels.map((c) => c.id));
      return {
        ...p,
        canType: canEdit || (!!me && p.leadIds.includes(me)),
        goals: goals.filter((g) => g.podId === p.id),
        followers: followers[i],
        ads: wantAds ? { r1: adNumbers(r1Ads.rows, ids), r2: adNumbers(r2Ads.rows, ids), month: adNumbers(mAds.rows, ids), tracker: mAds.tracker } : null,
        ...(withEffort ? {
          effort: effort.filter((m) => p.memberIds.includes(m.editorId)),
          plan: p.channels.map((c) => ({ key: c.key, name: c.name, kind: c.kind, ...(plans.get(c.id) ?? { need: 0, done: 0 }) })),
        } : {}),
      };
    }),
  };
}

// The month's pods and their goals, for Goals › Lead goals: each pod with the Team
// Leads it sits under — those its people report to (Team › Roster); a pod where
// nobody reports to anyone is every Team Lead's (underLeads: null). Null before
// the database has pod goals.
export async function podsUnderLeads(orgId, month) {
  if (!(await ready())) return null;
  const pods = await podsOf(orgId, month);
  if (!pods.length) return [];
  const [{ rows: reports }, rich] = await Promise.all([
    pool.query("select id, lead_editor_id from editor where org_id = $1 and lead_editor_id is not null", [orgId]),
    withGoals(orgId, month, pods, { effort: false }),
  ]);
  const leadOf = new Map(reports.map((r) => [r.id, r.lead_editor_id]));
  return rich.pods.map((p) => {
    const leads = [...new Set(p.memberIds.map((id) => leadOf.get(id)).filter(Boolean))];
    return { id: p.id, name: p.name, kind: p.kind, color: p.color, leadIds: p.leadIds, goals: p.goals, followers: p.followers, ads: p.ads, underLeads: leads.length ? leads : null };
  });
}

const Num = z.number().finite().min(0).max(1e9);
const GoalRow = z.object({
  id: z.string().uuid().optional().nullable(),
  name: z.string().trim().min(1).max(80),
  kind: z.enum(KINDS),
  target: Num,
  value: Num.nullable().optional(),
  r1Actual: Num.nullable().optional(),
  r2Actual: Num.nullable().optional(),
});
const SaveSchema = z.object({ month: z.string(), podId: z.string().uuid(), goals: z.array(GoalRow).max(30) });

podGoalsRouter.put("/pod-goals", async (req, res, next) => {
  const parsed = SaveSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Each pod goal needs a name and a target number." });
  const month = monthStart(parsed.data.month);
  if (!month) return res.status(400).json({ error: "That month couldn't be read." });
  const { podId, goals } = parsed.data;
  if (goals.filter((g) => g.kind !== "count").some((g, i, a) => a.findIndex((x) => x.kind === g.kind) !== i)) {
    return res.status(400).json({ error: "Each filled-in goal (Followers, Leads…) can be there once." });
  }
  const client = await pool.connect();
  try {
    if (!(await ready())) return res.status(409).json({ error: NEEDS_DB });
    const [canEdit, me, pods] = await Promise.all([mayEditGoals(req), callerEditor(req), podsOf(req.orgId, month)]);
    const pod = pods.find((p) => p.id === podId);
    if (!pod) return res.status(404).json({ error: "That pod isn't in this month's Pods." });
    if (!canEdit && !(me && pod.leadIds.includes(me))) return res.status(403).json({ error: "Only the pod's lead and whoever sets the goals can change these." });
    await client.query("begin");
    const { rows: have } = await client.query(`${GOAL_SELECT} where org_id = $1 and pod_id = $2 for update`, [req.orgId, podId]);
    const haveBy = new Map(have.map((h) => [h.id, h]));
    if (goals.some((g) => g.id && !haveBy.has(g.id))) { await client.query("rollback"); return res.status(400).json({ error: "That pod goal wasn't found — reload and try again." }); }
    // the pod's lead types in the numbers; the goals and targets are the goal editors'
    if (!canEdit) {
      const same = goals.length === have.length && goals.every((g) => {
        const h = g.id && haveBy.get(g.id);
        return h && h.name === g.name && h.kind === g.kind && Number(h.target) === g.target && (g.value === undefined || (h.value ?? null) === (g.value ?? null));
      });
      if (!same) { await client.query("rollback"); return res.status(403).json({ error: "You can type in the numbers; whoever sets the goals sets the pod goals and targets." }); }
    }
    const keep = new Set(goals.filter((g) => g.id).map((g) => g.id));
    for (const h of have) if (!keep.has(h.id)) await client.query("delete from pod_goal where id = $1", [h.id]);
    let i = 0;
    for (const g of goals) {
      // only a typed-in count has numbers and a value; the rest fill themselves in
      const typed = g.kind === "count";
      const r1 = typed ? g.r1Actual ?? null : null, r2 = typed ? g.r2Actual ?? null : null;
      const value = !typed ? null : g.value === undefined ? (g.id ? haveBy.get(g.id)?.value ?? null : null) : g.value;
      if (g.id) {
        await client.query(
          `update pod_goal set name = $2, kind = $3, target = $4, unit_value = $5, r1_actual = $6, r2_actual = $7, sort_order = $8, updated_by = $9, updated_at = now() where id = $1`,
          [g.id, g.name, g.kind, g.target, value, r1, r2, i, req.user.sub],
        );
      } else {
        await client.query(
          `insert into pod_goal (org_id, pod_id, month, name, kind, target, unit_value, r1_actual, r2_actual, sort_order, updated_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [req.orgId, podId, month, g.name, g.kind, g.target, value, r1, r2, i, req.user.sub],
        );
      }
      i++;
    }
    await client.query("commit");
    await logActivity({
      orgId: req.orgId, actorId: req.user.sub, verb: "pod_goals_saved", entityType: "pod", entityId: podId,
      summary: `Saved the pod goals for ${pod.name} · ${month.slice(0, 7)}`, meta: { month, count: goals.length },
    });
    res.json({ ok: true });
  } catch (err) {
    await client.query("rollback").catch(() => {});
    next(err);
  } finally {
    client.release();
  }
});

podGoalsRouter.post("/pod-goals/copy", async (req, res, next) => {
  const month = monthStart(req.body?.month);
  const podId = z.string().uuid().safeParse(req.body?.podId).success ? req.body.podId : null;
  if (!month || !podId) return res.status(400).json({ error: "Say which month and which pod." });
  try {
    if (!(await ready())) return res.status(409).json({ error: NEEDS_DB });
    if (!(await mayEditGoals(req))) return res.status(403).json({ error: "Only whoever sets the goals can copy them." });
    const { rows: [pod] } = await pool.query("select id, name from pod where id = $1 and org_id = $2 and month = $3", [podId, req.orgId, month]);
    if (!pod) return res.status(404).json({ error: "That pod isn't in this month's Pods." });
    const { rows: has } = await pool.query("select 1 from pod_goal where pod_id = $1 limit 1", [podId]);
    if (has.length) return res.status(409).json({ error: "This pod already has goals this month — copy only fills an empty one." });
    // last month's pod of the same name: its goals, targets and values, not the numbers
    const { rowCount } = await pool.query(
      `insert into pod_goal (org_id, pod_id, month, name, kind, target, unit_value, sort_order, updated_by)
       select g.org_id, $2, $3::date, g.name, g.kind, g.target, g.unit_value, g.sort_order, $4
         from pod_goal g join pod p on p.id = g.pod_id
        where g.org_id = $1 and p.month = $5::date and lower(p.name) = lower($6)`,
      [req.orgId, podId, month, req.user.sub, prevMonth(month), pod.name],
    );
    res.json({ ok: true, copied: rowCount });
  } catch (err) {
    next(err);
  }
});
