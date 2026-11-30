import { createHash, randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { pool } from "../db.js";
import { hasColumn } from "../schema-flags.js";
import { isOrgAdmin } from "../permissions.js";
import { mayPage, NOT_YOUR_PAGE } from "../page-access.js";
import { positionKey } from "../attendance.js";
import { logActivity } from "../activity.js";
import { capHours, effectiveCapacity, plannedByEditor } from "./goals.js";
import { pushToOrg, pushToUser } from "./chat.js";
import { KINDS, POD_MAX_PEOPLE, WORK_KINDS, emptyStructure, podMaxOf, prune, sortedPods, validate } from "../pod-model.js";

// Pods (Team Metrix's Structure, in Echo): how the team is organised, one
// structure per month (the month picker picks the structure, so November's pods
// stay November's however December is rearranged). The channels are Echo's
// channels and Ads teams; the people are the Team › Roster, with their position,
// their capacity (Goals › capacity) and the hours their goals need. The rules
// and checks are pod-model.js. Everyone whose position has Pods (Settings › Page
// access) sees them; the Admins and the Super Admin change them. Nothing else in
// Echo reads pods yet: goals, scoring and leads are as they were.
//   GET  /pods?month=YYYY-MM   { ready, month, months, canEdit, version, structure, people, channels, checks, prev }
//   PUT  /pods                 { month, version, structure } the whole month's structure, saved as one
//                              (409 with the latest when someone else saved in between)
//   POST /pods/copy            { from, to } a month's structure into an empty month
export const podsRouter = Router();

const NEEDS_DB = "Pods needs a database update first — ask whoever runs the database to apply 20261124120000_pods.";
const NOT_ADMIN = "Changing pods is for the Admins and the Super Admin.";
const ready = () => hasColumn("pod_channel", "crew");
// a pod's kinds of work (20261124150000_pod_kinds)
const kindsReady = () => hasColumn("pod", "work_kinds");
const isAdmin = async (req) => req.role === "admin" || isOrgAdmin(req.orgId, req.user.sub);
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const thisMonth = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7);
const prevMonthOf = (m) => { const [y, mo] = m.split("-").map(Number); const d = new Date(Date.UTC(y, mo - 2, 1)); return d.toISOString().slice(0, 7); };
const first = (m) => `${m}-01`;
const keyOf = (r) => (r.channel_id ? `c:${r.channel_id}` : `a:${r.ad_team_id}`);

// The team: active people on the roster (viewers aren't on it), with what a pod needs to know.
async function teamFor(orgId, month) {
  const [{ rows }, own, team, planned] = await Promise.all([
    pool.query(`select id, name, image_url as "imageUrl", designation from editor where org_id = $1 and active order by lower(name)`, [orgId]),
    pool.query("select editor_id, working_days, hours_per_day from editor_capacity where org_id = $1 and period_month = $2 and editor_id is not null", [orgId, first(month)]),
    effectiveCapacity(orgId, null, first(month)),
    // their goals' hours, as Set goals adds them up (an old goal on a type switched off doesn't count)
    plannedByEditor(orgId, first(month)),
  ]);
  const capOf = new Map(own.rows.map((r) => [r.editor_id, capHours(r)]));
  const goalOf = new Map([...planned].map(([id, p]) => [id, p.hours]));
  const kindsOf = new Map([...planned].map(([id, p]) => [id, p.kinds]));
  return rows
    .filter((e) => String(e.designation || "").trim().toLowerCase() !== "viewer")
    .map((e) => {
      const pos = positionKey(e.designation);
      const title = String(e.designation || "").trim().toLowerCase();
      return {
        id: e.id, name: e.name, imageUrl: e.imageUrl, designation: e.designation || "Editor",
        // Senior: a Senior Editor or anyone above; oversees: a Manager or Asst. Manager (looks after every pod)
        senior: !!pos || title === "senior editor", oversees: pos === "manager" || pos === "asstManager",
        // exact, so a % works out as Set goals' does (the page rounds them for showing)
        capacityHours: capOf.get(e.id) ?? capHours(team), goalHours: goalOf.get(e.id) ?? 0,
        // the kinds of work their goals this month are in (a goal outside their pod's is a warning)
        goalKinds: kindsOf.get(e.id) ?? [],
      };
    });
}

