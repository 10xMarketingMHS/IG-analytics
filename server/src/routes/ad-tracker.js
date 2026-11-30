import { Router } from "express";
import { z } from "zod";
import { pool } from "../db.js";
import { requireEditor } from "../resolve-workspace.js";
import { taskViewer } from "../hierarchy.js";
import { mayPage } from "../page-access.js";
import { logActivity } from "../activity.js";
import { validYmd } from "../leave-math.js";
import { NEEDS_UPLOADS_DB, uploadsReady } from "../ad-uploads.js";
import { NEEDS_RESULTS_DB, resultsReady } from "../ad-results.js";
import {
  AD_STATUSES, LIST_KEYS, NEEDS_TRACKER_DB, STATUSES, adNoWords, adTypeNames, guessEditors, importSheet, numberWaiting, readSheet,
  rowsOf, setEntryAds, trackerOf, trackerReady, workbookOf,
} from "../ad-tracker.js";

// Ads › Tracker (../ad-tracker.js) — every finished ad, numbered, as the team's
// "VSL Ads Tracker" sheet had them. Everyone may look; the Managers and Team
// Leads (Page access: Ads › Tracker's Change) number the ads and fill in their
// details and Animus numbers, and those with Ads › Performance's Change type
// in results.
//   GET    /ad-tracker                  { rows, lists, nextNo, teams, people, canEdit, canResults, … }
//   POST   /ad-tracker                  a row added by hand → { row }
//   PATCH  /ad-tracker/:id              some of a row's cells → { row }
//   DELETE /ad-tracker/:id              a row out
//   PUT    /ad-tracker/:id/ads          { refs } — the row's Animus numbers → { row }
//   PUT    /ad-tracker/settings         { lists?, nextNo? }
//   POST   /ad-tracker/import           { file (base64 .xlsx), dryRun, editorMap?, teamId? } — the sheet, once
//   DELETE /ad-tracker/import           the sheet's rows out again (to bring it in afresh)
//   POST   /ad-tracker/export           { ids } → the rows as an .xlsx
export const adTrackerRouter = Router();

const isLead = async (req) => { const v = await taskViewer(req); return v.seesAll || v.rank <= 2; };
const maySee = (req) => mayPage(req, "uploads", "see", true);
const mayEdit = (req) => mayPage(req, "uploads", "change", isLead);
const mayResults = (req) => mayPage(req, "adsPerformance", "change", isLead);
const NOT_YOURS = "Only the Managers and Team Leads change the Ads tracker.";
const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

async function ready(res) {
  if (!(await uploadsReady())) { res.status(409).json({ error: NEEDS_UPLOADS_DB }); return false; }
  if (!(await resultsReady())) { res.status(409).json({ error: NEEDS_RESULTS_DB }); return false; }
  if (!(await trackerReady())) { res.status(409).json({ error: NEEDS_TRACKER_DB }); return false; }
  return true;
}
const oneRow = async (orgId, id) => (await rowsOf(orgId, todayIst(), "and e.id = $2", [id]))[0] ?? null;
const people = async (orgId) => (await pool.query(
  "select id, name, image_url as \"imageUrl\" from editor where org_id = $1 and active order by lower(name)", [orgId],
)).rows;
const teams = async (orgId) => (await pool.query(
  "select id, name from ad_team where org_id = $1 and active order by sort_order, lower(name)", [orgId],
)).rows;

adTrackerRouter.get("/ad-tracker", async (req, res, next) => {
  try {
    if (!(await ready(res))) return;
    if (!(await maySee(req))) return res.status(403).json({ error: "Your position doesn't have the Ads tracker. Ask an admin (Settings › Page access)." });
    const today = todayIst();
    const [t, rows, canEdit, canResults, ts, ps] = await Promise.all([
      trackerOf(req.orgId), rowsOf(req.orgId, today), mayEdit(req), mayResults(req), teams(req.orgId), people(req.orgId),
    ]);
    res.json({ ...t, today, rows, canEdit, canResults, canLists: req.role === "admin", teams: ts, people: ps, statuses: STATUSES, adStatuses: AD_STATUSES });
  } catch (err) { next(err); }
});

