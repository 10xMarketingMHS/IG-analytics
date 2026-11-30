import { Router } from "express";
import { z } from "zod";
import { pool } from "../db.js";
import { hasColumn } from "../schema-flags.js";
import { logActivity } from "../activity.js";
import { mayPage, NOT_YOUR_PAGE } from "../page-access.js";
import { loadMonth, scoreLoaded } from "../goal-score.js";
import { callerEditorId } from "./tasks.js";
import { pushToOrg, pushToUser } from "./chat.js";
import { isOrgAdmin } from "../permissions.js";
import { leadsOwing } from "./report.js";

// Ideas & Strategy (20261123140000_strategy, 20261123150000_strategy_gaps), as the
// team's "Strategy meeting action plan tracker" sheet. A gap is a key metric short
// of its target (Department, Metric, Target/MPI, Actual — the gap is worked out);
// under it, numbered strategies: Problem statement, Category (System / Strategy),
// Solution, an Action plan of steps (who does each, by when, ticked as done; a
// step can become a task), Task owner, Start / End / Revised / Done dates and
// Status (Open / Ongoing / Hold / Closed).
// Ideas (strategy_suggestion, 20261123160000_strategy_idea_rows): after each
// review (Review 1 = the 1st–15th, Review 2 = the 16th–end, scored as Goals scores
// them) whoever missed a goal writes, for each goal missed (done and target kept
// as they stood), its Problem, Solution and Action plan, plus one row for all
// their goals — the review deck's "Deviation detail". A lead reads them, applies
// any row as a strategy, or answers Not now.
// Everyone reads. The Managers, Asst. Managers, Team Leads and admins write
// gaps and strategies and read every suggestion — or, once Page access has a
// position's row saved, whoever its Ideas & Strategy Change is ticked for.
//   GET    /strategies                     { gaps, strategies (with steps), ideas, canEdit, ... }
//   POST   /strategy-gaps                  { department?, metric, target?, actual? }
//   PATCH  /strategy-gaps/:id   DELETE /strategy-gaps/:id (its strategies go too)
//   POST   /strategies                     { title, gapId?, category?, ownerId?, dates…, problem?, solution?, status?, steps?, fromSuggestion?, fromRow? }
//   PATCH  /strategies/:id      DELETE /strategies/:id
//   POST   /strategies/:id/steps           { text, editorId?, dueDate? }
//   PATCH  /strategy-steps/:id  DELETE /strategy-steps/:id
//   GET    /strategy-suggestions?review=YYYY-MM-h1|h2   the review's ideas: yours and your missed goals, or everyone's for a lead
//   GET    /strategy-ideas/mine?review=     yours alone: the goals you missed and what you've written (Goals page, Task Board)
//   POST   /strategy-suggestions           { review, rows: [{ key: goal type id | "all", problem, solution, actionPlan, due? }] } — yours:
//                                           (due: by when the action plan is done, YYYY-MM-DD — optional; the Management deck's Date)
//                                           the rows given are saved (one goal at a time is fine); an All goals row left empty is taken out
//                                           only while the review is open: from 2 days before its last day to that day,
//                                           or for an hour after an admin asks you
//   POST   /strategy-review-asks           { review, editorIds? } admins: ask these people (none given: everyone who
//                                           still has goals to write) to fill theirs now — their screen opens Goals on it
//   GET    /strategy-review-asks/mine      your open ask, if any (the app checks it to open your screen)
//   PATCH  /strategy-suggestions/:id       { status: "not_now" | "new", reply? } — a lead
export const strategyRouter = Router();

const NEEDS_DB = "Ideas & Strategy needs a database update first — ask whoever runs the database to apply 20261123160000_strategy_idea_rows.";
const NOT_EDITOR = "Ideas & Strategy is for the Admins and the Super Admin.";
export const STATUSES = ["open", "ongoing", "hold", "closed"];
export const CATEGORIES = ["system", "strategy"];
export const PURPOSES = ["Followers", "Reach", "Engagement", "Views", "Leads", "Sales", "Ads", "Team", "Other"];
const ready = async () => (await hasColumn("strategy", "gap_id")) && hasColumn("strategy_suggestion", "rows");
// Ideas & Strategy is the Admins' and the Super Admin's page alone (it isn't on the
// Page access grid). Everyone writes their own tactical review on the Goals page.
const maySee = (req) => isAdmin(req);
const mayEdit = (req) => isAdmin(req);
const mayWriteOwn = (req) => mayPage(req, "goals", "see", true);
const isId = (v) => z.string().uuid().safeParse(v).success;
const writer = (req) => req.role === "admin" || req.role === "editor"; // viewers only read
const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

