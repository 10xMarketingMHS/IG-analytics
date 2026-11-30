import { Router } from "express";
import { z } from "zod";
import { pool } from "../db.js";
import { hasColumn } from "../schema-flags.js";
import { isOrgAdmin } from "../permissions.js";
import { followerTotals, mayEditGoals, teamLeads } from "./lead-goals.js";
import { pushToOrg } from "./chat.js";

// Team › Report's settings, kept in org.settings.report (no table of its own):
//   effortRows — the Management deck's "Media House effort goals": which content
//   types it shows, in what order, and which go together on one row ("Reels" = the
//   reel types added up). null: every type with a goal, each on its own row.
//   GET /report/settings      { effortRows }
//   PUT /report/settings      { effortRows: [{ label, formats: [content type id] }] | null }
// and the Team Lead's action plans for its rows (below).
// The Admins' and the Super Admin's, as the Report page is.
export const reportRouter = Router();

const isAdmin = async (req) => req.role === "admin" || isOrgAdmin(req.orgId, req.user.sub);
const NEEDS_DB = "Report settings need a database update first — ask whoever runs the database to apply 20261023120000_org_settings_notify_prefs.";

const Row = z.object({
  label: z.string().trim().min(1, "Give each row a name.").max(60, "Keep a row's name under 60 characters."),
  formats: z.array(z.string().uuid()).min(1, "Each row needs at least one content type.").max(30),
}).strict();
const Body = z.object({ effortRows: z.array(Row).max(40, "That's too many rows.").nullable() }).strict();

async function readSettings(orgId) {
  const { rows } = await pool.query("select settings->'report' as r from org where id = $1", [orgId]);
  const r = rows[0]?.r ?? {};
  return { effortRows: Array.isArray(r.effortRows) ? r.effortRows : null };
}

reportRouter.get("/report/settings", async (req, res, next) => {
  try {
    if (!(await isAdmin(req))) return res.status(403).json({ error: "Report is for the Admins and the Super Admin." });
    if (!(await hasColumn("org", "settings"))) return res.json({ effortRows: null });
    res.json(await readSettings(req.orgId));
  } catch (err) { next(err); }
});

reportRouter.put("/report/settings", async (req, res, next) => {
  const parsed = Body.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "That couldn't be read." });
  const { effortRows } = parsed.data;
  try {
    if (!(await isAdmin(req))) return res.status(403).json({ error: "Only an Admin or Super Admin can change the report." });
    if (!(await hasColumn("org", "settings"))) return res.status(409).json({ error: NEEDS_DB });
    if (effortRows) {
      // one type on one row only, and every type this workspace's
      const all = effortRows.flatMap((r) => r.formats);
      if (new Set(all).size !== all.length) return res.status(400).json({ error: "A content type can be on one row only." });
      const { rows } = await pool.query("select id from task_content_format where org_id = $1 and id = any($2::uuid[])", [req.orgId, all]);
      if (rows.length !== new Set(all).size) return res.status(400).json({ error: "One of those content types isn't this workspace's." });
      const labels = effortRows.map((r) => r.label.toLowerCase());
      if (new Set(labels).size !== labels.length) return res.status(400).json({ error: "Two rows can't share a name — put their types on one row instead." });
    }
    await pool.query(
      `update org set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{report}',
         coalesce(settings->'report', '{}'::jsonb) || jsonb_build_object('effortRows', $2::jsonb)) where id = $1`,
      [req.orgId, JSON.stringify(effortRows)],
    );
    res.json(await readSettings(req.orgId));
  } catch (err) { next(err); }
});

