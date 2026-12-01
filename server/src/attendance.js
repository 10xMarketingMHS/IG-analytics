import { pool } from "./db.js";
import { hasColumn } from "./schema-flags.js";
import { isOrgAdmin } from "./permissions.js";
import { logActivity } from "./activity.js";
import { normalizeCalendar } from "./work-calendar.js";
import { LEAVE_DEFAULTS, monthFrozen } from "./leave-math.js";

// Attendance — Start of day check-in and the late / no-SOD / absent rules.
// Office hours come from the work calendar (Settings › General); the rules
// from Settings › Attendance (org.settings.attendance). Everything runs on
// India time. The server sleeps when idle, so nothing waits on a timer: the
// no-SOD alert and the auto-absent mark are applied the first time Echo is
// used after their time (syncAttendance), the same way a forgotten End Work is
// closed. See migration 20261025120000_attendance.sql.

export const ATTENDANCE_DEFAULTS = {
  requireSod: true,
  graceMinutes: 10,
  noSodAlertAt: "09:30",
  // Not in by halfDayAt: a half-day absence; still not in by autoAbsentAt:
  // absent (neither costs points). A morning permission can cover a late start
  // before halfDayAt (see permissionFrom below).
  halfDayAt: "11:30",
  autoAbsentAt: "13:30",
  autoAbsentEnabled: true,
  // Permissions a month (morning: come in late; evening: leave early).
  permissionsPerMonth: 2,
  // The morning permission time: in after permissionFrom, up to permissionUntil
  // (10:31–11:15 AM), a permission is used by itself while one is left. A late
  // start before that stays late, unless the person chooses to use one
  // (chooseMorningPermission) or asked for one ahead.
  permissionFrom: "10:30",
  permissionUntil: "11:15",
  // The evening permission time, in minutes before closing: End day from 2
  // hours up to 15 minutes before closing (4:00–5:45 PM with a 6 PM close;
  // Saturdays by their own closing) asks whether they're going out on a
  // permission. Earlier than that, no permission covers it.
  eveningFromMins: 120,
  eveningUntilMins: 15,
  requireEodNote: true,
  allowCorrections: true,
  // Late points by how late (minutes after opening): each band up to its
  // minutes, the last until the half-day time. With the office opening at 9:00
  // and 10 minutes' grace: 9:11–9:30 AM 3 points, to 10:30 AM 5, to the
  // half-day time 6. They come off the overall score (Earned + Discipline);
  // half-day absent and absent cost none. Only a Super Admin changes them.
  lateBands: [{ upTo: 30, pts: 3 }, { upTo: 90, pts: 5 }, { upTo: null, pts: 6 }],
  deductCapacity: true,
  // Who besides admins sees the whole team's attendance (Team today, Team ›
  // Attendance, the lead actions), by position. Only a Super Admin changes it.
  teamView: { manager: true, asstManager: true, teamLead: true },
  // Leave (leave-math.js): CL notice in working days, the short-notice cut a
  // request, the cut a day for unpaid leave, and when counting started (a
  // manager presses Start counting once the starting allowances are set).
  leave: LEAVE_DEFAULTS,
};

export function normalizeAttendance(a) {
  const src = a && typeof a === "object" ? a : {};
  const s = { ...ATTENDANCE_DEFAULTS, ...src, teamView: { ...ATTENDANCE_DEFAULTS.teamView, ...(src.teamView && typeof src.teamView === "object" ? src.teamView : {}) } };
  s.leave = { ...LEAVE_DEFAULTS, ...(src.leave && typeof src.leave === "object" ? src.leave : {}) };
  delete s.leaveLog;
  // Saved before the half-day rule: its auto-absent time gives way to the new
  // pair (half day at 11:30 AM, absent at 1:30 PM).
  if (src.halfDayAt == null) { s.halfDayAt = ATTENDANCE_DEFAULTS.halfDayAt; s.autoAbsentAt = ATTENDANCE_DEFAULTS.autoAbsentAt; }
  delete s.since;
  delete s.penaltyLog;
  // the one late and one absence penalty before the late bands
  delete s.latePenaltyPts;
  delete s.absentPenaltyPts;
  s.lateBands = validBands(src.lateBands) ?? ATTENDANCE_DEFAULTS.lateBands;
  return s;
}

// Late bands as saved: minutes rising, the last open-ended; else null.
export function validBands(b) {
  if (!Array.isArray(b) || !b.length || b.length > 5) return null;
  let prev = 0;
  for (const [i, x] of b.entries()) {
    const last = i === b.length - 1;
    if (!x || typeof x !== "object" || !(Number(x.pts) >= 0)) return null;
    if (last ? x.upTo != null : !(Number(x.upTo) > prev)) return null;
    if (!last) prev = Number(x.upTo);
  }
  return b.map((x) => ({ upTo: x.upTo == null ? null : Number(x.upTo), pts: Number(x.pts) }));
}

