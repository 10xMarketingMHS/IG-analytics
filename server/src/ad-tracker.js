import ExcelJS from "exceljs";
import { pool } from "./db.js";
import { hasColumn } from "./schema-flags.js";
import { adRefOf } from "./ad-uploads.js";
import { combine, resultsOf, windowWords } from "./ad-results.js";

// Ads tracker (20261121120000_ad_tracker) — Echo's copy of the team's "VSL Ads
// Tracker" sheet, which it replaces: one row per finished ad (ad_entry),
// numbered ADID 1, ADID 2… across every Ads team. An approved Ad task gets its row
// and the next number the moment it's approved (addTaskEntry); the sheet's rows
// are brought in once (importSheet); a row can be added by hand. Each row's
// Animus numbers are task_ad rows (entry_id), whose results Animus sends; a
// row's own typed results stand in where Animus has none.

export const trackerReady = async () => (await hasColumn("ad_entry", "ad_no")) && hasColumn("task_ad", "entry_id");
// An Ad task's Persona, Angle and Format (20261123120000_ad_task_details), picked
// from these lists when it's made and needed before it's handed in; its tracker
// row starts with them once approved.
export const adDetailsReady = () => hasColumn("task", "ad_persona");
// [request key, task column, list, word]
export const AD_DETAIL_KEYS = [["adPersona", "ad_persona", "persona", "Persona"], ["adAngle", "ad_angle", "angle", "Angle"], ["adFormat", "ad_format", "format", "Format"]];
// Each given value must be on its list (Ads › Tracker › Lists); it's saved as
// the list spells it. Returns an error, or null (and tidies d in place).
export async function checkAdDetails(orgId, d) {
  const given = AD_DETAIL_KEYS.filter(([k]) => d[k] != null && String(d[k]).trim() !== "");
  if (!given.length) return null;
  const { lists } = await trackerOf(orgId);
  for (const [k, , list, word] of given) {
    const hit = lists[list].find((x) => x.toLowerCase() === String(d[k]).trim().toLowerCase());
    if (!hit) return `"${d[k]}" isn't on the ${word} list. An admin adds it in Ads › Tracker › Lists.`;
    d[k] = hit;
  }
  return null;
}
export const NEEDS_TRACKER_DB = "The Ads tracker needs a database update first — ask whoever runs the database to apply 20261121120000_ad_tracker.";

// The sheet's dropdown lists, as the tracker starts (Ads › Tracker › Lists changes them).
export const DEFAULT_LISTS = {
  category: ["OG Ads", "Reels Ads", "Testimonial Ads", "Post/Carousel"],
  persona: ["Newly diagnosed", "Long-term medicines", "Family decision-maker", "Busy professional", "Fitness-Conscious Diabetics", "Uncontrolled Diabetes Patients"],
  angle: ["Root Cause Education", "Food Myths", "Lifestyle Habits", "Direct Ad", "Medication manage", "Proof", "Fear / Emotional Pain Points", "Complication Awareness", "Financial Burden", "Family Decision-Maker"],
  format: ["Doctor face video", "Testimonial", "Visual explainer", "Static / carousel", "Ranking", "Reading Comment", "Phone call"],
};
export const LIST_KEYS = Object.keys(DEFAULT_LISTS);
export const STATUSES = ["Publish", "Pending", "Done"];
export const AD_STATUSES = ["Active", "Inactive"];

// One number per ad (20261121130000_adid): an Ad task takes its ADID from the
// tracker's counter when it's made, and keeps it as its row's number here once
// approved. Stored on the task as "ADID 213". Older tasks keep the number they
// had, renamed "ADID-00107" (history only — that count was per team, so those
// aren't tracker numbers).
// "ADID 212"
export const adNoWords = (n) => (n == null ? null : `ADID ${n}`);
// "ADID 212", "AD 160", "ad160", "160" → the number; anything else → null
export function adNoOf(raw) {
  const m = String(raw ?? "").trim().match(/^(?:ad(?:id)?[\s\-_]*)?0*(\d{1,6})$/i);
  return m ? Number(m[1]) : null;
}
// A task's ad_id that is a tracker number ("ADID 213") → 213; older ones → null
export const adidNoOf = (adId) => {
  const m = String(adId ?? "").match(/^ADID (\d+)$/);
  return m ? Number(m[1]) : null;
};
const tidy = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