// The lists alone, for anyone making an Ad task (its Persona, Angle and Format).
adTrackerRouter.get("/ad-tracker/lists", async (req, res, next) => {
  try {
    if (!(await trackerReady())) return res.json({ lists: null, canLists: false });
    const { lists } = await trackerOf(req.orgId);
    res.json({ lists, canLists: req.role === "admin" });
  } catch (err) { next(err); }
});

// ---------------------------------------------------------------------------

const ymd = z.string().refine(validYmd, "Pick a real date.");
const text = (max) => z.string().max(max, "That's too long.").transform((s) => s.replace(/\s+/g, " ").trim());
const optText = (max) => text(max).nullable().transform((s) => (s ? s : null));
const link = z.string().trim().max(2000, "That link is too long.").nullable()
  .transform((s) => (s ? s : null))
  .refine((s) => s == null || /^https?:\/\/\S+$/i.test(s), "Paste a full link, starting with https://");
const rate = z.number().finite().min(0, "A rate can't be below 0%.").max(1, "A rate can't be over 100%.").nullable();
const count = z.number().int("Type a whole number.").min(0).max(10_000_000).nullable();

const DETAILS = {
  adNo: z.number().int().min(1, "Ad numbers start at 1.").max(999_999).nullable(),
  madeOn: ymd.nullable(),
  editorId: z.string().uuid().nullable(),
  editorName: text(80),
  teamId: z.string().uuid().nullable(),
  title: text(300),
  category: optText(120), persona: optText(120), angle: optText(120), format: optText(120),
  rawLink: link, link,
  status: z.enum(STATUSES).nullable(),
  notes: optText(2000),
};
const RESULTS = {
  publishedOn: ymd.nullable(), adStatus: z.enum(AD_STATUSES).nullable(), hookRate: rate, holdRate: rate,
  leads: count, conversions: count, roas: z.number().finite().min(0).max(100_000).nullable(),
};
const PatchSchema = z.object(Object.fromEntries(Object.entries({ ...DETAILS, ...RESULTS }).map(([k, s]) => [k, s.optional()]))).strict();
const COLUMN = {
  adNo: "ad_no", madeOn: "made_on", editorId: "editor_id", editorName: "editor_name", teamId: "ad_team_id", title: "title",
  category: "category", persona: "persona", angle: "angle", format: "format", rawLink: "raw_link", link: "link", status: "status",
  notes: "notes", publishedOn: "published_on", adStatus: "ad_status", hookRate: "hook_rate", holdRate: "hold_rate",
  leads: "leads", conversions: "conversions", roas: "roas",
};

adTrackerRouter.patch("/ad-tracker/:id", requireEditor, async (req, res, next) => {
  const id = z.string().uuid().safeParse(req.params.id);
  const parsed = PatchSchema.safeParse(req.body ?? {});
  if (!id.success) return res.status(404).json({ error: "No such row." });
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "That couldn't be read." });
  try {
    if (!(await ready(res))) return;
    const d = parsed.data;
    if (!Object.keys(d).length) return res.json({ row: await oneRow(req.orgId, id.data) });
    const keys = () => Object.keys(d);
    const touchesDetails = keys().some((k) => k in DETAILS);
    const touchesResults = keys().some((k) => k in RESULTS);
    if (touchesDetails && !(await mayEdit(req))) return res.status(403).json({ error: NOT_YOURS });
    if (touchesResults && !(await mayEdit(req)) && !(await mayResults(req))) return res.status(403).json({ error: "Only the Managers and Team Leads type in results." });
    const { rows: [cur] } = await pool.query("select id, ad_no, task_id from ad_entry where id = $1 and org_id = $2", [id.data, req.orgId]);
    if (!cur) return res.status(404).json({ error: "No such row." });
    if (d.adNo != null && d.adNo !== cur.ad_no) {
      const { rows: [taken] } = await pool.query("select title from ad_entry where org_id = $1 and ad_no = $2 and id <> $3 limit 1", [req.orgId, d.adNo, id.data]);
      if (taken) return res.status(409).json({ error: `${adNoWords(d.adNo)} is already on “${taken.title || "another row"}”.` });
      // an Ad task still being made may hold it already (its ADID)
      const { rows: [held] } = await pool.query(
        "select title from task where org_id = $1 and ad_id = $2 and id is distinct from $3 limit 1",
        [req.orgId, adNoWords(d.adNo), cur.task_id],
      );
      if (held) return res.status(409).json({ error: `${adNoWords(d.adNo)} belongs to the task “${held.title}”.` });
    }
    if (d.editorId) {
      const { rows: [p] } = await pool.query("select name from editor where id = $1 and org_id = $2", [d.editorId, req.orgId]);
      if (!p) return res.status(400).json({ error: "Pick someone on the team." });
      d.editorName = p.name;
    }
    if (d.teamId) {
      const { rowCount } = await pool.query("select 1 from ad_team where id = $1 and org_id = $2", [d.teamId, req.orgId]);
      if (!rowCount) return res.status(400).json({ error: "Pick one of the ad brands." });
    }
    const vals = [id.data, req.orgId];
    const sets = keys().map((k) => { vals.push(d[k]); return `${COLUMN[k]} = $${vals.length}`; });
    await pool.query(`update ad_entry set ${sets.join(", ")}, updated_at = now() where id = $1 and org_id = $2`, vals);
    // a number typed past the counter moves the counter on, so the next approved ad doesn't land on it
    if (d.adNo != null) await pool.query("update ad_tracker set next_no = $2 + 1, updated_at = now() where org_id = $1 and next_no is not null and next_no <= $2", [req.orgId, d.adNo]);
    // one number per ad: its task carries the same ADID
    if (d.adNo != null && cur.task_id) await pool.query("update task set ad_id = $2 where id = $1", [cur.task_id, adNoWords(d.adNo)]);
    res.json({ row: await oneRow(req.orgId, id.data) });
  } catch (err) { next(err); }
});