// The channels a pod can hold: Echo's channels, then the Ads teams.
async function channelsFor(orgId) {
  const [ch, ads] = await Promise.all([
    pool.query("select id, name from workspace where org_id = $1 order by lower(name)", [orgId]),
    (await hasColumn("ad_team", "id"))
      ? pool.query("select id, name from ad_team where org_id = $1 and active order by sort_order, lower(name)", [orgId])
      : { rows: [] },
  ]);
  return [
    ...ch.rows.map((r) => ({ key: `c:${r.id}`, kind: "channel", name: r.name })),
    ...ads.rows.map((r) => ({ key: `a:${r.id}`, kind: "ads", name: r.name })),
  ];
}

// One after another: while saving, `db` is the one connection holding the lock
async function readStructure(db, orgId, month) {
  const pods = await db.query(`select id, name, kind, color, description, sort_order as "sortOrder", ${(await kindsReady()) ? "work_kinds" : "null::text[]"} as "workKinds" from pod where org_id = $1 and month = $2`, [orgId, first(month)]);
  const members = await db.query("select editor_id, pod_id, roles from pod_member where org_id = $1 and month = $2", [orgId, first(month)]);
  const channels = await db.query("select channel_id, ad_team_id, pod_id, owner_id, backup_id, owner_pct::float as owner_pct, crew from pod_channel where org_id = $1 and month = $2", [orgId, first(month)]);
  const s = emptyStructure();
  s.pods = pods.rows;
  for (const r of members.rows) s.members[r.editor_id] = { podId: r.pod_id, roles: r.roles ?? [] };
  for (const r of channels.rows) s.channels[keyOf(r)] = { podId: r.pod_id, ownerId: r.owner_id, backupId: r.backup_id, ownerPct: r.owner_pct, crew: r.crew ?? [] };
  return prune(s);
}

// A fingerprint of what's saved, so two people saving at once can't silently undo each other.
function versionOf(s) {
  const pods = sortedPods(s).map((p) => [p.id, p.name, p.kind, p.color, p.description, p.sortOrder, p.workKinds ?? null]);
  const members = Object.keys(s.members).sort().map((k) => [k, s.members[k].podId, [...s.members[k].roles].sort()]);
  const channels = Object.keys(s.channels).sort().map((k) => { const c = s.channels[k]; return [k, c.podId, c.ownerId, c.backupId, c.ownerPct, c.crew]; });
  return createHash("sha1").update(JSON.stringify([pods, members, channels])).digest("hex").slice(0, 16);
}

async function payload(req, month) {
  const [structure, people, channels, canEdit, months, prev] = await Promise.all([
    readStructure(pool, req.orgId, month), teamFor(req.orgId, month), channelsFor(req.orgId), isAdmin(req),
    pool.query("select distinct to_char(month, 'YYYY-MM') as m from pod where org_id = $1 order by 1 desc", [req.orgId]),
    pool.query("select count(*)::int as n from pod where org_id = $1 and month = $2", [req.orgId, first(prevMonthOf(month))]),
  ]);
  // each pod's chat (Team Chat), while it's there; its look (emoji, cover); and the caller, to know which pod they lead
  const [chats, meRow, looks] = await Promise.all([
    (await hasColumn("pod", "chat_channel_id"))
      ? pool.query(
        `select p.id, p.chat_channel_id from pod p join chat_channel c on c.id = p.chat_channel_id and c.archived_at is null
          where p.org_id = $1 and p.month = $2`,
        [req.orgId, first(month)],
      ).then((r) => Object.fromEntries(r.rows.map((x) => [x.id, x.chat_channel_id])))
      : {},
    pool.query("select editor_id from app_user where id = $1", [req.user.sub]),
    (await hasColumn("pod", "cover"))
      ? pool.query(
        `select id, emoji, cover, ${(await hasColumn("pod", "picture")) ? "substr(md5(picture), 1, 12)" : "null"} as pic
           from pod where org_id = $1 and month = $2`,
        [req.orgId, first(month)],
      ).then((r) => Object.fromEntries(r.rows.map((x) => [x.id, { emoji: x.emoji, cover: x.cover, pic: x.pic }])))
      : {},
  ]);
  // the most people a pod may have (Settings › Workspace › People in a pod; 2 till it's set)
  const maxPeople = (await hasColumn("org", "settings"))
    ? podMaxOf((await pool.query("select settings from org where id = $1", [req.orgId])).rows[0]?.settings)
    : POD_MAX_PEOPLE;
  return {
    ready: true, month, months: months.rows.map((r) => r.m), canEdit: !!canEdit, version: versionOf(structure),
    chats, looks, meEditorId: meRow.rows[0]?.editor_id ?? null,
    structure, people, channels, maxPeople,
    // an Ads team says so in the checks (Longer Life the channel, Longer Life the Ads team)
    checks: validate({ struct: structure, people, channels: channels.map((c) => (c.kind === "ads" ? { ...c, name: `${c.name} (ad brand)` } : c)), maxPeople }),
    prev: { month: prevMonthOf(month), pods: prev.rows[0].n },
  };
}