async function ensureTracker(orgId, db = pool) {
  await db.query("insert into ad_tracker (org_id) values ($1) on conflict (org_id) do nothing", [orgId]);
}

// The org's tracker: next number (null: not started), lists, when the sheet came in.
// The Category list is the Ads task types (Settings › Tasks & time › Ads): the
// main ones, in their order there. An approved ad's Category is its type's main
// type (VSL Ad → OG Ad Video). Rows keep the Category they have if a type is
// renamed or taken away; an Admin moves old names onto the types (moveCategory).
export async function adTypeNames(orgId, db = pool) {
  const { rows } = await db.query(
    "select name from task_content_format where org_id = $1 and category = 'ad' and parent_id is null and active order by sort_order, name",
    [orgId],
  );
  return rows.map((r) => r.name);
}

export async function trackerOf(orgId) {
  await ensureTracker(orgId);
  const { rows: [t] } = await pool.query(
    `select a.next_no, a.lists, a.imported_at, coalesce(e.name, u.email) as imported_by
       from ad_tracker a left join app_user u on u.id = a.imported_by left join editor e on e.id = u.editor_id
      where a.org_id = $1`,
    [orgId],
  );
  const saved = t?.lists && typeof t.lists === "object" ? t.lists : {};
  const lists = Object.fromEntries(LIST_KEYS.map((k) => [k, Array.isArray(saved[k]) ? saved[k] : DEFAULT_LISTS[k]]));
  const types = await adTypeNames(orgId);
  if (types.length) lists.category = types; // kept in Settings, not here
  return { nextNo: t?.next_no ?? null, lists, categoryFromTypes: types.length > 0, importedAt: t?.imported_at ?? null, importedBy: t?.imported_by ?? null };
}

// The next number, taken (null while the tracker isn't started).
async function takeNumber(orgId, db = pool) {
  const { rows } = await db.query(
    "update ad_tracker set next_no = next_no + 1, updated_at = now() where org_id = $1 and next_no is not null returning next_no - 1 as no",
    [orgId],
  );
  return rows[0]?.no ?? null;
}

// A new Ad task's ADID ("ADID 213"), taken from the tracker's counter — null
// while the tracker isn't started (numberWaiting gives it one then).
export async function takeAdid(orgId) {
  if (!(await trackerReady())) return null;
  await ensureTracker(orgId);
  return adNoWords(await takeNumber(orgId));
}

// Once the tracker is started: rows still without a number get theirs, oldest
// first (their tasks take the same ADID), then Ad tasks still in the works that
// have no ADID yet. Returns how many rows were numbered.
export async function numberWaiting(orgId) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    const { rows: [t] } = await c.query("select next_no from ad_tracker where org_id = $1 for update", [orgId]);
    if (t?.next_no == null) { await c.query("rollback"); return 0; }
    const { rows } = await c.query(
      `with w as (select id, row_number() over (order by made_on nulls last, created_at, id) - 1 as i
                    from ad_entry where org_id = $1 and ad_no is null)
       update ad_entry e set ad_no = $2 + w.i, updated_at = now() from w where e.id = w.id returning e.ad_no, e.task_id`,
      [orgId, t.next_no],
    );
    for (const r of rows) {
      if (r.task_id) await c.query("update task set ad_id = $2 where id = $1", [r.task_id, adNoWords(r.ad_no)]);
    }
    const next = t.next_no + rows.length;
    const { rowCount: tasks } = await c.query(
      `with w as (select id, row_number() over (order by created_at, id) - 1 as i
                    from task where org_id = $1 and task_type = 'ad' and status <> 'done'
                     and coalesce(ad_id, '') !~ '^ADID [0-9]+$'
                     and not exists (select 1 from ad_entry x where x.task_id = task.id))
       update task k set ad_id = 'ADID ' || ($2 + w.i) from w where k.id = w.id`,
      [orgId, next],
    );
    if (rows.length || tasks) await c.query("update ad_tracker set next_no = $2, updated_at = now() where org_id = $1", [orgId, next + tasks]);
    await c.query("commit");
    return rows.length;
  } catch (err) {
    await c.query("rollback").catch(() => {});
    throw err;
  } finally {
    c.release();
  }
}