const AddSchema = z.object({ title: text(300).optional(), teamId: z.string().uuid().nullable().optional(), madeOn: ymd.nullable().optional() }).strict();

adTrackerRouter.post("/ad-tracker", requireEditor, async (req, res, next) => {
  const parsed = AddSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "That couldn't be read." });
  try {
    if (!(await ready(res))) return;
    if (!(await mayEdit(req))) return res.status(403).json({ error: NOT_YOURS });
    if (parsed.data.teamId) {
      const { rowCount } = await pool.query("select 1 from ad_team where id = $1 and org_id = $2", [parsed.data.teamId, req.orgId]);
      if (!rowCount) return res.status(400).json({ error: "Pick one of the ad brands." });
    }
    await pool.query("insert into ad_tracker (org_id) values ($1) on conflict (org_id) do nothing", [req.orgId]);
    const { rows: [n] } = await pool.query(
      "update ad_tracker set next_no = next_no + 1, updated_at = now() where org_id = $1 and next_no is not null returning next_no - 1 as no", [req.orgId],
    );
    const { rows: [e] } = await pool.query(
      `insert into ad_entry (org_id, ad_no, ad_team_id, made_on, title, source, created_by)
       values ($1, $2, $3, coalesce($4::date, (now() at time zone 'Asia/Kolkata')::date), $5, 'manual', $6) returning id`,
      [req.orgId, n?.no ?? null, parsed.data.teamId ?? null, parsed.data.madeOn ?? null, parsed.data.title ?? "", req.user.sub],
    );
    res.status(201).json({ row: await oneRow(req.orgId, e.id) });
  } catch (err) { next(err); }
});

adTrackerRouter.delete("/ad-tracker/import", requireEditor, async (req, res, next) => {
  try {
    if (!(await ready(res))) return;
    if (!(await mayEdit(req))) return res.status(403).json({ error: NOT_YOURS });
    const { rowCount } = await pool.query("delete from ad_entry where org_id = $1 and source = 'sheet'", [req.orgId]);
    await pool.query("update ad_tracker set imported_at = null, imported_by = null, updated_at = now() where org_id = $1", [req.orgId]);
    await logActivity({ orgId: req.orgId, actorId: req.user.sub, verb: "ad_tracker_import", entityType: "ad_tracker", summary: `Took the sheet's ${rowCount} rows out of the Ads tracker` });
    res.json({ removed: rowCount });
  } catch (err) { next(err); }
});