// A late start's points: the band its minutes late fall in.
export function latePointsFor(lateMinutes, bands) {
  const list = validBands(bands) ?? ATTENDANCE_DEFAULTS.lateBands;
  const m = Math.max(1, Number(lateMinutes) || 0);
  return (list.find((b) => b.upTo == null || m <= b.upTo) ?? list[list.length - 1]).pts;
}

// Senior Editor, Editor and Junior Editor: one level (Team › Roster); only the
// title differs. Mirrors pulse-app/src/lib/home-role.ts.
export const EDITOR_TITLES = ["senior editor", "editor", "junior editor"];

// The position's key in teamView, or null for everyone else.
export function positionKey(designation) {
  const p = String(designation || "").trim().toLowerCase();
  if (p === "manager") return "manager";
  if (p === "asst. manager" || p === "assistant manager") return "asstManager";
  if (p === "team lead") return "teamLead";
  return null;
}

export const minutesOf = (hhmm) => {
  const [h, m] = String(hhmm || "0:0").split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

// India time (UTC+5:30, no daylight saving).
const IST_MS = 330 * 60_000;
export function istNow(d = new Date()) {
  const t = new Date(d.getTime() + IST_MS);
  return { ymd: t.toISOString().slice(0, 10), minutes: t.getUTCHours() * 60 + t.getUTCMinutes(), weekday: t.getUTCDay() };
}
export const istYmd = (d) => istNow(new Date(d)).ymd;
export const istMinutes = (d) => istNow(new Date(d)).minutes;
// "HH:MM" on an IST date → a Date.
export const istAt = (ymd, hhmm) => new Date(`${ymd}T${String(hhmm).padStart(5, "0")}:00+05:30`);
export function weekdayOf(ymd) {
  return new Date(`${ymd}T12:00:00Z`).getUTCDay();
}

// Office opening on a date ("HH:MM"), or null when the office is closed
// (Sundays, and Saturdays when they're off).
export function openingFor(cal, ymd) {
  const c = normalizeCalendar(cal);
  const w = weekdayOf(ymd);
  if (w === 0 || c.holidays.includes(ymd)) return null;
  if (w === 6) return c.satOff ? null : c.satFrom;
  return c.wdFrom;
}
export function closingFor(cal, ymd) {
  const c = normalizeCalendar(cal);
  const w = weekdayOf(ymd);
  if (w === 0 || c.holidays.includes(ymd)) return null;
  if (w === 6) return c.satOff ? null : c.satTo;
  return c.wdTo;
}

// A start after the office closed, on a day it opened: the office hours were
// missed — absent (classify), with the app asking why — and nothing meant for
// a late start applies: no morning permission, no leave day given back.
// The closing time ("HH:MM"), or null.
export function afterHoursOf(cal, ymd, at) {
  const close = openingFor(cal, ymd) ? closingFor(cal, ymd) : null;
  return close && at && istMinutes(at) >= minutesOf(close) ? close : null;
}
// Right now outside office hours, for Start day's "continue?": past closing,
// or a day the office is closed. (Not before opening: an early start is on time.)
export function outsideHoursNow(cal, today) {
  if (!openingFor(cal, today.ymd)) return { closedToday: true, closedAt: null };
  const close = closingFor(cal, today.ymd);
  return close && today.minutes >= minutesOf(close) ? { closedToday: false, closedAt: close } : null;
}

// The org's settings, kept for a few seconds: one page load reads them from
// several requests (each a trip to the remote database). Saving them
// (routes/org.js, routes/home.js) clears this at once.
const settingsCache = new Map(); // orgId -> { v, exp }
const SETTINGS_TTL_MS = 10_000;
export function clearSettingsCache(orgId) {
  if (orgId) settingsCache.delete(orgId); else settingsCache.clear();
}
export async function readSettings(orgId) {
  if (!(await hasColumn("org", "settings"))) return { cal: normalizeCalendar(null), att: normalizeAttendance(null), since: null, raw: {} };
  const hit = settingsCache.get(orgId);
  if (hit && hit.exp > Date.now()) return hit.v;
  const { rows } = await pool.query("select settings from org where id = $1", [orgId]);
  const s = rows[0]?.settings ?? {};
  const v = { cal: normalizeCalendar(s.calendar), att: normalizeAttendance(s.attendance), since: s.attendance?.since ?? null, raw: s };
  // "Half day absent" needs the database change (20261029120000); until it's
  // in, the old rule holds: late until the absent time.
  v.att.halfDayReady = await permissionsReady();
  settingsCache.set(orgId, { v, exp: Date.now() + SETTINGS_TTL_MS });
  return v;
}

export const attendanceReady = () => hasColumn("attendance", "id");
// Why a late start (20261102120000_attendance_late_note).
export const lateNoteReady = () => hasColumn("attendance", "late_note");
// A late start waits for its reason: checked in after the grace period (late —
// a morning permission or not — half-day absent or absent), not excused or
// marked by a lead, and nothing said yet.
export function lateNoteNeeded(row) {
  return !!row?.checkInAt && ["late", "half_absent", "absent"].includes(row.status)
    && !(row.excused && row.reason !== "permission") && !row.markedBy && !row.lateNote;
}

// Home role from the position (Team › Roster): Manager and Asst. Manager get
// the Manager Home, Team Lead the Team lead Home, everyone else the Editor
// Home; an admin whose position isn't an Editor's or Viewer (none, or an older
// title) counts as a Manager. Mirrors pulse-app/src/lib/home-role.ts.
export function homeRoleOf(designation, isAdmin) {
  const p = String(designation || "").trim().toLowerCase();
  if (p === "manager" || p === "asst. manager" || p === "assistant manager") return "manager";
  if (p === "team lead") return "lead";
  if (isAdmin && !EDITOR_TITLES.includes(p) && p !== "viewer") return "manager";
  return "editor";
}

// The caller: their roster person, Home role and what they can see.
//   scope "all"  — admins, and managers / asst. managers / team leads whose
//                  position Settings › Attendance lets see the team
//   scope "self" — everyone else (their own day only)
export async function callerScope(req) {
  const { rows } = await pool.query(
    `select u.editor_id, e.designation, e.name from app_user u left join editor e on e.id = u.editor_id where u.id = $1`,
    [req.user.sub],
  );
  const editorId = rows[0]?.editor_id ?? null;
  const admin = req.role === "admin" || (await isOrgAdmin(req.orgId, req.user.sub));
  const role = homeRoleOf(rows[0]?.designation, admin);
  const key = positionKey(rows[0]?.designation);
  const { att } = await readSettings(req.orgId);
  const scope = admin || (key && att.teamView[key]) ? "all" : "self";
  return { editorId, role, admin, scope, name: rows[0]?.name ?? null };
}

// Can this caller act on (or see) that person's attendance?
export async function canSee(caller, editorId) {
  if (caller.scope === "all") return true;
  return !!caller.editorId && editorId === caller.editorId;
}

// Who checks in: active team members with an active login who can work
// (editor or admin somewhere in the org) and whose Home role isn't Manager.
export async function attendancePeople(orgId) {
  const withLead = await hasColumn("editor", "lead_editor_id");
  const { rows } = await pool.query(
    `select e.id, e.name, e.designation, e.image_url as "imageUrl",
            ${withLead ? "e.lead_editor_id" : "null::uuid"} as "leadEditorId",
            bool_or(m.role = 'admin') as "isAdmin",
            bool_or(m.role in ('admin', 'editor')) as "canWork"
       from editor e
       join app_user u on u.editor_id = e.id and u.active
       join membership m on m.user_id = u.id
       join workspace w on w.id = m.workspace_id and w.org_id = e.org_id
      where e.org_id = $1 and e.active
      group by e.id
      order by e.name`,
    [orgId],
  );
  return rows.filter((r) => r.canWork && homeRoleOf(r.designation, r.isAdmin) !== "manager");
}

// A check-in, against the day's opening: on time within the grace, late until
// the half-day time, a half-day absence until the absent time, absent after
// (the last two only while automatic marks are on).
export function classify(checkInAt, ymd, cal, att) {
  const open = openingFor(cal, ymd);
  if (!open) return { status: "on_time", lateMinutes: 0 };
  // whole minutes, as the clock shows them: in at 9:10:45 is 10 minutes, on time
  // with 10 minutes' grace (Start day's card counts the same way)
  const late = Math.max(0, Math.floor((new Date(checkInAt).getTime() - istAt(ymd, open).getTime()) / 60_000));
  // in only after closing: the office hours missed (late, where absences aren't marked by Echo)
  if (afterHoursOf(cal, ymd, checkInAt)) return att.autoAbsentEnabled ? { status: "absent", lateMinutes: 0 } : { status: "late", lateMinutes: late };
  if (late <= att.graceMinutes) return { status: "on_time", lateMinutes: 0 };
  const at = istMinutes(checkInAt);
  if (att.autoAbsentEnabled && at >= minutesOf(att.autoAbsentAt)) return { status: "absent", lateMinutes: late };
  if (att.autoAbsentEnabled && att.halfDayReady !== false && at >= minutesOf(att.halfDayAt)) return { status: "half_absent", lateMinutes: late };
  return { status: "late", lateMinutes: late };
}

// Late points a day's row costs, under the late bands: a late start not
// excused (a permission or a lead excuses it), by how late. Half-day absent
// and absent cost none. A half day of leave is judged on the half they work:
// late into it (late_minutes, from that half's start) is a late start; missing
// it costs none.
export function penaltyOf(row, att) {
  if (!row || row.excused) return 0;
  const late = row.late_minutes ?? row.lateMinutes;
  if (row.status === "late") return latePointsFor(late, att.lateBands);
  // (a half day from a leave request; an older lead mark has no half to judge)
  if (row.status === "half_day" && (row.leave_request_id ?? row.leaveRequestId) && !(row.auto_marked ?? row.autoMarked) && late > 0) {
    return latePointsFor(late, att.lateBands);
  }
  return 0;
}

// A half day of leave with a check-in, judged on the half they work: the
// morning (second half off) from opening, the afternoon (first half off, or a
// whole day of leave started after the half-day time) from the half-day time.
// Late past the grace minutes: late_minutes; in only after the morning was
// over: that half missed. q: the pool or a transaction's client.
export async function judgeHalfDay(q, rowId, cal, att) {
  const { rows } = await q.query(
    `select a.date::text as date, a.check_in_at, a.status, r.half from attendance a
       join leave_request r on r.id = a.leave_request_id where a.id = $1`,
    [rowId],
  );
  const a = rows[0];
  if (!a || a.status !== "half_day" || !a.check_in_at) return;
  const open = openingFor(cal, a.date);
  if (!open) return;
  const morning = a.half === "second";
  const late = Math.max(0, Math.floor((new Date(a.check_in_at).getTime() - istAt(a.date, morning ? open : att.halfDayAt).getTime()) / 60_000));
  // (in only after closing: whichever half it was, it was missed)
  const missed = att.autoAbsentEnabled && (!!afterHoursOf(cal, a.date, a.check_in_at) || (morning && istMinutes(a.check_in_at) >= minutesOf(att.halfDayAt)));
  await q.query(
    "update attendance set late_minutes = $2, auto_marked = $3, updated_at = now() where id = $1",
    [rowId, missed || late <= att.graceMinutes ? 0 : late, missed],
  );
}

// ---- Permission (migration 20261029120000_attendance_permission) ----
export async function permissionsReady() {
  return hasColumn("attendance_permission", "id");
}
// Permissions counted against the month's allowance: asked for (waiting),
// approved, or used. Declined ones don't count.
export async function permissionsThisMonth(editorId, ymd) {
  if (!(await permissionsReady())) return [];
  const { rows } = await pool.query(
    `select id, date::text as date, part, status, emergency, note from attendance_permission
      where editor_id = $1 and date >= date_trunc('month', $2::date) and date < date_trunc('month', $2::date) + interval '1 month'
        and status <> 'declined' order by date, part`,
    [editorId, ymd],
  );
  return rows;
}
async function usePermission(orgId, editorId, ymd, part, att, actorId, verbWord) {
  if (!(await permissionsReady())) return null;
  // declined by the lead: not used (and never turned into an approved one)
  const { rows: was } = await pool.query("select status from attendance_permission where editor_id = $1 and date = $2 and part = $3", [editorId, ymd, part]);
  if (was[0]?.status === "declined") return null;
  const month = await permissionsThisMonth(editorId, ymd);
  const own = month.find((p) => p.date === ymd && p.part === part);
  if (own?.status === "used") return own;
  // an approved (or waiting) one for this day is used now; otherwise one is
  // taken from what's left, as an emergency
  if (!own && month.length >= att.permissionsPerMonth) return null;
  const { rows } = await pool.query(
    `insert into attendance_permission (org_id, editor_id, date, part, status, emergency, asked_by)
     values ($1, $2, $3, $4, 'used', true, $5)
     on conflict (editor_id, date, part) do update set status = 'used' where attendance_permission.status <> 'declined'
     returning id, status, emergency`,
    [orgId, editorId, ymd, part, actorId],
  );
  const left = Math.max(0, att.permissionsPerMonth - (own ? month.length : month.length + 1));
  const { rows: who } = await pool.query("select name from editor where id = $1", [editorId]);
  await logActivity({
    orgId, actorId, verb: "attendance_permission_used", entityType: "editor", entityId: editorId,
    summary: `${who[0]?.name ?? "Someone"} ${verbWord} with a ${part} permission${own ? "" : " (not asked ahead)"} · ${left} left this month`,
    meta: { date: ymd, part, left },
  });
  return rows[0];
}
// Start day undone: a permission it used goes back (one taken on the day is
// gone; one asked ahead is approved again). `q`: a transaction's client.
export async function giveBackPermission(editorId, ymd, part, q = pool) {
  if (!(await permissionsReady())) return;
  await q.query("delete from attendance_permission where editor_id = $1 and date = $2 and part = $3 and status = 'used' and emergency", [editorId, ymd, part]);
  await q.query("update attendance_permission set status = 'approved' where editor_id = $1 and date = $2 and part = $3 and status = 'used'", [editorId, ymd, part]);
}
// In during the morning permission time: after permissionFrom, up to
// permissionUntil, in whole minutes as the clock shows them (10:30 AM is still
// late; 10:31 to 11:15 AM is the permission time).
export function inPermissionTime(checkInAt, att) {
  if (!checkInAt || !att.permissionFrom || !att.permissionUntil) return false;
  const m = istMinutes(checkInAt);
  return m > minutesOf(att.permissionFrom) && m <= minutesOf(att.permissionUntil);
}
// A permission asked ahead for that day and part (waiting or approved).
async function askedAheadFor(editorId, ymd, part = "morning") {
  if (!(await permissionsReady())) return false;
  const { rows } = await pool.query(
    "select 1 from attendance_permission where editor_id = $1 and date = $2 and part = $3 and status in ('requested', 'approved')",
    [editorId, ymd, part],
  );
  return rows.length > 0;
}
// A late start before the half-day time becomes a morning permission (no late
// mark, no points) by itself only when they came in during the permission time
// and one is left this month, or when they asked for one ahead. Any other late
// start stays late: the person may still choose to use one
// (chooseMorningPermission).
export async function applyMorningPermission(orgId, editorId, ymd, att, actorId) {
  const { rows } = await pool.query("select id, status, excused, check_in_at from attendance where editor_id = $1 and date = $2", [editorId, ymd]);
  const row = rows[0];
  if (!row || row.status !== "late" || row.excused) return false;
  if (!inPermissionTime(row.check_in_at, att) && !(await askedAheadFor(editorId, ymd))) return false;
  const used = await usePermission(orgId, editorId, ymd, "morning", att, actorId, "came in late");
  if (!used) return false;
  await pool.query("update attendance set excused = true, reason = 'permission', updated_at = now() where id = $1", [row.id]);
  return true;
}
// The person's own choice: today's late start covered by one of their morning
// permissions. null when it isn't a late start any more (or a lead excused
// it); false when none is left this month.
export async function chooseMorningPermission(orgId, editorId, ymd, att, actorId) {
  const { rows } = await pool.query("select id, status, excused, check_in_at from attendance where editor_id = $1 and date = $2", [editorId, ymd]);
  const row = rows[0];
  if (!row?.check_in_at || row.status !== "late" || row.excused) return null;
  const used = await usePermission(orgId, editorId, ymd, "morning", att, actorId, "covered a late start");
  if (!used) return false;
  await pool.query("update attendance set excused = true, reason = 'permission', updated_at = now() where id = $1 and status = 'late' and not excused", [row.id]);
  return true;
}
// Now (minutes after midnight, India time) in the evening permission time:
// from eveningFromMins up to eveningUntilMins before that day's closing
// (4:00–5:45 PM with a 6 PM close), both ends included.
export function inEveningTime(cal, ymd, minutesNow, att) {
  const close = closingFor(cal, ymd);
  if (!close) return false;
  const c = minutesOf(close);
  return minutesNow >= c - att.eveningFromMins && minutesNow <= c - att.eveningUntilMins;
}
// End day in the evening permission time: ask first whether they're going out
// on a permission? Only while one is left, nothing was asked ahead (that one
// is used without asking) or decided for today, and the day isn't leave.
// { left, closing } to ask with, or null.
export async function eveningAskFor(editorId, today, cal, att) {
  if (!(await permissionsReady())) return null;
  if (!inEveningTime(cal, today.ymd, today.minutes, att)) return null;
  const { rows } = await pool.query("select status from attendance where editor_id = $1 and date = $2", [editorId, today.ymd]);
  if (["leave", "half_day"].includes(rows[0]?.status)) return null;
  const { rows: evening } = await pool.query("select 1 from attendance_permission where editor_id = $1 and date = $2 and part = 'evening'", [editorId, today.ymd]);
  if (evening.length) return null;
  const left = Math.max(0, att.permissionsPerMonth - (await permissionsThisMonth(editorId, today.ymd)).length);
  return left ? { left, closing: closingFor(cal, today.ymd) } : null;
}
// Ending the day in the evening permission time: an evening permission is
// used when they said they're going out on one (End day asks: `chosen`), or
// one was asked ahead for today. Earlier than that time, none covers it.
export async function applyEveningPermission(orgId, editorId, ymd, cal, att, actorId, { chosen = false } = {}) {
  if (!inEveningTime(cal, ymd, istNow().minutes, att)) return false;
  // a half day (or day) of leave already covers leaving early
  const { rows } = await pool.query("select status from attendance where editor_id = $1 and date = $2", [editorId, ymd]);
  if (["leave", "half_day"].includes(rows[0]?.status)) return false;
  if (!chosen && !(await askedAheadFor(editorId, ymd, "evening"))) return false;
  return !!(await usePermission(orgId, editorId, ymd, "evening", att, actorId, "left early"));
}

// The late bands a month is charged at: the ones it had, not today's.
// Settings › Attendance keeps a log of changes (penaltyLog: [{ from: "YYYY-MM",
// bands }]); a month uses the last entry from on or before it. (Entries
// without bands are from the single late penalty before the bands, and no
// longer count: the bands apply to every month not yet frozen.)
export function penaltiesFor(att, raw, month) {
  const log = Array.isArray(raw?.attendance?.penaltyLog) ? raw.attendance.penaltyLog : [];
  const entry = log.filter((e) => e && validBands(e.bands) && String(e.from) <= month).sort((a, b) => String(a.from).localeCompare(String(b.from))).pop();
  return entry ? { ...att, lateBands: validBands(entry.bands) } : att;
}
// Points lost per person in a month ("YYYY-MM"), two kinds:
//   late  — late starts (the late bands), off the overall score
//   leave — approved leave's short-notice and unpaid-day points, off Discipline
// (Goals › Discipline, Management Performance.)
export async function monthPenalties(orgId, month) {
  if (!(await attendanceReady())) return { late: new Map(), leave: new Map() };
  const { att: now, raw } = await readSettings(orgId);
  const att = penaltiesFor(now, raw, month);
  const [{ rows }, leave] = await Promise.all([
    pool.query(
      `select editor_id, status, excused, auto_marked, late_minutes${(await hasColumn("attendance", "leave_request_id")) ? ", leave_request_id" : ""} from attendance
        where org_id = $1 and to_char(date, 'YYYY-MM') = $2`,
      [orgId, month],
    ),
    leavePenalties(orgId, month),
  ]);
  const late = new Map();
  for (const r of rows) {
    const p = penaltyOf(r, att);
    if (p) late.set(r.editor_id, (late.get(r.editor_id) ?? 0) + p);
  }
  return { late, leave };
}
// Approved leave's points (short notice, unpaid days), in the month it starts —
// fixed when it was asked for (leave-math.js).
export async function leavePenalties(orgId, month) {
  const m = new Map();
  if (!(await hasColumn("leave_request", "penalty_pts"))) return m;
  const { rows } = await pool.query(
    `select editor_id, sum(penalty_pts)::float as pts from leave_request
      where org_id = $1 and status = 'approved' and to_char(date_from, 'YYYY-MM') = $2 group by editor_id`,
    [orgId, month],
  );
  for (const r of rows) if (r.pts) m.set(r.editor_id, r.pts);
  return m;
}

// The lazy "scheduled jobs": record check-ins made through Start Work, send
// the no-SOD alert once its time has passed, mark the day absent once the
// auto-absent time has passed, and fill in past working days nobody checked
// in on (from the day attendance was first used). At most once a minute per
// org per server.
const lastSync = new Map();
const lastBackfill = new Map();
export async function syncAttendance(orgId) {
  if (!orgId || !(await attendanceReady())) return;
  const now = Date.now();
  if (now - (lastSync.get(orgId) ?? 0) < 60_000) return;
  lastSync.set(orgId, now);
  try {
    const { cal, att, since } = await readSettings(orgId);
    const today = istNow();
    let start = since;
    if (!start) {
      start = today.ymd;
      if (await hasColumn("org", "settings")) {
        await pool.query(
          `update org set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{attendance}',
             coalesce(settings->'attendance', '{}'::jsonb) || jsonb_build_object('since', $2::text)) where id = $1`,
          [orgId, start],
        );
      }
    }
    const people = await attendancePeople(orgId);
    if (!people.length) return;
    const ids = people.map((p) => p.id);
    const nameOf = new Map(people.map((p) => [p.id, p.name]));

    // Started work some other way (Start Work, an older app): count it as the check-in.
    const { rows: started } = await pool.query(
      `select s.editor_id, min(s.started_at) as first
         from eod_session s
        where s.org_id = $1 and s.editor_id = any($2::uuid[])
          and (s.started_at at time zone 'Asia/Kolkata')::date = $3::date
        group by s.editor_id`,
      [orgId, ids, today.ymd],
    );
    for (const s of started) {
      const c = classify(s.first, today.ymd, cal, att);
      const after = !!afterHoursOf(cal, today.ymd, s.first);
      const { rows: before } = await pool.query(
        `select id, status, check_in_at, leave_request_id as "leaveRequestId" from attendance where editor_id = $1 and date = $2`,
        [s.editor_id, today.ymd],
      );
      const checkIn = (q) => q.query(
        `insert into attendance (org_id, editor_id, date, check_in_at, status, late_minutes)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (editor_id, date) do update set
           check_in_at = excluded.check_in_at,
           status = case when (attendance.marked_by is not null and attendance.status in ('on_time', 'half_day', 'absent'))
                           or (attendance.auto_marked and attendance.status in ('absent', 'half_absent'))
                           or ($7::boolean and attendance.status in ('leave', 'half_day'))
                         then attendance.status else excluded.status end,
           late_minutes = case when $7::boolean and attendance.status in ('leave', 'half_day') then attendance.late_minutes else excluded.late_minutes end,
           auto_marked = attendance.auto_marked and attendance.status in ('absent', 'half_absent'),
           marked_by = case when attendance.status = 'leave' and not $7::boolean then null else attendance.marked_by end,
           updated_at = now()
         where attendance.check_in_at is null`,
        [orgId, s.editor_id, today.ymd, s.first, c.status, c.lateMinutes, after],
      );
      // a whole day of approved leave worked after all: checked in, back to the
      // balance and on time, together (not after closing: the leave covered the day)
      const b = before[0];
      if (b && !b.check_in_at && b.status === "leave" && b.leaveRequestId && !after) {
        const { workedLeaveDay } = await import("./leave.js");
        const afterHalf = att.halfDayReady !== false && istMinutes(s.first) >= minutesOf(att.halfDayAt);
        const worked = await workedLeaveDay(b, checkIn, { afterHalf });
        if (worked && afterHalf && b.id) await judgeHalfDay(pool, b.id, cal, att);
        if (worked) continue;
      } else {
        await checkIn(pool);
        if (b?.status === "half_day" && b.leaveRequestId && !b.check_in_at) await judgeHalfDay(pool, b.id, cal, att);
      }
      if (!after) await applyMorningPermission(orgId, s.editor_id, today.ymd, att, null);
    }

    const open = openingFor(cal, today.ymd);
    if (open) {
      // No-SOD alert.
      if (today.minutes >= minutesOf(att.noSodAlertAt)) {
        const { rows: alerted } = await pool.query(
          `insert into attendance (org_id, editor_id, date, status, alert_sent_at)
           select $1, x, $3, 'no_sod', now() from unnest($2::uuid[]) x
           on conflict (editor_id, date) do update set alert_sent_at = now(), updated_at = now()
           where attendance.alert_sent_at is null and attendance.check_in_at is null
             and attendance.marked_by is null and attendance.status = 'no_sod'
           returning editor_id`,
          [orgId, ids, today.ymd],
        );
        for (const r of alerted) {
          await logActivity({
            orgId, actorId: null, verb: "attendance_no_sod", entityType: "editor", entityId: r.editor_id,
            summary: `${nameOf.get(r.editor_id) ?? "Someone"} hasn't started their day yet`,
            meta: { date: today.ymd },
          });
        }
      }
      // Not in by the half-day time: a half-day absence; still not in by the
      // absent time: absent. Only rows Echo made (or none), never a lead's mark.
      const markFrom = att.halfDayReady !== false ? att.halfDayAt : att.autoAbsentAt;
      if (att.autoAbsentEnabled && today.minutes >= minutesOf(markFrom)) {
        const mark = today.minutes >= minutesOf(att.autoAbsentAt) ? "absent" : "half_absent";
        await pool.query(
          `insert into attendance (org_id, editor_id, date, status, auto_marked)
           select $1, x, $3, $4, true from unnest($2::uuid[]) x
           on conflict (editor_id, date) do update set status = excluded.status, auto_marked = true, updated_at = now()
           where attendance.check_in_at is null and attendance.marked_by is null
             and attendance.status in ('no_sod', 'half_absent') and attendance.status <> excluded.status`,
          [orgId, ids, today.ymd, mark],
        );
      }
      // A half day of leave whose working half is over with no check-in: that
      // half missed (half an absence) — the morning by the half-day time, the
      // afternoon by closing.
      if (att.autoAbsentEnabled && (await hasColumn("attendance", "leave_request_id"))) {
        const close = closingFor(cal, today.ymd);
        await pool.query(
          `update attendance a set auto_marked = true, updated_at = now() from leave_request r
            where r.id = a.leave_request_id and a.org_id = $1 and a.date = $2 and a.status = 'half_day'
              and a.check_in_at is null and not a.auto_marked
              and ((r.half = 'second' and $3) or (r.half <> 'second' and $4))`,
          [orgId, today.ymd, today.minutes >= minutesOf(att.halfDayAt), !!close && today.minutes >= minutesOf(close)],
        );
      }
    }

    // Past working days with no record: absent (or no SOD when auto-absent is
    // off), unless they worked that day. Once a day per org.
    if (lastBackfill.get(orgId) !== today.ymd && start < today.ymd) {
      lastBackfill.set(orgId, today.ymd);
      const days = [];
      for (let d = new Date(`${start}T12:00:00Z`); ; d.setUTCDate(d.getUTCDate() + 1)) {
        const ymd = d.toISOString().slice(0, 10);
        if (ymd >= today.ymd) break;
        if (openingFor(cal, ymd)) days.push(ymd);
        if (days.length > 400) break;
      }
      if (days.length) {
        // Each person only from the day they joined (their roster entry or
        // login, whichever is later): never absent before they were here.
        const { rows: joined } = await pool.query(
          `select e.id, (greatest(e.created_at, coalesce(max(u.created_at), e.created_at)) at time zone 'Asia/Kolkata')::date::text as day
             from editor e left join app_user u on u.editor_id = e.id
            where e.id = any($1::uuid[]) group by e.id, e.created_at`,
          [ids],
        );
        const joinedOn = new Map(joined.map((j) => [j.id, j.day]));
        const { rows: worked } = await pool.query(
          `select editor_id, (started_at at time zone 'Asia/Kolkata')::date::text as day, min(started_at) as first
             from eod_session where org_id = $1 and editor_id = any($2::uuid[])
              and (started_at at time zone 'Asia/Kolkata')::date = any($3::date[])
            group by 1, 2`,
          [orgId, ids, days],
        );
        const firstOf = new Map(worked.map((w) => [`${w.editor_id}|${w.day}`, w.first]));
        const { rows: have } = await pool.query(
          "select editor_id, date::text as day from attendance where org_id = $1 and date = any($2::date[])",
          [orgId, days],
        );
        const has = new Set(have.map((h) => `${h.editor_id}|${h.day}`));
        for (const ymd of days) {
          for (const id of ids) {
            const k = `${id}|${ymd}`;
            if (has.has(k)) continue;
            if (ymd < (joinedOn.get(id) ?? ymd)) continue;
            const first = firstOf.get(k);
            if (first) {
              const c = classify(first, ymd, cal, att);
              await pool.query(
                `insert into attendance (org_id, editor_id, date, check_in_at, status, late_minutes)
                 values ($1, $2, $3, $4, $5, $6) on conflict (editor_id, date) do nothing`,
                [orgId, id, ymd, first, c.status, c.lateMinutes],
              );
            } else {
              await pool.query(
                `insert into attendance (org_id, editor_id, date, status, auto_marked)
                 values ($1, $2, $3, $4, true) on conflict (editor_id, date) do nothing`,
                [orgId, id, ymd, att.autoAbsentEnabled ? "absent" : "no_sod"],
              );
            }
          }
        }
        // past half days of leave never come in for: that half missed — only in
        // months Management Performance hasn't closed
        const open = days.filter((ymd) => !monthFrozen(ymd.slice(0, 7), today.ymd));
        if (att.autoAbsentEnabled && open.length && (await hasColumn("attendance", "leave_request_id"))) {
          await pool.query(
            `update attendance a set auto_marked = true, updated_at = now() from leave_request r
              where r.id = a.leave_request_id and a.org_id = $1 and a.date = any($2::date[]) and a.status = 'half_day'
                and a.check_in_at is null and not a.auto_marked`,
            [orgId, open],
          );
        }
      }
    }
  } catch (err) {
    console.error("syncAttendance failed:", err.message);
  }
}