// Just approved: an Ad task gets its row, numbered, and keeps it from then on
// — reopened and approved again, it's the same row and number.
export async function addTaskEntry(taskId) {
  if (!(await trackerReady())) return null;
  const { rows: [e] } = await pool.query(
    `insert into ad_entry (org_id, task_id, ad_team_id, made_on, editor_id, editor_name, title, category, persona, angle, format, source)
     select t.org_id, t.id, t.ad_team_id, (now() at time zone 'Asia/Kolkata')::date, t.editor_id, coalesce(ed.name, ''), t.title,
            coalesce(cp.name, cf.name),
            nullif(to_jsonb(t)->>'ad_persona', ''), nullif(to_jsonb(t)->>'ad_angle', ''), nullif(to_jsonb(t)->>'ad_format', ''), 'echo'
       from task t left join editor ed on ed.id = t.editor_id
       left join task_content_format cf on cf.id = t.content_format_id
       left join task_content_format cp on cp.id = cf.parent_id
      where t.id = $1 and t.task_type = 'ad'
     on conflict (task_id) where task_id is not null do nothing
     returning id, org_id`,
    [taskId],
  );
  if (!e) return null;
  await ensureTracker(e.org_id);
  // its own ADID is its number; an older task (or one made before the tracker
  // started) takes the next one, and its task takes the same ADID
  const { rows: [k] } = await pool.query("select ad_id from task where id = $1", [taskId]);
  const own = adidNoOf(k?.ad_id);
  const no = own ?? (await takeNumber(e.org_id));
  if (no != null) {
    await pool.query("update ad_entry set ad_no = $2 where id = $1", [e.id, no]);
    if (own == null) await pool.query("update task set ad_id = $2 where id = $1", [taskId, adNoWords(no)]);
  }
  // the ads it was already recorded as (Ad uploads) belong to the row
  await pool.query("update task_ad set entry_id = $2 where task_id = $1 and entry_id is null", [taskId, e.id]);
  return e.id;
}

// ---------------------------------------------------------------------------
// The rows, as the page reads them.

const ROW_SELECT = `
  select e.*, coalesce(e.ad_team_id, t.ad_team_id) as team_id, tm.name as team_name,
         t.status as task_status, coalesce(t.ad_id, t.tid) as task_ref, t.delivery_link as task_link,
         cf.name as type_name, ed.name as editor_now, ed.image_url as editor_image
    from ad_entry e
    left join task t on t.id = e.task_id
    left join ad_team tm on tm.id = coalesce(e.ad_team_id, t.ad_team_id)
    left join editor ed on ed.id = e.editor_id
    left join task_content_format cf on cf.id = t.content_format_id`;

const ymdOf = (d) => (d ? (d instanceof Date ? new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10) : String(d).slice(0, 10)) : null);
const num = (v) => (v == null ? null : Number(v));