const text = (max, msg) => z.string().max(max, msg ?? "That's too long.").transform((s) => s.trim());
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a real date.");
const num = z.number().finite().min(-1e12).max(1e12);
const Step = z.object({
  text: text(500).refine((s) => s.length > 0, "Say what the step is."),
  editorId: z.string().uuid().nullable().optional(),
  dueDate: ymd.nullable().optional(),
});
const StrategyFields = {
  title: text(200).refine((s) => s.length > 0, "Give the strategy a name."),
  gapId: z.string().uuid().nullable().optional(),
  category: z.enum(CATEGORIES).nullable().optional(),
  ownerId: z.string().uuid().nullable().optional(),
  startDate: ymd.nullable().optional(),
  endDate: ymd.nullable().optional(),
  revisedDate: ymd.nullable().optional(),
  doneDate: ymd.nullable().optional(),
  purpose: z.enum(PURPOSES).nullable().optional(),
  brandId: z.string().uuid().nullable().optional(),
  problem: text(20_000).optional(),
  solution: text(20_000).optional(),
  status: z.enum(STATUSES).optional(),
};
const NewSchema = z.object({
  ...StrategyFields, steps: z.array(Step).max(50).optional(), fromSuggestion: z.string().uuid().optional(),
  fromRow: z.union([z.string().uuid(), z.literal("all")]).optional(),
}).strict();
const PatchSchema = z.object({ ...StrategyFields, result: text(20_000).nullable().optional() }).partial().strict();
const StepPatch = z.object({
  text: Step.shape.text.optional(), editorId: Step.shape.editorId, dueDate: Step.shape.dueDate,
  done: z.boolean().optional(), taskId: z.string().uuid().nullable().optional(),
}).strict();
const GapSchema = z.object({
  department: text(120).optional(),
  metric: text(200).refine((s) => s.length > 0, "Name the metric, e.g. Page Followers."),
  target: num.nullable().optional(),
  actual: num.nullable().optional(),
}).strict();
const REVIEW = /^(\d{4})-(\d{2})-(h1|h2)$/;
const IdeaRow = z.object({
  key: z.union([z.string().uuid(), z.literal("all")]),
  problem: text(5_000), solution: text(5_000), actionPlan: text(5_000),
  due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the date.").nullable().optional(),
}).strict();
const SuggestSchema = z.object({ review: z.string().regex(REVIEW, "Pick the review."), rows: z.array(IdeaRow).min(1).max(40) }).strict();
const ReplySchema = z.object({ status: z.enum(["new", "not_now"]), reply: text(2000).nullable().optional() }).strict();

const firstError = (parsed, fallback) => parsed.error?.issues?.[0]?.message ?? fallback;

async function refsError(orgId, d) {
  if (d.brandId && !(await pool.query("select 1 from workspace where id = $1 and org_id = $2", [d.brandId, orgId])).rowCount) return "That brand wasn't found.";
  if (d.gapId && !(await pool.query("select 1 from strategy_gap where id = $1 and org_id = $2", [d.gapId, orgId])).rowCount) return "That gap wasn't found.";
  for (const id of [d.ownerId, d.editorId]) {
    if (id && !(await pool.query("select 1 from editor where id = $1 and org_id = $2", [id, orgId])).rowCount) return "Pick someone on the team.";
  }
  return null;
}

// ---------------------------------------------------------------------------
// Reviews: "2026-11-h1" is Review 1 of November (the 1st–15th).

const reviewOf = (key) => {
  const m = REVIEW.exec(key ?? "");
  return m ? { key, month: `${m[1]}-${m[2]}-01`, half: m[3] } : null;
};
// the latest review that has ended: Review 1 once it's the 16th, else last month's Review 2
function lastReview() {
  const t = todayIst();
  const [y, mo, d] = t.split("-").map(Number);
  if (d >= 16) return reviewOf(`${y}-${String(mo).padStart(2, "0")}-h1`);
  const p = new Date(Date.UTC(y, mo - 2, 1));
  return reviewOf(`${p.getUTCFullYear()}-${String(p.getUTCMonth() + 1).padStart(2, "0")}-h2`);
}
// The tactical review is written near each review's end: it opens 2 days before
// the review's last day (the 13th for Review 1; for Review 2, 2 days before the
// month ends) and closes on that last day. Outside those days nobody writes.
const WRITE_DAYS_BEFORE = 2;
const pad2 = (n) => String(n).padStart(2, "0");
function reviewDays(review) {
  const [y, mo] = review.month.split("-").map(Number);
  const last = review.half === "h1" ? 15 : new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return { opens: `${y}-${pad2(mo)}-${pad2(last - WRITE_DAYS_BEFORE)}`, closes: `${y}-${pad2(mo)}-${pad2(last)}` };
}
// the review today falls in
function currentReview() {
  const [y, mo, d] = todayIst().split("-").map(Number);
  return reviewOf(`${y}-${pad2(mo)}-${d <= 15 ? "h1" : "h2"}`);
}
// the review open for writing today, if any
function writableReview() {
  const r = currentReview();
  const { opens, closes } = reviewDays(r);
  const t = todayIst();
  return t >= opens && t <= closes ? r : null;
}
const dayName = (ymd) => `${Number(ymd.slice(8))} ${new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-IN", { month: "short", timeZone: "UTC" })}`;
function closedWords(review) {
  const { opens, closes } = reviewDays(review);
  const name = review.half === "h1" ? "Review 1" : "Review 2";
  return todayIst() < opens
    ? `The tactical review for ${name} opens on ${dayName(opens)}, 2 days before the review ends.`
    : `The tactical review for ${name} closed on ${dayName(closes)}.`;
}
// An admin's ask: the review opens for that person for an hour, even past its days.
const ASK_MINUTES = 60;
const asksReady = () => hasColumn("strategy_review_ask", "ends_at");
const isAdmin = async (req) => req.role === "admin" || isOrgAdmin(req.orgId, req.user.sub);
// your ask for this review that's still running, if any
async function openAsk(editorId, review) {
  if (!editorId || !(await asksReady())) return null;
  const { rows: [a] } = await pool.query(
    `select a.id, a.asked_at as "askedAt", a.ends_at as "endsAt", coalesce(u.name, u.email) as "askedByName"
       from strategy_review_ask a left join app_user u on u.id = a.asked_by
      where a.editor_id = $1 and a.month = $2 and a.half = $3 and a.ends_at > now()
      order by a.ends_at desc limit 1`,
    [editorId, review.month, review.half],
  );
  return a ?? null;
}
// whether you can write this review now: its own days, or an ask still running
async function openForMe(editorId, review) {
  if (writableReview()?.key === review.key) return { open: true, ask: await openAsk(editorId, review) };
  const ask = await openAsk(editorId, review);
  return { open: !!ask, ask };
}

// what the page shows: the review open for writing (if any), then the last six that ended, newest first
function reviewList() {
  const open = writableReview();
  return [...(open ? [open.key] : []), ...recentReviews()];
}