// The month's structure replaced by this one (already pruned), in one go. A pod
// that stays is changed in place, so what hangs on it (its pod goals) stays too;
// a pod left out is deleted, and its goals with it.
async function writeStructure(c, orgId, month, s) {
  await c.query("delete from pod_channel where org_id = $1 and month = $2", [orgId, first(month)]);
  await c.query("delete from pod_member where org_id = $1 and month = $2", [orgId, first(month)]);
  await c.query("delete from pod where org_id = $1 and month = $2 and not (id = any($3::uuid[]))", [orgId, first(month), s.pods.map((p) => p.id)]);
  // names first set aside, so two pods can swap names without tripping over each other
  await c.query("update pod set name = id::text where org_id = $1 and month = $2", [orgId, first(month)]);
  const withKinds = await kindsReady();
  for (const p of s.pods) {
    const { rowCount } = await c.query(
      `insert into pod (id, org_id, month, name, kind, color, description, sort_order${withKinds ? ", work_kinds" : ""})
       values ($1, $2, $3, $4, $5, $6, $7, $8${withKinds ? ", $9" : ""})
       on conflict (id) do update set name = excluded.name, kind = excluded.kind, color = excluded.color,
         description = excluded.description, sort_order = excluded.sort_order${withKinds ? ", work_kinds = excluded.work_kinds" : ""}
       where pod.org_id = excluded.org_id and pod.month = excluded.month`,
      [p.id, orgId, first(month), p.name, p.kind, p.color, p.description, p.sortOrder, ...(withKinds ? [p.workKinds ?? null] : [])],
    );
    // the id is another month's or workspace's pod
    if (!rowCount) throw Object.assign(new Error("pod id taken"), { code: "23503" });
  }
  for (const [id, m] of Object.entries(s.members)) {
    await c.query("insert into pod_member (org_id, month, editor_id, pod_id, roles) values ($1, $2, $3, $4, $5)", [orgId, first(month), id, m.podId, m.roles]);
  }
  for (const [key, ch] of Object.entries(s.channels)) {
    const id = key.slice(2), isAds = key.startsWith("a:");
    await c.query(
      `insert into pod_channel (org_id, month, channel_id, ad_team_id, pod_id, owner_id, backup_id, owner_pct, crew)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [orgId, first(month), isAds ? null : id, isAds ? id : null, ch.podId, ch.ownerId, ch.backupId, ch.ownerPct, ch.crew],
    );
  }
}

// Saves under a lock for that month, so saves don't interleave. `make(current)`
// returns the structure to save, or { error, status } to stop.
async function save(req, month, make) {
  const people = (await teamFor(req.orgId, month)).map((p) => p.id);
  const channelKeys = (await channelsFor(req.orgId)).map((ch) => ch.key);
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("select pg_advisory_xact_lock(hashtext($1))", [`pods:${req.orgId}:${month}`]);
    const current = await readStructure(c, req.orgId, month);
    const next = await make(current);
    if (next?.error) { await c.query("rollback"); return next; }
    await writeStructure(c, req.orgId, month, prune(next, { people, channelKeys }));
    await c.query("commit");
  } catch (err) {
    await c.query("rollback").catch(() => {});
    if (err.code === "23505") return { status: 409, error: "Two pods can't share a name in the same month." };
    if (err.code === "23503") return { status: 400, error: "Something in that change no longer exists. Reload the page." };
    throw err;
  } finally {
    c.release();
  }
  // other open Pods pages show it at once
  pushToOrg(req.orgId, { type: "pods-update", month });
  return null;
}

podsRouter.get("/pods", async (req, res, next) => {
  try {
    if (!(await mayPage(req, "pods", "see", true))) return res.status(403).json({ error: NOT_YOUR_PAGE });
    const month = MONTH.test(String(req.query.month ?? "")) ? String(req.query.month) : thisMonth();
    if (!(await ready())) return res.json({ ready: false, month });
    res.json(await payload(req, month));
  } catch (err) { next(err); }
});

const Id = z.string().uuid();
const Structure = z.object({
  pods: z.array(z.object({
    id: Id, name: z.string().trim().min(1, "Give the pod a name.").max(40, "Keep the pod's name under 40 characters."),
    kind: z.enum(KINDS), color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Pick a colour."),
    description: z.string().max(300, "Keep the description under 300 characters.").default(""), sortOrder: z.number().int().min(0).max(1000),
    workKinds: z.array(z.enum(WORK_KINDS)).max(4).nullable().optional(),
  })).max(40, "That's more pods than a month can hold."),
  members: z.record(Id, z.object({ podId: Id, roles: z.array(z.string().max(20)).max(10) })),
  channels: z.record(z.string().regex(/^[ca]:[0-9a-f-]{36}$/), z.object({
    podId: Id.nullable(), ownerId: Id.nullable(), backupId: Id.nullable(), ownerPct: z.number().min(0).max(100), crew: z.array(Id).max(80),
  })),
});
const SaveBody = z.object({ month: z.string().regex(MONTH, "Pick a month."), version: z.string().max(64).nullable(), structure: Structure }).strict();

podsRouter.put("/pods", async (req, res, next) => {
  const parsed = SaveBody.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "That couldn't be read." });
  const { month, version, structure } = parsed.data;
  try {
    if (!(await ready())) return res.status(409).json({ error: NEEDS_DB });
    if (!(await isAdmin(req))) return res.status(403).json({ error: NOT_ADMIN });
    const out = await save(req, month, (current) => (version !== versionOf(current)
      ? { status: 409, error: "Someone else changed these pods just now. You're seeing their changes; make yours again." }
      : structure));
    if (out) return res.status(out.status).json({ error: out.error, ...(out.status === 409 ? { latest: await payload(req, month) } : {}) });
    // each pod's chat follows its name and its people (this month's pods, and later months')
    if (month >= thisMonth() && (await chatReady())) {
      const { rows } = await pool.query("select id from pod where org_id = $1 and month = $2 and chat_channel_id is not null", [req.orgId, first(month)]);
      for (const r of rows) await syncPodChat(req.orgId, r.id);
    }
    res.json(await payload(req, month));
  } catch (err) { next(err); }
});

const CopyBody = z.object({ from: z.string().regex(MONTH), to: z.string().regex(MONTH) }).strict();
podsRouter.post("/pods/copy", async (req, res, next) => {
  const parsed = CopyBody.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Pick the months." });
  const { from, to } = parsed.data;
  try {
    if (!(await ready())) return res.status(409).json({ error: NEEDS_DB });
    if (!(await isAdmin(req))) return res.status(403).json({ error: NOT_ADMIN });
    if (from === to) return res.status(400).json({ error: "Pick another month to copy from." });
    const source = await readStructure(pool, req.orgId, from);
    if (!source.pods.length) return res.status(400).json({ error: "That month has no pods to copy." });
    // the same pods with new ids, so each month stays its own
    const ids = new Map(source.pods.map((p) => [p.id, randomUUID()]));
    const out = await save(req, to, (current) => {
      if (current.pods.length) return { status: 409, error: "This month already has pods. Delete them first to copy another month's." };
      return {
        pods: source.pods.map((p) => ({ ...p, id: ids.get(p.id) })),
        members: Object.fromEntries(Object.entries(source.members).map(([k, m]) => [k, { ...m, podId: ids.get(m.podId) }])),
        channels: Object.fromEntries(Object.entries(source.channels).map(([k, ch]) => [k, { ...ch, podId: ch.podId ? ids.get(ch.podId) : null }])),
      };
    });
    if (out) return res.status(out.status).json({ error: out.error });
    // their look carries on
    if (await hasColumn("pod", "cover")) {
      for (const [was, now] of ids) {
        const cols = (await hasColumn("pod", "picture")) ? "emoji, cover, picture" : "emoji, cover";
        await pool.query(`update pod set (${cols}) = (select ${cols} from pod where id = $1) where id = $2`, [was, now]);
      }
    }
    // the same chats carry on
    if (await chatReady()) {
      for (const [was, now] of ids) {
        await pool.query("update pod set chat_channel_id = (select chat_channel_id from pod where id = $1) where id = $2", [was, now]);
      }
    }
    // their pod goals come too: the goals and targets, not the numbers
    if (await hasColumn("pod_goal", "r2_actual")) {
      for (const [was, now] of ids) {
        await pool.query(
          `insert into pod_goal (org_id, pod_id, month, name, kind, target, unit_value, sort_order, updated_by)
           select org_id, $2, $3::date, name, kind, target, unit_value, sort_order, $4 from pod_goal where org_id = $5 and pod_id = $1`,
          [was, now, first(to), req.user.sub, req.orgId],
        );
      }
    }
    await logActivity({
      orgId: req.orgId, actorId: req.user.sub, verb: "pods_copied", entityType: "pod", entityId: null,
      summary: `Copied the pods from ${from} into ${to}`,
    });
    res.status(201).json(await payload(req, to));
  } catch (err) { next(err); }
});

// ---------------------------------------------------------------------------
// The pod's own name and chat. Its lead (Pods: the Pod lead role) can rename it
// and make its chat, as the admins can; the name is the pod's, so it shows the
// same everywhere (Pods, Pod goals, Lead goals, Set goals, its chat). The chat
// is a private Team Chat channel for the pod's people, kept in step with the
// pod this month: its name follows the pod's, people who join the pod are added,
// people who leave are taken out (never whoever made it, nor an admin).
//   PATCH /pods/:id/name   { month, name }
//   POST  /pods/:id/chat   { month } → { channelId } (made if there's none yet)
const chatReady = () => hasColumn("pod", "chat_channel_id");
const NEEDS_CHAT_DB = "Pod chats need a database update first — ask whoever runs the database to apply 20261124180000_pod_chat.";
// Team Chat's channel names: lowercase letters, numbers and dashes ("Pod D - Floater" → pod-d-floater)
const chatSlug = (name) => (String(name).trim().toLowerCase().replace(/[^a-z0-9_]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "pod");

async function podForCaller(req, podId, month) {
  if (!z.string().uuid().safeParse(podId).success) return null;
  const { rows: [pod] } = await pool.query("select id, name, month from pod where id = $1 and org_id = $2 and month = $3", [podId, req.orgId, first(month)]);
  if (!pod) return null;
  const [admin, roles] = await Promise.all([
    isAdmin(req),
    pool.query(
      `select pm.roles from pod_member pm join app_user u on u.editor_id = pm.editor_id
        where pm.pod_id = $1 and u.id = $2`,
      [podId, req.user.sub],
    ).then((r) => r.rows[0]?.roles ?? null),
  ]);
  // member: anyone in the pod; lead: its lead
  return { pod, admin, member: roles !== null, lead: (roles ?? []).includes("lead") };
}

// the logins of the pod's people
async function podUsers(podId) {
  const { rows } = await pool.query(
    "select u.id from pod_member pm join app_user u on u.editor_id = pm.editor_id and u.active where pm.pod_id = $1",
    [podId],
  );
  return rows.map((r) => r.id);
}

// a channel name nobody else in the workspace has: the pod's, else with -pod, -2, -3…
async function freeChatName(orgId, base, exceptId = null) {
  for (const name of [base, `${base}-pod`.slice(0, 40), ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => `${base.slice(0, 37)}-${n}`)]) {
    const { rowCount } = await pool.query(
      "select 1 from chat_channel where org_id = $1 and kind = 'channel' and lower(name) = lower($2) and id is distinct from $3",
      [orgId, name, exceptId],
    );
    if (!rowCount) return name;
  }
  return `${base.slice(0, 31)}-${Date.now().toString(36).slice(-8)}`;
}

// The pod's chat in step with the pod: its name and its people.
async function syncPodChat(orgId, podId) {
  if (!(await chatReady())) return;
  const { rows: [pod] } = await pool.query("select name, chat_channel_id from pod where id = $1 and org_id = $2", [podId, orgId]);
  if (!pod?.chat_channel_id) return;
  const { rows: [chan] } = await pool.query("select id, name, created_by, archived_at from chat_channel where id = $1", [pod.chat_channel_id]);
  if (!chan || chan.archived_at) return;
  const touched = new Set();
  const want = chatSlug(pod.name);
  if (chan.name !== want) {
    const name = await freeChatName(orgId, want, chan.id);
    if (name !== chan.name) await pool.query("update chat_channel set name = $2 where id = $1", [chan.id, name]);
  }
  const users = await podUsers(podId);
  const { rows: had } = await pool.query("select user_id from chat_member where channel_id = $1", [chan.id]);
  const inNow = new Set(had.map((r) => r.user_id));
  const add = users.filter((u) => !inNow.has(u));
  if (add.length) await pool.query("insert into chat_member (channel_id, user_id) select $1, unnest($2::uuid[]) on conflict do nothing", [chan.id, add]);
  add.forEach((u) => touched.add(u));
  for (const u of inNow) {
    if (users.includes(u) || u === chan.created_by || (await isOrgAdmin(orgId, u))) continue;
    await pool.query("delete from chat_member where channel_id = $1 and user_id = $2", [chan.id, u]);
    touched.add(u);
  }
  // everyone in it (and anyone just taken out) sees the change in Team Chat
  for (const u of new Set([...users, ...touched])) pushToUser(u, { type: "channels" });
}

podsRouter.patch("/pods/:id/name", async (req, res, next) => {
  const parsed = z.object({ month: z.string().regex(MONTH), name: z.string().trim().min(1, "Give the pod a name.").max(40, "Keep the pod's name under 40 characters.") }).strict().safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "That couldn't be read." });
  const { month, name } = parsed.data;
  try {
    if (!(await ready())) return res.status(409).json({ error: NEEDS_DB });
    const who = await podForCaller(req, req.params.id, month);
    if (!who) return res.status(404).json({ error: "That pod isn't in this month's Pods." });
    if (!who.admin && !who.lead) return res.status(403).json({ error: "Only the pod's lead and the admins can rename it." });
    try {
      await pool.query("update pod set name = $2 where id = $1", [who.pod.id, name]);
    } catch (err) {
      if (err.code === "23505") return res.status(409).json({ error: "Another pod this month already has that name." });
      throw err;
    }
    // the chat follows the name while it's this month's pod
    if (month >= thisMonth()) await syncPodChat(req.orgId, who.pod.id);
    await logActivity({
      orgId: req.orgId, actorId: req.user.sub, verb: "pod_renamed", entityType: "pod", entityId: who.pod.id,
      summary: `Renamed the pod ${who.pod.name} to ${name}`,
    });
    pushToOrg(req.orgId, { type: "pods-update", month });
    res.json(await payload(req, month));
  } catch (err) { next(err); }
});

podsRouter.post("/pods/:id/chat", async (req, res, next) => {
  const parsed = z.object({ month: z.string().regex(MONTH) }).strict().safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Pick the month." });
  const { month } = parsed.data;
  try {
    if (!(await ready()) || !(await chatReady())) return res.status(409).json({ error: NEEDS_CHAT_DB });
    const who = await podForCaller(req, req.params.id, month);
    if (!who) return res.status(404).json({ error: "That pod isn't in this month's Pods." });
    const { rows: [linked] } = await pool.query(
      `select c.id from pod p join chat_channel c on c.id = p.chat_channel_id and c.archived_at is null where p.id = $1`,
      [who.pod.id],
    );
    if (linked) {
      await syncPodChat(req.orgId, who.pod.id);
      return res.json({ channelId: linked.id });
    }
    if (!who.admin && !who.lead) return res.status(403).json({ error: "Only the pod's lead and the admins can make its chat." });
    const name = await freeChatName(req.orgId, chatSlug(who.pod.name));
    const members = new Set([req.user.sub, ...(await podUsers(who.pod.id))]);
    const c = await pool.connect();
    let channelId;
    try {
      await c.query("begin");
      ({ rows: [{ id: channelId }] } = await c.query(
        `insert into chat_channel (org_id, kind, name, topic, is_private, created_by)
         values ($1, 'channel', $2, $3, true, $4) returning id`,
        [req.orgId, name, `${who.pod.name}: everyone in the pod (Pods)`, req.user.sub],
      ));
      await c.query("insert into chat_member (channel_id, user_id) select $1, unnest($2::uuid[]) on conflict do nothing", [channelId, [...members]]);
      // this month's pod and any later month's copy of it (same name) share the chat
      await c.query(
        `update pod set chat_channel_id = $1 where org_id = $2 and (id = $3 or (month > $4 and lower(name) = lower($5) and chat_channel_id is null))`,
        [channelId, req.orgId, who.pod.id, first(month), who.pod.name],
      );
      await c.query("commit");
    } catch (err) {
      await c.query("rollback").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
    for (const u of members) pushToUser(u, { type: "channels" });
    await logActivity({
      orgId: req.orgId, actorId: req.user.sub, verb: "pod_chat_made", entityType: "pod", entityId: who.pod.id,
      summary: `Made #${name}, the chat for ${who.pod.name}`,
    });
    pushToOrg(req.orgId, { type: "pods-update", month });
    res.status(201).json({ channelId });
  } catch (err) { next(err); }
});