// One row for the page: its details, its Animus numbers with their results,
// and the results shown — each from Animus (or an ad's own typed numbers) when
// there are any, else the row's typed ones.
export function shapeRow(e, ads, today) {
  const typed = {
    publishedOn: ymdOf(e.published_on), adStatus: e.ad_status ?? null, hookRate: num(e.hook_rate), holdRate: num(e.hold_rate),
    leads: e.leads ?? null, conversions: e.conversions ?? null, roas: num(e.roas),
  };
  // each Animus number with its results (res.source: who gave them — animus, or typed on the ad)
  const adRes = ads.map((a) => ({ id: a.id, ref: a.ad_ref, recordedBy: a.source, res: resultsOf(a) }));
  const fromAds = combine(adRes.filter((a) => a.res.source).map((a) => a.res));
  const animus = adRes.some((a) => a.res.source === "animus");
  const shown = {};
  const from = {};
  for (const k of Object.keys(typed)) {
    const v = fromAds?.[k];
    if (v != null) { shown[k] = v; from[k] = animus ? "animus" : "ad"; } else { shown[k] = typed[k]; from[k] = typed[k] != null ? "typed" : null; }
  }
  const status = e.status ?? null;
  return {
    id: e.id, adNo: e.ad_no, taskId: e.task_id, taskRef: e.task_ref ?? null, taskStatus: e.task_status ?? null, typeName: e.type_name ?? null,
    teamId: e.team_id ?? null, teamName: e.team_name ?? null,
    madeOn: ymdOf(e.made_on), editorId: e.editor_id, editorName: e.editor_now ?? (e.editor_name || null), editorImage: e.editor_image ?? null,
    title: e.title, category: e.category, persona: e.persona, angle: e.angle, format: e.format,
    rawLink: e.raw_link, link: e.link ?? e.task_link ?? null, status, notes: e.notes, source: e.source, sheetRow: e.sheet_row,
    ads: adRes.map((a) => ({ id: a.id, ref: a.ref, recordedBy: a.recordedBy, results: a.res.source ? a.res : null })),
    typed, shown, from, spend: fromAds?.spend ?? null, score: fromAds?.score ?? null, impressions: fromAds?.impressions ?? null,
    window: status === "Publish" ? windowWords(shown.publishedOn, today) : null,
    createdAt: e.created_at, updatedAt: e.updated_at,
  };
}

export async function rowsOf(orgId, today, where = "", params = []) {
  const { rows } = await pool.query(`${ROW_SELECT} where e.org_id = $1 ${where} order by e.ad_no desc nulls first, e.made_on desc nulls last, e.created_at desc`, [orgId, ...params]);
  const { rows: ads } = rows.length
    ? await pool.query("select * from task_ad where entry_id = any($1::uuid[]) order by created_at, ad_ref", [rows.map((r) => r.id)])
    : { rows: [] };
  const byEntry = new Map();
  for (const a of ads) byEntry.set(a.entry_id, [...(byEntry.get(a.entry_id) ?? []), a]);
  return rows.map((e) => shapeRow(e, byEntry.get(e.id) ?? [], today));
}

// ---------------------------------------------------------------------------
// A row's Animus numbers, set from what's typed: new ones recorded, missing
// ones taken out. An Animus number belongs to one row — within the row's team.

export async function setEntryAds({ orgId, entryId, refs, userId }) {
  const { rows: [e] } = await pool.query(
    `select e.id, e.task_id, coalesce(e.ad_team_id, t.ad_team_id) as team_id, t.channel_id
       from ad_entry e left join task t on t.id = e.task_id where e.id = $1 and e.org_id = $2`,
    [entryId, orgId],
  );
  if (!e) return { error: "No such row.", status: 404 };
  const want = [...new Map(refs.map(adRefOf).filter(Boolean).map((r) => [r.toLowerCase(), r])).values()];
  const { rows: have } = await pool.query("select id, ad_ref from task_ad where entry_id = $1", [entryId]);
  const haveSet = new Set(have.map((a) => a.ad_ref.toLowerCase()));
  const fresh = want.filter((r) => !haveSet.has(r.toLowerCase()));
  const scope = e.team_id ?? e.channel_id ?? null;
  if (fresh.length) {
    const { rows: taken } = await pool.query(
      `select a.ad_ref, coalesce('ADID ' || x.ad_no, coalesce(t.ad_id, t.tid)) as on_no, coalesce(x.title, t.title) as on_title
         from task_ad a left join ad_entry x on x.id = a.entry_id left join task t on t.id = a.task_id
        where a.org_id = $1 and coalesce(a.ad_team_id, a.workspace_id) is not distinct from $2::uuid and lower(a.ad_ref) = any($3::text[])
          and a.entry_id is distinct from $4::uuid`,
      [orgId, scope, fresh.map((r) => r.toLowerCase()), entryId],
    );
    if (taken.length) return { error: `${taken[0].ad_ref} is already on ${taken[0].on_no ?? "another row"}${taken[0].on_title ? ` “${taken[0].on_title}”` : ""}.`, status: 409 };
    await pool.query(
      `insert into task_ad (org_id, workspace_id, ad_team_id, task_id, entry_id, ad_ref, source, created_by)
       select $1, $2, $3, $4, $5, r, 'manual', $6 from unnest($7::text[]) as r`,
      [orgId, e.channel_id ?? null, e.team_id ?? null, e.task_id ?? null, entryId, userId, fresh],
    );
  }
  const wantSet = new Set(want.map((r) => r.toLowerCase()));
  const gone = have.filter((a) => !wantSet.has(a.ad_ref.toLowerCase())).map((a) => a.id);
  if (gone.length) await pool.query("delete from task_ad where id = any($1::uuid[])", [gone]);
  // recorded: Publish, unless the row already says otherwise
  if (fresh.length) await pool.query("update ad_entry set status = coalesce(status, 'Publish'), updated_at = now() where id = $1", [entryId]);
  return { added: fresh, removed: have.filter((a) => gone.includes(a.id)).map((a) => a.ad_ref) };
}