// the last six reviews that ended, newest first
function recentReviews() {
  const out = [];
  let r = lastReview();
  for (let i = 0; i < 6 && r; i++) {
    out.push(r.key);
    const [y, mo] = r.month.split("-").map(Number);
    if (r.half === "h2") r = reviewOf(`${y}-${String(mo).padStart(2, "0")}-h1`);
    else { const p = new Date(Date.UTC(y, mo - 2, 1)); r = reviewOf(`${p.getUTCFullYear()}-${String(p.getUTCMonth() + 1).padStart(2, "0")}-h2`); }
  }
  return out;
}
// everyone's review, as Goals scores it: the score, and each goal's target (after
// approved leave) and done — missed when done is under the target, as Goals counts them
const tenth = (n) => Math.round(Number(n) * 10) / 10;
const goalsCache = new Map(); // org:review -> { at, value }
async function reviewGoals(orgId, review) {
  const key = `${orgId}:${review.key}`;
  const hit = goalsCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.value;
  const value = await scoreReview(orgId, review);
  goalsCache.set(key, { at: Date.now(), value });
  return value;
}
async function scoreReview(orgId, review) {
  const scored = scoreLoaded(await loadMonth(orgId, review.month), { half: review.half });
  const out = new Map();
  for (const [id, s] of scored) {
    const lines = (s.types ?? []).map((t) => ({ key: t.contentFormatId, name: t.name ?? "A goal", icon: t.icon ?? null, target: tenth(t.goal), done: t.done }))
      .filter((l) => l.target > 0)
      .map((l) => ({ ...l, pending: Math.max(0, tenth(l.target - l.done)), missed: l.done < l.target }));
    out.set(id, { pct: s.pct == null ? null : tenth(s.pct), lines, missed: lines.filter((l) => l.missed) });
  }
  return out;
}

// ---------------------------------------------------------------------------

async function strategiesOf(orgId, where = "", params = []) {
  const { rows } = await pool.query(
    `select s.id, s.title, s.number, s.gap_id as "gapId", s.category, s.owner_id as "ownerId", oe.name as "ownerName", oe.image_url as "ownerImage",
            to_char(s.start_date, 'YYYY-MM-DD') as "startDate", to_char(s.end_date, 'YYYY-MM-DD') as "endDate",
            to_char(s.revised_date, 'YYYY-MM-DD') as "revisedDate", to_char(s.done_date, 'YYYY-MM-DD') as "doneDate",
            s.purpose, s.brand_id as "brandId", w.name as "brandName", s.problem, s.solution, s.status, s.result,
            s.created_at as "createdAt", s.updated_at as "updatedAt", coalesce(ce.name, cu.email) as "createdByName"
       from strategy s
       left join workspace w on w.id = s.brand_id
       left join editor oe on oe.id = s.owner_id
       left join app_user cu on cu.id = s.created_by left join editor ce on ce.id = cu.editor_id
      where s.org_id = $1 ${where}
      order by s.number nulls last, s.created_at`,
    [orgId, ...params],
  );
  if (!rows.length) return rows;
  const { rows: steps } = await pool.query(
    `select st.id, st.strategy_id as "strategyId", st.text, st.editor_id as "editorId", e.name as "editorName", e.image_url as "editorImage",
            to_char(st.due_date, 'YYYY-MM-DD') as "dueDate", st.done_at as "doneAt", st.task_id as "taskId",
            coalesce(t.ad_id, t.sid, t.svid, t.pid, t.tid) as "taskRef", t.status as "taskStatus"
       from strategy_step st
       left join editor e on e.id = st.editor_id
       left join task t on t.id = st.task_id
      where st.strategy_id = any($1::uuid[])
      order by st.sort_order, st.created_at`,
    [rows.map((r) => r.id)],
  );
  const by = new Map(rows.map((r) => [r.id, { ...r, steps: [] }]));
  for (const st of steps) by.get(st.strategyId)?.steps.push(st);
  return [...by.values()];
}
const oneStrategy = async (orgId, id) => (await strategiesOf(orgId, "and s.id = $2", [id]))[0] ?? null;
const gapsOf = async (orgId) => (await pool.query(
  `select id, department, metric, target::float as target, actual::float as actual, created_at as "createdAt"
     from strategy_gap where org_id = $1 order by created_at`,
  [orgId],
)).rows;

async function stepOf(orgId, id) {
  const { rows: [st] } = await pool.query(
    "select st.id, st.strategy_id, st.editor_id from strategy_step st join strategy s on s.id = st.strategy_id where st.id = $1 and s.org_id = $2",
    [id, orgId],
  );
  return st ?? null;
}
const touch = (id) => pool.query("update strategy set updated_at = now() where id = $1", [id]);

strategyRouter.get("/strategies", async (req, res, next) => {
  try {
    if (!(await ready())) return res.status(409).json({ error: NEEDS_DB });
    if (!(await maySee(req))) return res.status(403).json({ error: NOT_EDITOR });
    const [gaps, strategies, canEdit, me] = await Promise.all([
      gapsOf(req.orgId),
      strategiesOf(req.orgId),
      mayEdit(req),
      callerEditorId(req),
    ]);
    res.json({
      gaps, strategies, canEdit, me: req.user.sub, myEditorId: me ?? null,
      statuses: STATUSES, categories: CATEGORIES, purposes: PURPOSES,
    });
  } catch (err) { next(err); }
});

// ---- gaps -----------------------------------------------------------------

strategyRouter.post("/strategy-gaps", async (req, res, next) => {
  const parsed = GapSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: firstError(parsed, "That couldn't be read.") });
  const d = parsed.data;
  try {
    if (!(await ready())) return res.status(409).json({ error: NEEDS_DB });
    if (!(await mayEdit(req))) return res.status(403).json({ error: NOT_EDITOR });
    const { rows: [g] } = await pool.query(
      "insert into strategy_gap (org_id, department, metric, target, actual, created_by) values ($1, $2, $3, $4, $5, $6) returning id",
      [req.orgId, d.department ?? "", d.metric, d.target ?? null, d.actual ?? null, req.user.sub],
    );
    res.status(201).json({ id: g.id, gaps: await gapsOf(req.orgId) });
  } catch (err) { next(err); }
});