// ---------------------------------------------------------------------------
// A pod's look: anyone in the pod (or an admin) decorates it — an emoji and a cover
// pattern on its banner, its colour, its tagline (the pod's description), and a
// picture (a team photo or drawing, shrunk in the browser, kept as a data URL).
//   PATCH /pods/:id/look   { month, emoji?, cover?, color?, description?, picture? }
//   GET   /pods/:id/picture  { picture }  (the payload's looks[id].pic stamps it)
const lookReady = () => hasColumn("pod", "cover");
const PICTURE_MAX = 600000; // the column's check too (20261124200000_pod_picture)
const COVERS = ["glow", "waves", "dots", "stripes", "plain"];
const LookBody = z.object({
  month: z.string().regex(MONTH),
  emoji: z.string().trim().max(16, "Pick one emoji.").nullable().optional(),
  cover: z.enum(COVERS).nullable().optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Pick a colour.").optional(),
  description: z.string().trim().max(120, "Keep the tagline under 120 characters.").optional(),
  picture: z.string()
    .max(PICTURE_MAX, "That picture is too big. Try a smaller one.")
    .regex(/^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/]+=*$/, "That isn't a picture Echo can show.")
    .nullable().optional(),
}).strict();

podsRouter.patch("/pods/:id/look", async (req, res, next) => {
  const parsed = LookBody.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "That couldn't be read." });
  const d = parsed.data;
  try {
    if (!(await ready()) || !(await lookReady())) return res.status(409).json({ error: "Decorating pods needs a database update first — ask whoever runs the database to apply 20261124190000_pod_look." });
    const who = await podForCaller(req, req.params.id, d.month);
    if (!who) return res.status(404).json({ error: "That pod isn't in this month's Pods." });
    if (!who.admin && !who.member) return res.status(403).json({ error: "Only the pod's own people and the admins can decorate it." });
    if (d.picture !== undefined && !(await hasColumn("pod", "picture"))) return res.status(409).json({ error: "Pod pictures need a database update first — ask whoever runs the database to apply 20261124200000_pod_picture." });
    const sets = [], vals = [who.pod.id];
    const set = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    if (d.emoji !== undefined) set("emoji", d.emoji || null);
    if (d.cover !== undefined) set("cover", d.cover);
    if (d.color !== undefined) set("color", d.color.toLowerCase());
    if (d.description !== undefined) set("description", d.description);
    if (d.picture !== undefined) set("picture", d.picture);
    if (sets.length) await pool.query(`update pod set ${sets.join(", ")} where id = $1`, vals);
    pushToOrg(req.orgId, { type: "pods-update", month: d.month });
    res.json(await payload(req, d.month));
  } catch (err) { next(err); }
});

// a pod's picture; whoever can see Pods can see it. ?v= is its stamp, so it caches.
podsRouter.get("/pods/:id/picture", async (req, res, next) => {
  try {
    if (!(await mayPage(req, "pods", "see", true))) return res.status(403).json({ error: NOT_YOUR_PAGE });
    if (!z.string().uuid().safeParse(req.params.id).success || !(await hasColumn("pod", "picture"))) return res.status(404).json({ error: "No picture." });
    const { rows: [row] } = await pool.query("select picture from pod where id = $1 and org_id = $2", [req.params.id, req.orgId]);
    if (!row?.picture) return res.status(404).json({ error: "No picture." });
    res.set("Cache-Control", "private, max-age=31536000, immutable");
    res.json({ picture: row.picture });
  } catch (err) { next(err); }
});