// ---------------------------------------------------------------------------
// Bringing in the sheet: the "Content Tracking" tab of the exported .xlsx, read
// by its header names (columns move about), each row as the sheet has it.

const HEADERS = {
  adId: ["ad id"], date: ["date"], editor: ["editor"], agency: ["agency", "team"], title: ["title"], category: ["category"],
  persona: ["persona"], angle: ["angle"], format: ["format"], raw: ["raw"], link: ["link"], hook: ["hook rate", "hook"],
  hold: ["hold rate", "hold"], leads: ["leads"], conversions: ["conversions", "conv"], roas: ["roas"], status: ["status"],
  adStatus: ["ad status"], publishedOn: ["published on", "published"], animus: ["animus id", "animus"], notes: ["notes"],
};

// a cell's words, whatever it holds: text, a link (its words may be styled), a formula's answer, a date
function valueText(v) {
  if (v == null) return "";
  if (typeof v !== "object") return String(v);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (Array.isArray(v.richText)) return v.richText.map((t) => t.text ?? "").join("");
  if ("text" in v) return valueText(v.text);
  if ("result" in v) return valueText(v.result);
  return "";
}
const cellText = (cell) => tidy(valueText(cell?.value));
function cellUrl(cell) {
  const v = cell?.value;
  if (v && typeof v === "object" && typeof v.hyperlink === "string") return v.hyperlink;
  const h = cell?.hyperlink;
  if (typeof h === "string" && /^https?:/i.test(h)) return h;
  const t = cellText(cell);
  return /^https?:\/\/\S+$/i.test(t) ? t : null;
}
function cellDate(cell) {
  let v = cell?.value;
  if (v && typeof v === "object" && "result" in v) v = v.result;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const t = cellText(cell);
  const d = t ? new Date(t) : null;
  return d && !Number.isNaN(d.getTime()) ? new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10) : null;
}
function cellNum(cell) {
  let v = cell?.value;
  if (v && typeof v === "object" && "result" in v) v = v.result;
  if (typeof v === "number" && Number.isFinite(v)) return v;
  const t = cellText(cell).replace(/[,₹×x%\s]/gi, "");
  if (!t) return null;
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return /%/.test(cellText(cell)) ? n / 100 : n;
}

// "AD109 / 131 / 178" → ["AD109", "AD131", "AD178"]; words that aren't numbers ("Book") come back as `other`.
export function animusRefsOf(text) {
  const refs = [];
  const other = [];
  for (const part of String(text ?? "").split(/[\/,;\n&+]+/).map(tidy).filter(Boolean)) {
    const m = part.match(/^(?:ad\s*)?0*(\d{1,5})$/i);
    if (m) refs.push(adRefOf(`AD${m[1]}`));
    else other.push(part);
  }
  return { refs, other };
}