strategyRouter.patch("/strategy-gaps/:id", async (req, res, next) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "No such gap." });
  const parsed = GapSchema.partial().strict().safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: firstError(parsed, "That couldn't be read.") });
  const d = parsed.data;
  try {
    if (!(await ready())) return res.status(409).json({ error: NEEDS_DB });
    if (!(await mayEdit(req))) return res.status(403).json({ error: NOT_EDITOR });
    const vals = [req.params.id, req.orgId];
    const sets = Object.keys(d).map((k) => { vals.push(d[k] ?? (k === "department" ? "" : null)); return `${k} = $${vals.length}`; });
    if (sets.length) {
      const { rowCount } = await pool.query(`update strategy_gap set ${sets.join(", ")}, updated_at = now() where id = $1 and org_id = $2`, vals);
      if (!rowCount) return res.status(404).json({ error: "No such gap." });
    }
    res.json({ gaps: await gapsOf(req.orgId) });
  } catch (err) { next(err); }
});

strategyRouter.delete("/strategy-gaps/:id", async (req, res, next) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "No such gap." });
  try {
    if (!(await ready())) return res.status(409).json({ error: NEEDS_DB });
    if (!(await mayEdit(req))) return res.status(403).json({ error: NOT_EDITOR });
    const { rowCount } = await pool.query("delete from strategy_gap where id = $1 and org_id = $2", [req.params.id, req.orgId]);
    if (!rowCount) return res.status(404).json({ error: "No such gap." });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// ---- strategies -----------------------------------------------------------

const COL = {
  title: "title", gapId: "gap_id", category: "category", ownerId: "owner_id", startDate: "start_date", endDate: "end_date",
  revisedDate: "revised_date", doneDate: "done_date", purpose: "purpose", brandId: "brand_id", problem: "problem",
  solution: "solution", status: "status", result: "result",
};

strategyRouter.post("/strategies", async (req, res, next) => {
  const parsed = NewSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: firstError(parsed, "That couldn't be read.") });
  const d = parsed.data;
  try {
    if (!(await ready())) return res.status(409).json({ error: NEEDS_DB });
    if (!(await mayEdit(req))) return res.status(403).json({ error: NOT_EDITOR });
    const bad = (await refsError(req.orgId, d)) ?? (await Promise.all((d.steps ?? []).map((s) => refsError(req.orgId, s)))).find(Boolean);
    if (bad) return res.status(400).json({ error: bad });
    const status = d.status ?? "open";
    const c = await pool.connect();
    let id;
    try {
      await c.query("begin");
      // Strategy No.: the next one in the org (one at a time)
      await c.query("select pg_advisory_xact_lock(hashtext('strategy-number:' || $1::text))", [req.orgId]);
      const { rows: [s] } = await c.query(
        `insert into strategy (org_id, number, title, gap_id, category, owner_id, start_date, end_date, revised_date, done_date,
                               purpose, brand_id, problem, solution, status, created_by)
         values ($1, coalesce((select max(number) from strategy where org_id = $1), 0) + 1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         returning id`,
        [req.orgId, d.title, d.gapId ?? null, d.category ?? null, d.ownerId ?? null, d.startDate ?? null, d.endDate ?? null,
          d.revisedDate ?? null, d.doneDate ?? (status === "closed" ? todayIst() : null),
          d.purpose ?? null, d.brandId ?? null, d.problem ?? "", d.solution ?? "", status, req.user.sub],
      );
      id = s.id;
      for (const [i, st] of (d.steps ?? []).entries()) {
        await c.query("insert into strategy_step (strategy_id, text, editor_id, due_date, sort_order) values ($1, $2, $3, $4, $5)",
          [id, st.text, st.editorId ?? null, st.dueDate ?? null, i]);
      }
      // applied from an idea: that row (or the whole idea) keeps the strategy
      if (d.fromSuggestion) {
        const { rows: [g] } = await c.query("select rows from strategy_suggestion where id = $1 and org_id = $2 for update", [d.fromSuggestion, req.orgId]);
        if (g) {
          const rows = (Array.isArray(g.rows) ? g.rows : []).map((r) => (d.fromRow && r.key === d.fromRow ? { ...r, strategyId: id } : r));
          await c.query("update strategy_suggestion set rows = $3, strategy_id = coalesce(strategy_id, $4), status = 'applied', updated_at = now() where id = $1 and org_id = $2",
            [d.fromSuggestion, req.orgId, JSON.stringify(rows), id]);
        }
      }
      await c.query("commit");
    } catch (err) {
      await c.query("rollback").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
    if (d.fromSuggestion) pushToOrg(req.orgId, { type: "tactical-update", review: null });
    await logActivity({
      orgId: req.orgId, actorId: req.user.sub, verb: "strategy_added", entityType: "strategy", entityId: id,
      summary: `Wrote a strategy: “${d.title}”`,
    });
    res.status(201).json({ strategy: await oneStrategy(req.orgId, id) });
  } catch (err) { next(err); }
});