adTrackerRouter.delete("/ad-tracker/:id", requireEditor, async (req, res, next) => {
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) return res.status(404).json({ error: "No such row." });
  try {
    if (!(await ready(res))) return;
    if (!(await mayEdit(req))) return res.status(403).json({ error: NOT_YOURS });
    const { rows: [e] } = await pool.query("delete from ad_entry where id = $1 and org_id = $2 returning ad_no, title", [id.data, req.orgId]);
    if (!e) return res.status(404).json({ error: "No such row." });
    await logActivity({ orgId: req.orgId, actorId: req.user.sub, verb: "ad_tracker_delete", entityType: "ad_tracker", summary: `Took ${adNoWords(e.ad_no) ?? "a row"} “${e.title}” out of the Ads tracker` });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

const AdsSchema = z.object({ refs: z.array(z.string().trim().min(1).max(120, "That's too long for an ad's name.")).max(20) }).strict();

adTrackerRouter.put("/ad-tracker/:id/ads", requireEditor, async (req, res, next) => {
  const id = z.string().uuid().safeParse(req.params.id);
  const parsed = AdsSchema.safeParse(req.body ?? {});
  if (!id.success) return res.status(404).json({ error: "No such row." });
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "That couldn't be read." });
  try {
    if (!(await ready(res))) return;
    if (!(await mayEdit(req))) return res.status(403).json({ error: NOT_YOURS });
    const r = await setEntryAds({ orgId: req.orgId, entryId: id.data, refs: parsed.data.refs, userId: req.user.sub });
    if (r.error) return res.status(r.status).json({ error: r.error });
    res.json({ row: await oneRow(req.orgId, id.data), ...r });
  } catch (err) { next(err); }
});

const SettingsSchema = z.object({
  lists: z.object(Object.fromEntries(LIST_KEYS.map((k) => [k, z.array(text(120)).max(200)]))).partial().optional(),
  nextNo: z.number().int().min(1).max(999_999).optional(),
}).strict();

adTrackerRouter.put("/ad-tracker/settings", requireEditor, async (req, res, next) => {
  const parsed = SettingsSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "That couldn't be read." });
  try {
    if (!(await ready(res))) return;
    if (!(await mayEdit(req))) return res.status(403).json({ error: NOT_YOURS });
    const cur = await trackerOf(req.orgId);
    const { lists, nextNo } = parsed.data;
    // the lists (Persona, Angle, Format, Category): the Admins and the Super Admin
    if (lists && req.role !== "admin") return res.status(403).json({ error: "Only an Admin or the Super Admin changes the lists." });
    if (lists) {
      const merged = { ...cur.lists };
      for (const k of Object.keys(lists)) merged[k] = [...new Map(lists[k].filter(Boolean).map((v) => [v.toLowerCase(), v])).values()];
      await pool.query("update ad_tracker set lists = $2, updated_at = now() where org_id = $1", [req.orgId, JSON.stringify(merged)]);
    }
    if (nextNo != null) {
      // the highest number used: on a row, or an Ad task's ADID
      const { rows: [m] } = await pool.query(
        `select greatest((select max(ad_no) from ad_entry where org_id = $1),
                         (select max(substring(ad_id from '^ADID ([0-9]+)$')::int) from task where org_id = $1)) as top`,
        [req.orgId],
      );
      if (m.top != null && nextNo <= m.top) return res.status(409).json({ error: `${adNoWords(m.top)} is already used. Start at ${adNoWords(m.top + 1)} or higher.` });
      await pool.query("update ad_tracker set next_no = $2, updated_at = now() where org_id = $1", [req.orgId, nextNo]);
      await numberWaiting(req.orgId);
    }
    res.json(await trackerOf(req.orgId));
  } catch (err) { next(err); }
});

// Rows with an old Category name (the sheet's, or a type since renamed) moved
// onto one of the Ads task types — the Admins and the Super Admin.
//   PUT /ad-tracker/categories { from, to }
const MoveSchema = z.object({ from: z.string().trim().min(1).max(200), to: z.string().trim().min(1).max(200) }).strict();
adTrackerRouter.put("/ad-tracker/categories", requireEditor, async (req, res, next) => {
  const parsed = MoveSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Say which Category to move, and to which type." });
  try {
    if (!(await ready(res))) return;
    if (req.role !== "admin") return res.status(403).json({ error: "Only an Admin or the Super Admin changes the lists." });
    const types = await adTypeNames(req.orgId);
    const to = types.find((x) => x.toLowerCase() === parsed.data.to.toLowerCase());
    if (!to) return res.status(400).json({ error: `"${parsed.data.to}" isn't one of the Ads task types in Settings.` });
    const { rowCount } = await pool.query(
      "update ad_entry set category = $3, updated_at = now() where org_id = $1 and category = $2",
      [req.orgId, parsed.data.from, to],
    );
    res.json({ moved: rowCount, to });
  } catch (err) { next(err); }
});