// A value as the list has it ("long-term Medicines" → "Long-term medicines"), or as typed when it's new.
const inList = (list, v) => {
  const t = tidy(v);
  if (!t) return null;
  return list.find((x) => x.toLowerCase() === t.toLowerCase()) ?? t;
};

// The workbook's rows, ready to bring in, and what's worth saying about them.
export async function readSheet(buffer, lists) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets.find((w) => /content\s*tracking/i.test(w.name))
    ?? wb.worksheets.find((w) => {
      const heads = [];
      w.getRow(1).eachCell((c) => heads.push(cellText(c).toLowerCase()));
      return heads.includes("ad id") && heads.includes("editor");
    });
  if (!ws) return { error: "This file has no \"Content Tracking\" tab (or a tab with Ad ID and Editor columns)." };
  const col = {};
  ws.getRow(1).eachCell((c, i) => {
    const h = cellText(c).toLowerCase();
    for (const [k, names] of Object.entries(HEADERS)) if (col[k] == null && names.includes(h)) col[k] = i;
  });
  if (col.adId == null || col.editor == null) return { error: "The tab's first row needs Ad ID and Editor headers." };
  const at = (row, k) => (col[k] == null ? null : row.getCell(col[k]));
  const merged = Object.fromEntries(LIST_KEYS.map((k) => [k, [...lists[k]]]));
  const rows = [];
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const adText = cellText(at(row, "adId"));
    const title = cellText(at(row, "title"));
    const editor = cellText(at(row, "editor"));
    if (!adText && !title && !editor) continue;
    const pick = (k) => {
      const v = inList(merged[k], cellText(at(row, k)));
      if (v && !merged[k].some((x) => x.toLowerCase() === v.toLowerCase())) merged[k].push(v);
      return v;
    };
    const { refs, other } = animusRefsOf(cellText(at(row, "animus")));
    const status = inList(STATUSES, cellText(at(row, "status")));
    const adStatus = inList(AD_STATUSES, cellText(at(row, "adStatus")));
    const notes = [cellText(at(row, "notes")), other.length ? `Animus ID in the sheet: ${other.join(", ")}` : ""].filter(Boolean).join(" · ");
    rows.push({
      sheetRow: r, adNo: adNoOf(adText), adText, madeOn: cellDate(at(row, "date")), editor, agency: cellText(at(row, "agency")),
      title, category: pick("category"), persona: pick("persona"), angle: pick("angle"), format: pick("format"),
      rawLink: cellUrl(at(row, "raw")), link: cellUrl(at(row, "link")),
      hookRate: cellNum(at(row, "hook")), holdRate: cellNum(at(row, "hold")), leads: cellNum(at(row, "leads")),
      conversions: cellNum(at(row, "conversions")), roas: cellNum(at(row, "roas")),
      status: status && STATUSES.includes(status) ? status : null, adStatus: adStatus && AD_STATUSES.includes(adStatus) ? adStatus : null,
      publishedOn: cellDate(at(row, "publishedOn")), animus: refs, notes: notes || null,
    });
  }
  // what to tell the person before they bring it in
  const byNo = new Map();
  for (const x of rows) if (x.adNo != null) byNo.set(x.adNo, [...(byNo.get(x.adNo) ?? []), x]);
  const repeatedNos = [...byNo.entries()].filter(([, l]) => l.length > 1).map(([n, l]) => ({ adNo: n, rows: l.map((x) => x.sheetRow) }));
  const firstOwner = new Map();
  const sharedAnimus = [];
  for (const x of rows) {
    x.animusKept = [];
    for (const ref of x.animus) {
      const k = ref.toLowerCase();
      const owner = firstOwner.get(k);
      if (owner) {
        sharedAnimus.push({ ref, keptOn: owner.adText || `row ${owner.sheetRow}`, alsoOn: x.adText || `row ${x.sheetRow}` });
        x.notes = [x.notes, `Same Animus ad as ${owner.adText || `row ${owner.sheetRow}`} (${ref})`].filter(Boolean).join(" · ");
      } else {
        firstOwner.set(k, x);
        x.animusKept.push(ref);
      }
    }
  }
  const noNumber = rows.filter((x) => x.adNo == null).map((x) => x.sheetRow);
  const editors = [...rows.reduce((m, x) => (x.editor ? m.set(x.editor, (m.get(x.editor) ?? 0) + 1) : m), new Map()).entries()]
    .map(([name, count]) => ({ name, count }));
  const highest = Math.max(0, ...rows.map((x) => x.adNo ?? 0));
  const newValues = Object.fromEntries(LIST_KEYS.map((k) => [k, merged[k].filter((v) => !lists[k].some((x) => x.toLowerCase() === v.toLowerCase()))]));
  return { tab: ws.name, rows, editors, highest, repeatedNos, sharedAnimus, noNumber, lists: merged, newValues };
}