strategyRouter.patch("/strategies/:id", async (req, res, next) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "No such strategy." });
  const parsed = PatchSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: firstError(parsed, "That couldn't be read.") });
  const d = parsed.data;
  try {
    if (!(await ready())) return res.status(409).json({ error: NEEDS_DB });
    if (!(await mayEdit(req))) return res.status(403).json({ error: NOT_EDITOR });
    const bad = await refsError(req.orgId, d);
    if (bad) return res.status(400).json({ error: bad });
    const vals = [req.params.id, req.orgId];
    const sets = Object.keys(d).map((k) => { vals.push(d[k] ?? null); return `${COL[k]} = $${vals.length}`; });
    // closed without a done date: today's
    if (d.status === "closed" && d.doneDate === undefined) sets.push("done_date = coalesce(done_date, (now() at time zone 'Asia/Kolkata')::date)");
    if (sets.length) {
      const { rowCount } = await pool.query(`update strategy set ${sets.join(", ")}, updated_at = now() where id = $1 and org_id = $2`, vals);
      if (!rowCount) return res.status(404).json({ error: "No such strategy." });
    }
    const s = await oneStrategy(req.orgId, req.params.id);
    if (!s) return res.status(404).json({ error: "No such strategy." });
    res.json({ strategy: s });
  } catch (err) { next(err); }
});

strategyRouter.delete("/strategies/:id", async (req, res, next) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "No such strategy." });
  try {
    if (!(await ready())) return res.status(409).json({ error: NEEDS_DB });
    if (!(await mayEdit(req))) return res.status(403).json({ error: NOT_EDITOR });
    const { rowCount } = await pool.query("delete from strategy where id = $1 and org_id = $2", [req.params.id, req.orgId]);
    if (!rowCount) return res.status(404).json({ error: "No such strategy." });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// ---- steps ----------------------------------------------------------------

strategyRouter.post("/strategies/:id/steps", async (req, res, next) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "No such strategy." });
  const parsed = Step.strict().safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: firstError(parsed, "That couldn't be read.") });
  const d = parsed.data;
  try {
    if (!(await ready())) return res.status(409).json({ error: NEEDS_DB });
    if (!(await mayEdit(req))) return res.status(403).json({ error: NOT_EDITOR });
    const { rowCount } = await pool.query("select 1 from strategy where id = $1 and org_id = $2", [req.params.id, req.orgId]);
    if (!rowCount) return res.status(404).json({ error: "No such strategy." });
    const bad = await refsError(req.orgId, d);
    if (bad) return res.status(400).json({ error: bad });
    await pool.query(
      `insert into strategy_step (strategy_id, text, editor_id, due_date, sort_order)
       values ($1, $2, $3, $4, coalesce((select max(sort_order) + 1 from strategy_step where strategy_id = $1), 0))`,
      [req.params.id, d.text, d.editorId ?? null, d.dueDate ?? null],
    );
    await touch(req.params.id);
    res.status(201).json({ strategy: await oneStrategy(req.orgId, req.params.id) });
  } catch (err) { next(err); }
});

strategyRouter.patch("/strategy-steps/:id", async (req, res, next) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "No such step." });
  const parsed = StepPatch.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: firstError(parsed, "That couldn't be read.") });
  const d = parsed.data;
  try {
    if (!(await ready())) return res.status(409).json({ error: NEEDS_DB });
    const st = await stepOf(req.orgId, req.params.id);
    if (!st) return res.status(404).json({ error: "No such step." });
    const editor = await mayEdit(req);
    // the person on a step ticks it, and links the task they made for it
    const mine = !!st.editor_id && st.editor_id === (await callerEditorId(req));
    const onlyTicks = Object.keys(d).every((k) => k === "done" || k === "taskId");
    if (!editor && !(mine && onlyTicks)) return res.status(403).json({ error: NOT_EDITOR });
    const bad = await refsError(req.orgId, d);
    if (bad) return res.status(400).json({ error: bad });
    if (d.taskId && !(await pool.query("select 1 from task where id = $1 and org_id = $2", [d.taskId, req.orgId])).rowCount) {
      return res.status(400).json({ error: "That task wasn't found." });
    }
    const vals = [req.params.id];
    const sets = [];
    const set = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    if (d.text !== undefined) set("text", d.text);
    if (d.editorId !== undefined) set("editor_id", d.editorId ?? null);
    if (d.dueDate !== undefined) set("due_date", d.dueDate ?? null);
    if (d.taskId !== undefined) set("task_id", d.taskId ?? null);
    if (d.done !== undefined) sets.push(d.done ? "done_at = coalesce(done_at, now())" : "done_at = null");
    if (sets.length) await pool.query(`update strategy_step set ${sets.join(", ")} where id = $1`, vals);
    await touch(st.strategy_id);
    res.json({ strategy: await oneStrategy(req.orgId, st.strategy_id) });
  } catch (err) { next(err); }
});

strategyRouter.delete("/strategy-steps/:id", async (req, res, next) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "No such step." });
  try {
    if (!(await ready())) return res.status(409).json({ error: NEEDS_DB });
    if (!(await mayEdit(req))) return res.status(403).json({ error: NOT_EDITOR });
    const st = await stepOf(req.orgId, req.params.id);
    if (!st) return res.status(404).json({ error: "No such step." });
    await pool.query("delete from strategy_step where id = $1", [req.params.id]);
    await touch(st.strategy_id);
    res.json({ strategy: await oneStrategy(req.orgId, st.strategy_id) });
  } catch (err) { next(err); }
});

// ---- suggestions ----------------------------------------------------------

// how much of it is written: rows for the goals missed, and whether every one has its row
function progressOf(rows, goals) {
  const keys = new Set((rows ?? []).filter((r) => r.key !== "all").map((r) => r.key));
  const missed = goals?.missed ?? [];
  const written = missed.filter((l) => keys.has(l.key)).length;
  return { written, missedCount: missed.length, complete: missed.length > 0 && written === missed.length };
}

const SUGGESTION_SELECT = `
  select g.id, g.editor_id as "editorId", e.name as "editorName", e.image_url as "editorImage", e.designation,
         to_char(g.month, 'YYYY-MM') || '-' || g.half as review, g.score_pct::float as "scorePct",
         g.rows, g.status, g.reply, g.strategy_id as "strategyId",
         s.number as "strategyNumber", g.created_at as "createdAt", g.updated_at as "updatedAt"
    from strategy_suggestion g
    join editor e on e.id = g.editor_id
    left join strategy s on s.id = g.strategy_id`;