// ---------------------------------------------------------------------------
// The Team Lead's action plans for the Management deck (20261124210000_report_plan):
// for each review, what they'll do about each key result ('result'), and by when.
// Written on Goals › Lead goals — a lead writes their own; whoever sets the goals
// (edit_goals) may write them for any lead. (The deck's effort rows aren't the lead's:
// their action plans come from the editors' own deviation forms.)
//   GET /report/plans?month=YYYY-MM   { plans, leads, me, canEdit }
//   PUT /report/plans                 { month, half, editorId, plans: [{ kind, key, problem?, solution?, plan, due }] }
//                                     (a row left with nothing written and no date is taken out)
// A key result short of its target is the lead's review: its Problem, Solution and Action
// plan (20261124220000_report_plan_review), all three needed before the decks open.
const plansReady = () => hasColumn("report_plan", "due");
const reviewCols = () => hasColumn("report_plan", "problem");
const NEEDS_PLANS = "Action plans need a database update first — ask whoever runs the database to apply 20261124210000_report_plan.";
const keyOf = (s) => String(s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const monthOf = (v) => (/^\d{4}-(0[1-9]|1[0-2])$/.test(String(v ?? "")) ? `${v}-01` : null);
// a real day (2026-02-31 isn't one)
const realDay = (ymd) => { const d = new Date(`${ymd}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === ymd; };
async function callerEditorId(req) {
  const { rows } = await pool.query("select editor_id from app_user where id = $1", [req.user.sub]);
  return rows[0]?.editor_id ?? null;
}
reportRouter.get("/report/plans", async (req, res, next) => {
  const month = monthOf(req.query.month);
  if (!month) return res.status(400).json({ error: "Pick the month." });
  try {
    if (!(await plansReady())) return res.json({ ready: false, error: NEEDS_PLANS, plans: [], leads: [], me: null, canEdit: false });
    const [admin, canEdit, me, leads] = await Promise.all([isAdmin(req), mayEditGoals(req), callerEditorId(req), teamLeads(req.orgId)]);
    const lead = leads.some((l) => l.id === me);
    if (!admin && !canEdit && !lead) return res.status(403).json({ error: "Action plans are for Team Leads, whoever sets the goals, and the Admins." });
    const { rows: plans } = await pool.query(
      `select p.half, p.kind, p.key, p.editor_id as "editorId", e.name as "editorName", p.plan, ${(await reviewCols()) ? "p.problem, p.solution" : "'' as problem, '' as solution"}, to_char(p.due, 'YYYY-MM-DD') as due, p.updated_at as "updatedAt"
         from report_plan p join editor e on e.id = p.editor_id
        where p.org_id = $1 and p.month = $2 and p.kind = 'result' order by e.name, p.key`,
      [req.orgId, month],
    );
    res.json({ ready: true, plans, leads, me, canEdit });
  } catch (err) { next(err); }
});

const PlanBody = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Pick the month."),
  half: z.enum(["h1", "h2"]),
  editorId: z.string().uuid(),
  plans: z.array(z.object({
    kind: z.literal("result"),
    key: z.string().trim().min(1).max(80),
    problem: z.string().max(1500, "Keep each problem under 1,500 characters.").optional(),
    solution: z.string().max(1500, "Keep each solution under 1,500 characters.").optional(),
    plan: z.string().max(1500, "Keep each action plan under 1,500 characters."),
    due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(realDay, "Pick a real date.").nullable(),
  }).strict()).max(80),
}).strict();

reportRouter.put("/report/plans", async (req, res, next) => {
  const parsed = PlanBody.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "That couldn't be read." });
  const d = parsed.data;
  try {
    if (!(await plansReady())) return res.status(409).json({ error: NEEDS_PLANS });
    const [canEdit, me, leads] = await Promise.all([mayEditGoals(req), callerEditorId(req), teamLeads(req.orgId)]);
    if (!leads.some((l) => l.id === d.editorId)) return res.status(400).json({ error: "Action plans are a Team Lead's (Team › Roster position)." });
    if (!canEdit && d.editorId !== me) return res.status(403).json({ error: "A Team Lead writes their own action plans." });
    const month = `${d.month}-01`;
    const withReview = await reviewCols();
    const client = await pool.connect();
    try {
      await client.query("begin");
      for (const p of d.plans) {
        const key = keyOf(p.key), plan = p.plan.trim(), problem = (p.problem ?? "").trim(), solution = (p.solution ?? "").trim();
        if (!plan && !problem && !solution && !p.due) {
          await client.query("delete from report_plan where org_id = $1 and month = $2 and half = $3 and kind = $4 and key = $5 and editor_id = $6", [req.orgId, month, d.half, p.kind, key, d.editorId]);
          continue;
        }
        if (withReview) {
          await client.query(
            `insert into report_plan (org_id, month, half, kind, key, editor_id, plan, due, updated_by, problem, solution)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
             on conflict (org_id, month, half, kind, key, editor_id) do update set plan = excluded.plan, due = excluded.due,
               problem = excluded.problem, solution = excluded.solution, updated_by = excluded.updated_by, updated_at = now()`,
            [req.orgId, month, d.half, p.kind, key, d.editorId, plan, p.due, req.user.sub, problem, solution],
          );
        } else {
          await client.query(
            `insert into report_plan (org_id, month, half, kind, key, editor_id, plan, due, updated_by)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             on conflict (org_id, month, half, kind, key, editor_id) do update set plan = excluded.plan, due = excluded.due, updated_by = excluded.updated_by, updated_at = now()`,
            [req.orgId, month, d.half, p.kind, key, d.editorId, plan, p.due, req.user.sub],
          );
        }
      }
      await client.query("commit");
    } catch (e) { await client.query("rollback"); throw e; } finally { client.release(); }
    // an open Report page (and its deck) reads them again
    pushToOrg(req.orgId, { type: "tactical-update", review: `${d.month}-${d.half}` });
    const { rows: plans } = await pool.query(
      `select p.half, p.kind, p.key, p.editor_id as "editorId", e.name as "editorName", p.plan, ${(await reviewCols()) ? "p.problem, p.solution" : "'' as problem, '' as solution"}, to_char(p.due, 'YYYY-MM-DD') as due, p.updated_at as "updatedAt"
         from report_plan p join editor e on e.id = p.editor_id where p.org_id = $1 and p.month = $2 order by e.name, p.kind, p.key`,
      [req.orgId, month],
    );
    res.json({ plans });
  } catch (err) { next(err); }
});

// Which Team Leads still owe action plans for a review: a key result short of its
// review's target (Review 1 half the month's, Review 2 the rest; Followers from the
// accounts) needs a plan before the review's decks open. review: { month: 'YYYY-MM-01', half }.
// Ideas & Strategy › Review lists them with everyone who owes a deviation form.
export async function leadsOwing(orgId, review) {
  if (!(await plansReady()) || !(await hasColumn("lead_goal", "r2_actual"))) return [];
  const leads = await teamLeads(orgId);
  if (!leads.length) return [];
  const { rows: goals } = await pool.query(
    `select editor_id, name, kind, target::float as target, r1_actual::float as r1, r2_actual::float as r2
       from lead_goal where org_id = $1 and period_month = $2 and editor_id = any($3::uuid[])`,
    [orgId, review.month, leads.map((l) => l.id)],
  );
  if (!goals.length) return [];
  const f = goals.some((g) => g.kind === "followers") ? await followerTotals(orgId, String(review.month).slice(0, 10)) : null;
  const tenth = (n) => Math.round(n * 10) / 10;
  const short = [];
  for (const g of goals) {
    if (!(g.target > 0)) continue;
    const first = tenth(g.target / 2), target = review.half === "h1" ? first : tenth(g.target - first);
    const actual = g.kind === "followers" ? (f?.accounts ? (review.half === "h1" ? f.r1 : f.r2) : null) : review.half === "h1" ? g.r1 : g.r2;
    if (target > 0 && (actual ?? 0) < target) short.push({ leadId: g.editor_id, key: keyOf(g.name), name: g.name.trim().replace(/\s+/g, " ") });
  }
  if (!short.length) return [];
  const { rows: plans } = await pool.query(
    `select editor_id, key from report_plan where org_id = $1 and month = $2 and half = $3 and kind = 'result' and trim(plan) <> ''
       ${(await reviewCols()) ? "and trim(problem) <> '' and trim(solution) <> ''" : ""}`,
    [orgId, review.month, review.half],
  );
  const has = new Set(plans.map((p) => `${p.editor_id}:${p.key}`));
  return leads.map((l) => {
    const mine = short.filter((s) => s.leadId === l.id);
    return { lead: l, needed: mine.length, written: mine.filter((s) => has.has(`${l.id}:${s.key}`)).length, names: mine.map((s) => s.name) };
  }).filter((x) => x.needed && x.written < x.needed);
}