// The sheet's editor names against Echo's people: a best guess for each, left
// empty when it isn't clear ("Kamesh" → "Kamesh Kumar", "Rahul R" → "Rahul Ravi").
export function guessEditors(names, people) {
  const norm = (s) => tidy(s).toLowerCase();
  const toks = (s) => norm(s).split(" ").filter(Boolean);
  const lev = (a, b) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
    return d[a.length][b.length];
  };
  const out = {};
  for (const name of names) {
    const st = toks(name);
    let best = null;
    let tie = false;
    for (const p of people) {
      const pt = toks(p.name);
      let score = 0;
      if (norm(p.name) === norm(name)) score = 100;
      else if (st.length && st.length <= pt.length && st.every((t, i) => pt[i].startsWith(t))) score = 90 - (pt.length - st.length);
      else {
        const d = lev(st.join(""), pt.join(""));
        if (d <= 2 && st.join("").length >= 4) score = 80 - d * 5 + (pt.length === st.length ? 3 : 0);
      }
      if (!score) continue;
      if (!best || score > best.score) { best = { id: p.id, score }; tie = false; } else if (score === best.score) tie = true;
    }
    out[name] = best && !tie ? best.id : null;
  }
  return out;
}

// The rows brought in, all at once: numbers as the sheet has them, the
// counter carried on after the highest, and any approved ads that were waiting
// for their number numbered after that.
export async function importSheet({ orgId, userId, parsed, editorMap, teamId, lists }) {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("insert into ad_tracker (org_id) values ($1) on conflict (org_id) do nothing", [orgId]);
    const { rows: [t] } = await c.query("select next_no from ad_tracker where org_id = $1 for update", [orgId]);
    const { rows: [{ n: before }] } = await c.query("select count(*)::int as n from ad_entry where org_id = $1 and source = 'sheet'", [orgId]);
    if (before) { await c.query("rollback"); return { error: "The sheet is already in. Take its rows out first (Lists › Bring in again) to bring it in again.", status: 409 }; }
    let added = 0;
    let animus = 0;
    for (const x of parsed.rows) {
      const { rows: [e] } = await c.query(
        `insert into ad_entry (org_id, ad_no, ad_team_id, made_on, editor_id, editor_name, title, category, persona, angle, format,
                               raw_link, link, status, notes, published_on, ad_status, hook_rate, hold_rate, leads, conversions, roas,
                               source, sheet_row, created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,'sheet',$23,$24) returning id`,
        [orgId, x.adNo, teamId ?? null, x.madeOn, editorMap[x.editor] ?? null, x.editor, x.title, x.category, x.persona, x.angle, x.format,
          x.rawLink, x.link, x.status, x.notes, x.publishedOn, x.adStatus, x.hookRate, x.holdRate,
          x.leads == null ? null : Math.round(x.leads), x.conversions == null ? null : Math.round(x.conversions), x.roas, x.sheetRow, userId],
      );
      added++;
      for (const ref of x.animusKept) {
        // an Animus number already on an Echo task of the team: that task's row keeps it
        const { rowCount } = await c.query(
          `insert into task_ad (org_id, ad_team_id, entry_id, ad_ref, source, created_by)
           select $1, $2, $3, $4, 'manual', $5
            where not exists (select 1 from task_ad a where coalesce(a.ad_team_id, a.workspace_id) is not distinct from $2::uuid and lower(a.ad_ref) = lower($4))`,
          [orgId, teamId ?? null, e.id, ref, userId],
        );
        animus += rowCount;
      }
    }
    const next = Math.max(t?.next_no ?? 1, parsed.highest + 1);
    await c.query(
      "update ad_tracker set next_no = $2, lists = $3, imported_at = now(), imported_by = $4, updated_at = now() where org_id = $1",
      [orgId, next, JSON.stringify(lists), userId],
    );
    await c.query("commit");
    const numbered = await numberWaiting(orgId);
    return { added, animus, numbered, nextNo: next + numbered };
  } catch (err) {
    await c.query("rollback").catch(() => {});
    throw err;
  } finally {
    c.release();
  }
}