strategyRouter.get("/strategy-suggestions", async (req, res, next) => {
  try {
    if (!(await ready())) return res.status(409).json({ error: NEEDS_DB });
    if (!(await maySee(req))) return res.status(403).json({ error: NOT_EDITOR });
    const reviews = reviewList();
    const review = reviewOf(String(req.query.review ?? "")) ?? reviewOf(reviews[0]);
    const isOpen = writableReview()?.key === review.key;
    const [canReview, me, goals, admin, withAsks] = await Promise.all([mayEdit(req), callerEditorId(req), reviewGoals(req.orgId, review), isAdmin(req), asksReady()]);
    const myGoals = me ? goals.get(me) ?? null : null;
    const mineOpen = await openForMe(me, review);
    const myScore = myGoals?.pct ?? null;
    const { rows: mine } = me
      ? await pool.query(`${SUGGESTION_SELECT} where g.org_id = $1 and g.editor_id = $2 and g.month = $3 and g.half = $4`, [req.orgId, me, review.month, review.half])
      : { rows: [] };
    let list = null;
    let missing = null;
    if (canReview) {
      list = (await pool.query(`${SUGGESTION_SELECT} where g.org_id = $1 and g.month = $2 and g.half = $3 order by g.status = 'new' desc, g.created_at`,
        [req.orgId, review.month, review.half])).rows.map((g) => ({ ...g, ...progressOf(g.rows, goals.get(g.editorId)) }));
      // who missed a goal in this review and hasn't written for every one yet
      const done = new Set(list.filter((g) => g.complete).map((g) => g.editorId));
      const ids = [...goals].filter(([id, g]) => g.missed.length && !done.has(id)).map(([id]) => id);
      missing = ids.length ? (await pool.query(
        "select id, name, image_url as \"imageUrl\", designation from editor where id = any($1::uuid[]) and org_id = $2 and active order by lower(name)",
        [ids, req.orgId],
      )).rows.map((p) => {
        const g = goals.get(p.id);
        const sentRows = list.find((x) => x.editorId === p.id)?.rows ?? [];
        return { ...p, scorePct: g.pct, missedGoals: g.missed.length, written: progressOf(sentRows, g).written, pending: tenth(g.missed.reduce((n, l) => n + l.pending, 0)), ask: null };
      }).sort((a, b) => b.pending - a.pending) : [];
      // a Team Lead with key results short of target owes an action plan for each (Goals ›
      // Lead goals): listed first, with what they owe (and their deviation form, if any)
      for (const x of (await leadsOwing(req.orgId, review)).reverse()) {
        const plans = { needed: x.needed, written: x.written, names: x.names };
        const had = missing.find((p) => p.id === x.lead.id);
        if (had) had.plans = plans;
        else missing.unshift({ id: x.lead.id, name: x.lead.name, imageUrl: x.lead.imageUrl, designation: x.lead.designation, scorePct: null, missedGoals: 0, written: 0, pending: 0, ask: null, plans });
      }
      // the last ask to each of them for this review: when, and whether its hour is still running
      if (withAsks && missing.length) {
        const { rows: asks } = await pool.query(
          `select distinct on (editor_id) editor_id as "editorId", asked_at as "askedAt", ends_at as "endsAt", ends_at > now() as active
             from strategy_review_ask where org_id = $1 and month = $2 and half = $3 and editor_id = any($4::uuid[])
            order by editor_id, asked_at desc`,
          [req.orgId, review.month, review.half, missing.map((p) => p.id)],
        );
        const byId = new Map(asks.map((a) => [a.editorId, a]));
        for (const p of missing) { const a = byId.get(p.id); p.ask = a ? { askedAt: a.askedAt, endsAt: a.endsAt, active: a.active } : null; }
      }
    }
    // the review open for writing: whether you still owe yours for it
    const due = !!(me && mineOpen.open && myGoals?.missed.length && !progressOf(mine[0]?.rows ?? [], myGoals).complete);
    res.json({
      // open: the review's own days; myOpen: you can write now (its days, or an admin's ask: myAsk)
      review: review.key, reviews, open: isOpen, myOpen: mineOpen.open, myAsk: mineOpen.ask, ...reviewDays(review), canReview,
      canAsk: !!(canReview && admin && withAsks), myEditorId: me ?? null, myScore, myMissed: myGoals?.missed ?? [],
      mine: mine[0] ? { ...mine[0], ...progressOf(mine[0].rows, myGoals) } : null, due, list, missing,
    });
  } catch (err) { next(err); }
});

strategyRouter.get("/strategy-ideas/mine", async (req, res, next) => {
  try {
    if (!(await ready())) return res.json({ ready: false });
    if (!(await mayWriteOwn(req))) return res.json({ ready: false });
    const me = await callerEditorId(req);
    // no review asked for: one an admin asked you to fill (still running), else the one in progress
    const askedFor = !req.query.review && me ? await runningAsks(me) : [];
    const review = reviewOf(String(req.query.review ?? "")) ?? (askedFor[0] ? reviewOf(askedFor[0].review) : currentReview());
    if (!me) return res.json({ ready: true, review: review.key, open: false, ask: null, ...reviewDays(review), missed: [], rows: [] });
    const { open: isOpen, ask } = await openForMe(me, review);
    const g = (await reviewGoals(req.orgId, review)).get(me);
    const { rows: [mine] } = await pool.query(`${SUGGESTION_SELECT} where g.org_id = $1 and g.editor_id = $2 and g.month = $3 and g.half = $4`,
      [req.orgId, me, review.month, review.half]);
    const p = progressOf(mine?.rows ?? [], g);
    res.json({
      ready: true, review: review.key,
      // written from 2 days before the review's last day to that day
      // or for an hour after an admin asks (ask: who and till when)
      open: isOpen, ask, ...reviewDays(review), missed: g?.missed ?? [], rows: mine?.rows ?? [], status: mine?.status ?? null, reply: mine?.reply ?? null,
      ...p, due: !!(isOpen && g?.missed.length && !p.complete),
    });
  } catch (err) { next(err); }
});