// ---------------------------------------------------------------------------
// The sheet, brought in once: first a look (dryRun) — what's in it, and a
// best guess at which Echo person each editor name is — then for real.

const ImportSchema = z.object({
  file: z.string().min(10).max(4_000_000),
  dryRun: z.boolean().optional(),
  editorMap: z.record(z.string(), z.string().uuid().nullable()).optional(),
  teamId: z.string().uuid().nullable().optional(),
}).strict();

adTrackerRouter.post("/ad-tracker/import", requireEditor, async (req, res, next) => {
  const parsed = ImportSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Pick the sheet's Excel file (.xlsx)." });
  try {
    if (!(await ready(res))) return;
    if (!(await mayEdit(req))) return res.status(403).json({ error: NOT_YOURS });
    const cur = await trackerOf(req.orgId);
    let sheet;
    try {
      sheet = await readSheet(Buffer.from(parsed.data.file, "base64"), cur.lists);
    } catch {
      return res.status(400).json({ error: "That file couldn't be read. Download the sheet as Microsoft Excel (.xlsx) and pick that." });
    }
    if (sheet.error) return res.status(400).json({ error: sheet.error });
    const [ps, ts] = await Promise.all([people(req.orgId), teams(req.orgId)]);
    if (parsed.data.dryRun) {
      const guess = guessEditors(sheet.editors.map((x) => x.name), ps);
      const { rows: [{ n: already }] } = await pool.query("select count(*)::int as n from ad_entry where org_id = $1 and source = 'sheet'", [req.orgId]);
      const vsl = ts.find((t) => /vsl/i.test(t.name)) ?? null;
      return res.json({
        tab: sheet.tab, count: sheet.rows.length, highest: sheet.highest, nextNo: Math.max(cur.nextNo ?? 1, sheet.highest + 1),
        editors: sheet.editors.map((x) => ({ ...x, editorId: guess[x.name] })),
        repeatedNos: sheet.repeatedNos, sharedAnimus: sheet.sharedAnimus, noNumber: sheet.noNumber, newValues: sheet.newValues,
        animus: sheet.rows.reduce((s, x) => s + x.animusKept.length, 0), withResults: sheet.rows.filter((x) => x.hookRate != null || x.leads != null).length,
        teamId: vsl?.id ?? null, alreadyIn: already,
        sample: sheet.rows.slice(-5).reverse().map((x) => ({ adText: x.adText, title: x.title, editor: x.editor, madeOn: x.madeOn, category: x.category })),
      });
    }
    const editorMap = Object.fromEntries(Object.entries(parsed.data.editorMap ?? {}).filter(([, v]) => v && ps.some((p) => p.id === v)));
    const teamId = parsed.data.teamId && ts.some((t) => t.id === parsed.data.teamId) ? parsed.data.teamId : null;
    const r = await importSheet({ orgId: req.orgId, userId: req.user.sub, parsed: sheet, editorMap, teamId, lists: sheet.lists });
    if (r.error) return res.status(r.status).json({ error: r.error });
    await logActivity({
      orgId: req.orgId, actorId: req.user.sub, verb: "ad_tracker_import", entityType: "ad_tracker",
      summary: `Brought ${r.added} ads in from the sheet into the Ads tracker`, meta: { ...r },
    });
    res.json(r);
  } catch (err) { next(err); }
});

const ExportSchema = z.object({ ids: z.array(z.string().uuid()).max(20_000).optional() }).strict();

adTrackerRouter.post("/ad-tracker/export", async (req, res, next) => {
  const parsed = ExportSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "That couldn't be read." });
  try {
    if (!(await ready(res))) return;
    if (!(await maySee(req))) return res.status(403).json({ error: "Your position doesn't have the Ads tracker." });
    let rows = await rowsOf(req.orgId, todayIst());
    if (parsed.data.ids) { const keep = new Set(parsed.data.ids); rows = rows.filter((r) => keep.has(r.id)); }
    const buf = await workbookOf(rows);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="ads-tracker-${todayIst()}.xlsx"`);
    res.send(buf);
  } catch (err) { next(err); }
});