// ---------------------------------------------------------------------------
// The rows as an .xlsx, in the sheet's columns.

export async function workbookOf(rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Content Tracking", { views: [{ state: "frozen", ySplit: 1, xSplit: 1 }] });
  ws.columns = [
    { header: "Ad ID", key: "adNo", width: 10 }, { header: "Date", key: "madeOn", width: 12 }, { header: "Editor", key: "editor", width: 16 },
    { header: "Team", key: "team", width: 14 }, { header: "Title", key: "title", width: 40 }, { header: "Category", key: "category", width: 16 },
    { header: "Persona", key: "persona", width: 22 }, { header: "Angle", key: "angle", width: 22 }, { header: "Format", key: "format", width: 18 },
    { header: "Raw", key: "raw", width: 12 }, { header: "Link", key: "link", width: 12 }, { header: "Hook rate", key: "hook", width: 10 },
    { header: "Hold rate", key: "hold", width: 10 }, { header: "Leads", key: "leads", width: 8 }, { header: "Conversions", key: "conv", width: 12 },
    { header: "ROAS", key: "roas", width: 8 }, { header: "Status", key: "status", width: 10 }, { header: "Ad Status", key: "adStatus", width: 10 },
    { header: "Due Week Data", key: "window", width: 16 }, { header: "Published On", key: "publishedOn", width: 13 },
    { header: "Animus ID", key: "animus", width: 18 }, { header: "Echo task", key: "task", width: 12 }, { header: "Notes", key: "notes", width: 40 },
  ];
  ws.getRow(1).font = { bold: true };
  const asDate = (ymd) => (ymd ? new Date(`${ymd}T00:00:00Z`) : null);
  for (const r of rows) {
    const row = ws.addRow({
      adNo: adNoWords(r.adNo) ?? "", madeOn: asDate(r.madeOn), editor: r.editorName ?? "", team: r.teamName ?? "", title: r.title,
      category: r.category ?? "", persona: r.persona ?? "", angle: r.angle ?? "", format: r.format ?? "",
      raw: r.rawLink ? { text: "Raw", hyperlink: r.rawLink } : "", link: r.link ? { text: adNoWords(r.adNo) ?? "Link", hyperlink: r.link } : "",
      hook: r.shown.hookRate, hold: r.shown.holdRate, leads: r.shown.leads, conv: r.shown.conversions, roas: r.shown.roas,
      status: r.status ?? "", adStatus: r.shown.adStatus ?? "", window: r.window ?? "", publishedOn: asDate(r.shown.publishedOn),
      animus: r.ads.map((a) => a.ref).join(" / "), task: r.taskRef ?? "", notes: r.notes ?? "",
    });
    row.getCell("madeOn").numFmt = "dd-mmm-yyyy";
    row.getCell("publishedOn").numFmt = "dd-mmm-yyyy";
    row.getCell("hook").numFmt = "0%";
    row.getCell("hold").numFmt = "0%";
  }
  ws.autoFilter = { from: "A1", to: "W1" };
  return Buffer.from(await wb.xlsx.writeBuffer());
}