strategyRouter.post("/strategy-suggestions", async (req, res, next) => {
  const parsed = SuggestSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: firstError(parsed, "That couldn't be read.") });
  const d = parsed.data;
  try {
    if (!(await ready())) return res.status(409).json({ error: NEEDS_DB });
    if (!(await mayWriteOwn(req))) return res.status(403).json({ error: NOT_YOUR_PAGE });
    if (!writer(req)) return res.status(403).json({ error: "You have read-only (viewer) access." });
    const me = await callerEditorId(req);
    if (!me) return res.status(400).json({ error: "Only someone on the team roster writes ideas." });
    const review = reviewOf(d.review);
    if (!(await openForMe(me, review)).open) return res.status(400).json({ error: closedWords(review) });
    const { rows: [cur] } = await pool.query("select status from strategy_suggestion where editor_id = $1 and month = $2 and half = $3", [me, review.month, review.half]);
    if (cur && cur.status === "applied") return res.status(409).json({ error: "Your ideas are already applied as a strategy, so they can't change now." });
    const mineNow = (await reviewGoals(req.orgId, review)).get(me);
    if (!mineNow?.missed.length) return res.status(400).json({ error: "You met every goal in this review, so there's nothing to write." });
    // each row given: a goal missed (or "all"), with all three written; an empty All goals row takes it out
    const missedBy = new Map(mineNow.missed.map((l) => [l.key, l]));
    const filled = (r) => r && r.problem && r.solution && r.actionPlan;
    const { rows: [had] } = await pool.query("select rows from strategy_suggestion where editor_id = $1 and month = $2 and half = $3", [me, review.month, review.half]);
    const kept = new Map((Array.isArray(had?.rows) ? had.rows : []).map((r) => [r.key, r]));
    for (const r of d.rows) {
      if (r.key === "all") {
        if (!r.problem && !r.solution && !r.actionPlan) { kept.delete("all"); continue; }
        if (!filled(r)) return res.status(400).json({ error: "For All goals, write the Problem, Solution and Action plan, or leave all three empty." });
        kept.set("all", { key: "all", name: "All goals", target: null, done: null, pending: null, problem: r.problem, solution: r.solution, actionPlan: r.actionPlan, due: r.due ?? null, strategyId: null });
        continue;
      }
      const l = missedBy.get(r.key);
      if (!l) return res.status(400).json({ error: "That goal wasn't missed in this review." });
      if (!filled(r)) return res.status(400).json({ error: `Write the Problem, Solution and Action plan for ${l.name}.` });
      kept.set(r.key, { key: l.key, name: l.name, icon: l.icon, target: l.target, done: l.done, pending: l.pending, problem: r.problem, solution: r.solution, actionPlan: r.actionPlan, due: r.due ?? null, strategyId: null });
    }
    // in the goals' order, All goals last
    const rows = [...mineNow.missed.map((l) => kept.get(l.key)).filter(Boolean), ...(kept.has("all") ? [kept.get("all")] : [])];
    if (!rows.length) return res.status(400).json({ error: "Write at least one goal's Problem, Solution and Action plan." });
    const { rows: [g] } = await pool.query(
      `insert into strategy_suggestion (org_id, editor_id, month, half, score_pct, rows)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (editor_id, month, half) do update
         set score_pct = excluded.score_pct, rows = excluded.rows, status = 'new', updated_at = now()
       returning id`,
      [req.orgId, me, review.month, review.half, mineNow.pct, JSON.stringify(rows)],
    );
    if (!cur) {
      await logActivity({
        orgId: req.orgId, actorId: req.user.sub, verb: "suggestion_sent", entityType: "strategy_suggestion", entityId: g.id,
        summary: `Started their tactical review for Review ${review.half === "h1" ? 1 : 2} (${mineNow.missed.length} goal${mineNow.missed.length === 1 ? "" : "s"} not achieved)`,
      });
    }
    const { rows: [mine] } = await pool.query(`${SUGGESTION_SELECT} where g.id = $1`, [g.id]);
    // the leads' Review tab (open anywhere) shows it now
    pushToOrg(req.orgId, { type: "tactical-update", review: review.key });
    res.status(cur ? 200 : 201).json({ mine: { ...mine, ...progressOf(mine.rows, mineNow) } });
  } catch (err) { next(err); }
});

// ---------------------------------------------------------------------------
// Asks: an admin asks people who haven't written their tactical review to fill
// it now. Their open tabs hear at once (the chat stream) and the app checks
// every minute too; their screen opens Goals on that review, with an hour to write.

// your asks still running, newest first, with how much is written (finished ones left out)
async function runningAsks(editorId) {
  if (!(await asksReady())) return [];
  const { rows } = await pool.query(
    `select a.id, a.org_id as "orgId", to_char(a.month, 'YYYY-MM') || '-' || a.half as review, a.asked_at as "askedAt", a.ends_at as "endsAt",
            coalesce(u.name, u.email) as "askedByName"
       from strategy_review_ask a left join app_user u on u.id = a.asked_by
      where a.editor_id = $1 and a.ends_at > now()
      order by a.asked_at desc`,
    [editorId],
  );
  const out = [];
  for (const a of rows) {
    if (out.some((x) => x.review === a.review)) continue;
    const r = reviewOf(a.review);
    const g = (await reviewGoals(a.orgId, r)).get(editorId);
    const { rows: [had] } = await pool.query("select rows from strategy_suggestion where editor_id = $1 and month = $2 and half = $3", [editorId, r.month, r.half]);
    const p = progressOf(had?.rows ?? [], g);
    const forms = !!g?.missed.length && !p.complete;
    // a Team Lead owing action plans for short key results (their screen opens Lead goals)
    const lead = (await leadsOwing(a.orgId, r)).find((x) => x.lead.id === editorId) ?? null;
    if (!forms && !lead) continue;
    out.push({ id: a.id, review: a.review, askedAt: a.askedAt, endsAt: a.endsAt, askedByName: a.askedByName, ...p, forms,
      plans: lead ? { needed: lead.needed, written: lead.written } : null });
  }
  return out;
}

strategyRouter.get("/strategy-review-asks/mine", async (req, res, next) => {
  try {
    if (!(await ready()) || !(await asksReady())) return res.json({ ask: null });
    const me = await callerEditorId(req);
    res.json({ ask: me ? (await runningAsks(me))[0] ?? null : null });
  } catch (err) { next(err); }
});

const AskSchema = z.object({ review: z.string().regex(REVIEW, "Pick the review."), editorIds: z.array(z.string().uuid()).max(200).optional() }).strict();
strategyRouter.post("/strategy-review-asks", async (req, res, next) => {
  const parsed = AskSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: firstError(parsed, "That couldn't be read.") });
  const d = parsed.data;
  try {
    if (!(await ready())) return res.status(409).json({ error: NEEDS_DB });
    if (!(await asksReady())) return res.status(409).json({ error: "Asking needs a database update first — ask whoever runs the database to apply 20261123170000_tactical_review_asks." });
    if (!(await isAdmin(req))) return res.status(403).json({ error: "Only an Admin or Super Admin can ask people to fill their tactical review." });
    const review = reviewOf(d.review);
    if (!reviewList().includes(review.key)) return res.status(400).json({ error: "Pick one of the recent reviews." });
    const goals = await reviewGoals(req.orgId, review);
    const { rows: sent } = await pool.query("select editor_id, rows from strategy_suggestion where org_id = $1 and month = $2 and half = $3", [req.orgId, review.month, review.half]);
    const rowsOf = new Map(sent.map((x) => [x.editor_id, x.rows]));
    // who still has goals to write (and is on the team), and the Team Leads owing action plans
    const owing = [...new Set([
      ...[...goals].filter(([id, g]) => g.missed.length && !progressOf(rowsOf.get(id) ?? [], g).complete).map(([id]) => id),
      ...(await leadsOwing(req.orgId, review)).map((x) => x.lead.id),
    ])];
    const { rows: people } = await pool.query("select id, name from editor where org_id = $1 and active and id = any($2::uuid[])", [req.orgId, owing]);
    const wanted = d.editorIds ? people.filter((p) => d.editorIds.includes(p.id)) : people;
    if (d.editorIds?.length && !wanted.length) return res.status(400).json({ error: "They've nothing left to write for this review." });
    // someone already asked (their hour still running) isn't asked again
    const { rows: running } = await pool.query(
      "select editor_id from strategy_review_ask where org_id = $1 and month = $2 and half = $3 and ends_at > now() and editor_id = any($4::uuid[])",
      [req.orgId, review.month, review.half, wanted.map((p) => p.id)],
    );
    const busy = new Set(running.map((r) => r.editor_id));
    const toAsk = wanted.filter((p) => !busy.has(p.id));
    if (!toAsk.length) return res.json({ asked: [], alreadyAsked: busy.size });
    const { rows: made } = await pool.query(
      `insert into strategy_review_ask (org_id, editor_id, month, half, asked_by, ends_at)
       select $1, unnest($2::uuid[]), $3, $4, $5, now() + make_interval(mins => $6)
       returning editor_id, ends_at`,
      [req.orgId, toAsk.map((p) => p.id), review.month, review.half, req.user.sub, ASK_MINUTES],
    );
    // their open tabs open Goals now
    const { rows: logins } = await pool.query("select id, editor_id from app_user where editor_id = any($1::uuid[]) and active", [toAsk.map((p) => p.id)]);
    const endsAt = made[0]?.ends_at;
    for (const u of logins) pushToUser(u.id, { type: "tactical-ask", review: review.key, endsAt });
    // other admins' Review tab shows who's been asked
    pushToOrg(req.orgId, { type: "tactical-update", review: review.key });
    const name = review.half === "h1" ? "Review 1" : "Review 2";
    await logActivity({
      orgId: req.orgId, actorId: req.user.sub, verb: "tactical_review_asked", entityType: "strategy_review", entityId: null,
      summary: `Asked ${toAsk.length === 1 ? toAsk[0].name : `${toAsk.length} people`} to fill their tactical review for ${name} within ${ASK_MINUTES} minutes`,
    });
    res.status(201).json({ asked: toAsk.map((p) => p.name), alreadyAsked: busy.size, endsAt });
  } catch (err) { next(err); }
});

strategyRouter.patch("/strategy-suggestions/:id", async (req, res, next) => {
  if (!isId(req.params.id)) return res.status(404).json({ error: "No such idea." });
  const parsed = ReplySchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: firstError(parsed, "That couldn't be read.") });
  try {
    if (!(await ready())) return res.status(409).json({ error: NEEDS_DB });
    if (!(await mayEdit(req))) return res.status(403).json({ error: NOT_EDITOR });
    const { rowCount } = await pool.query(
      "update strategy_suggestion set status = $3, reply = $4, updated_at = now() where id = $1 and org_id = $2 and status <> 'applied'",
      [req.params.id, req.orgId, parsed.data.status, parsed.data.reply ?? null],
    );
    if (!rowCount) return res.status(404).json({ error: "No such idea, or it's already applied." });
    const { rows: [g] } = await pool.query(`${SUGGESTION_SELECT} where g.id = $1`, [req.params.id]);
    pushToOrg(req.orgId, { type: "tactical-update", review: g.review });
    res.json({ suggestion: g });
  } catch (err) { next(err); }
});
