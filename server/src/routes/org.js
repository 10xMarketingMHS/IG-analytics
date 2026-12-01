import { Router } from "express";
import { z } from "zod";
import { pool } from "../db.js";
import { hasActiveGrant } from "../permissions.js";
import { callerAccess } from "../page-access.js";
import { hasColumn } from "../schema-flags.js";
import { CALENDAR_DEFAULTS, normalizeCalendar } from "../work-calendar.js";
import { ATTENDANCE_DEFAULTS, clearSettingsCache, normalizeAttendance, validBands } from "../attendance.js";
import { clearCapacityCache } from "./goals.js";
import { isSuperHere } from "../super-admin.js";
import { HANDOFF_HOURS, REVIEW_DEFAULTS, handoffOrderError, normalizePodReview, normalizeReview } from "../review-route.js";
import { POD_MAX_LIMIT, podMaxOf } from "../pod-model.js";

// Settings › General: the organisation's name, the week start and the work
// calendar. Anyone signed in can read them (the sidebar shows the name, date
// ranges use the week start, Goals uses the calendar). An admin changes the
// name, week start and attendance rules; only the Super Admin changes the work
// calendar, the attendance penalties and who sees the team's attendance.
export const orgRouter = Router();

const HHMM = z.string().regex(/^\d{2}:\d{2}$/);
const BreakTimes = z.object({ morning: HHMM.nullable(), lunch: HHMM.nullable(), evening: HHMM.nullable() }).partial();
const CalendarSchema = z.object({
  wdFrom: HHMM, wdTo: HHMM, satFrom: HHMM, satTo: HHMM,
  satOff: z.boolean(), satBreaks: z.boolean(),
  sickDays: z.number().int().min(0).max(10),
  adjustHours: z.number().int().min(-100).max(100),
  holidays: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(100).optional(),
  // when each break is (work-calendar.js), for the "taking a break now?" pop-up
  breakAt: BreakTimes.optional(),
  satBreakAt: BreakTimes.optional(),
});
const AttendanceSchema = z.object({
  requireSod: z.boolean(),
  graceMinutes: z.number().int().min(0).max(30),
  noSodAlertAt: HHMM,
  autoAbsentAt: HHMM,
  halfDayAt: HHMM.optional(),
  // the morning permission time (attendance.js): in after the first, up to the second
  permissionFrom: HHMM.optional(),
  permissionUntil: HHMM.optional(),
  // the evening permission time, in minutes before closing (attendance.js)
  eveningFromMins: z.number().int().min(1).max(600).optional(),
  eveningUntilMins: z.number().int().min(0).max(600).optional(),
  autoAbsentEnabled: z.boolean(),
  permissionsPerMonth: z.number().int().min(0).max(10).optional(),
  requireEodNote: z.boolean(),
  allowCorrections: z.boolean(),
  // late points by how late (attendance.js lateBands): minutes rising, the last open-ended
  lateBands: z.array(z.object({ upTo: z.number().int().min(1).max(720).nullable(), pts: z.number().int().min(0).max(50) }))
    .min(1).max(5).refine((b) => validBands(b) !== null, "Each late band must end later than the one before, and the last one has no end.").optional(),
  deductCapacity: z.boolean(),
  teamView: z.object({ manager: z.boolean(), asstManager: z.boolean(), teamLead: z.boolean() }).optional(),
});
const PatchSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  weekStart: z.enum(["mon", "sun"]).optional(),
  calendar: CalendarSchema.optional(),
  attendance: AttendanceSchema.optional(),
  // Scheduling (Settings › Tasks & time): does each post a scheduler links
  // count as a Schedule job of theirs? Off (the default): only their Schedule
  // tasks count, such as the daily social-desk task.
  scheduling: z.object({ perPostJob: z.boolean() }).optional(),
  // Pods (Settings › Workspace): the most people a pod may have (../pod-model.js)
  pods: z.object({ maxPeople: z.number().int().min(1).max(POD_MAX_LIMIT) }).optional(),
  // The pod review chain (Settings › Tasks & time; ../review-route.js): a pod member's
  // Social and Ads work reviewed in turn — Pod lead, Team Lead, Manager (approves or is told)
  podReview: z.object({
    on: z.boolean(), pod: z.boolean(), lead: z.boolean(), manager: z.enum(["approve", "notify", "off"]),
    passHours: z.number().int().refine((h) => HANDOFF_HOURS.includes(h)).nullable(),
  }).optional(),
  // Review hand-offs (Settings › Tasks & time; ../review-route.js): hours a
  // review waits before the Team Leads, the Asst. Managers, then the Managers
  // can review it too. null: never (Asst. Managers: with the Managers).
  review: z.object({
    leadHours: z.number().int().refine((h) => HANDOFF_HOURS.includes(h)).nullable(),
    asstHours: z.number().int().refine((h) => HANDOFF_HOURS.includes(h)).nullable().optional(),
    managerHours: z.number().int().refine((h) => HANDOFF_HOURS.includes(h)).nullable(),
  }).optional(),
});

async function readOrg(orgId) {
  const withSettings = await hasColumn("org", "settings");
  const { rows } = await pool.query(
    `select name${withSettings ? ", settings" : ""} from org where id = $1`, [orgId],
  );
  const s = rows[0]?.settings ?? {};
  return {
    name: rows[0]?.name ?? "",
    weekStart: s.weekStart === "sun" ? "sun" : "mon",
    calendar: normalizeCalendar(s.calendar),
    calendarSaved: !!s.calendar,
    attendance: normalizeAttendance(s.attendance),
    scheduling: { perPostJob: s.scheduling?.perPostJob === true },
    pods: { maxPeople: podMaxOf(s) },
    review: normalizeReview(s.review),
    podReview: normalizePodReview(s.podReview),
    canSaveSettings: withSettings,
  };
}

orgRouter.get("/org", async (req, res, next) => {
  try {
    // superAdmin: whether this person may change the Super Admin settings here
    const [org, superAdmin] = await Promise.all([readOrg(req.orgId), isSuperHere(req)]);
    res.json({ org: { ...org, superAdmin }, calendarDefaults: CALENDAR_DEFAULTS, attendanceDefaults: ATTENDANCE_DEFAULTS, reviewDefaults: REVIEW_DEFAULTS });
  } catch (err) {
    next(err);
  }
});

orgRouter.patch("/org", async (req, res, next) => {
  const parsed = PatchSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Those settings don't look right." });
  const d = parsed.data;
  if (d.review) {
    d.review = { leadHours: d.review.leadHours, asstHours: d.review.asstHours ?? null, managerHours: d.review.managerHours };
    const wrong = handoffOrderError(d.review);
    if (wrong) return res.status(400).json({ error: wrong });
  }
  try {
    // Who changes what: once the caller's Page access row is saved (../page-access.js),
    // General's Change the workspace (name, week start, calendar) and Attendance's
    // the attendance rules; before that, as ever, an admin (or a Set goals grantee
    // for the calendar). The Super Admin's own parts are checked below either way.
    const a = await callerAccess(req);
    const general = d.name !== undefined || d.weekStart !== undefined || d.calendar !== undefined || d.pods !== undefined;
    const tasksPart = d.scheduling !== undefined || d.review !== undefined || d.podReview !== undefined;
    if (a.pages && !a.super) {
      if ((general && !a.pages.setGeneral.change) || (d.attendance !== undefined && !a.pages.setAttendance.change)
          || (tasksPart && !a.pages.setTasks.change)) {
        return res.status(403).json({ error: "Your position doesn't have this. Ask an admin (Settings › Page access)." });
      }
    } else if (!a.super) {
      if (tasksPart && req.role !== "admin") {
        return res.status(403).json({ error: d.review ? "Only an admin can change the review hand-offs." : d.podReview ? "Only an admin can change the pod review chain." : "Only an admin can change how scheduling counts." });
      }
      if (req.role !== "admin" && !(await hasActiveGrant(req.orgId, req.user.sub, "edit_goals"))) {
        return res.status(403).json({ error: "You don't have access to this." });
      }
      if ((d.name !== undefined || d.weekStart !== undefined || d.attendance !== undefined || d.pods !== undefined) && req.role !== "admin") {
        return res.status(403).json({ error: "Only an admin can change the workspace name, week start, pod size or attendance rules." });
      }
    }
    // The work calendar, the attendance penalties and who sees the team's
    // attendance are the Super Admin's call. Only what actually changes
    // counts. The calendar sent is laid over the saved one: a part left out
    // (the holidays, say) stays as it is, never reset to the default.
    let nextCal;
    if (d.calendar || d.attendance) {
      const cur = await readOrg(req.orgId);
      const superOnly = [];
      if (d.calendar) {
        const was = normalizeCalendar(cur.calendar);
        nextCal = normalizeCalendar({ ...was, ...d.calendar });
        const keys = new Set([...Object.keys(was), ...Object.keys(nextCal)]);
        if ([...keys].some((k) => JSON.stringify(was[k] ?? null) !== JSON.stringify(nextCal[k] ?? null))) superOnly.push("the work calendar");
      }
      if (d.attendance && (cur.attendance.deductCapacity !== d.attendance.deductCapacity
        || (d.attendance.lateBands && JSON.stringify(validBands(d.attendance.lateBands)) !== JSON.stringify(cur.attendance.lateBands)))) superOnly.push("the attendance penalties");
      if (d.attendance?.teamView && ["manager", "asstManager", "teamLead"].some((k) => cur.attendance.teamView[k] !== d.attendance.teamView[k])) superOnly.push("who sees the team's attendance");
      if (superOnly.length && !(await isSuperHere(req))) {
        return res.status(403).json({ error: `Only a Super Admin can change ${superOnly.join(" or ")}.` });
      }
    }
    // Late bands changed: log them from this month on, so past months keep the
    // bands they were charged at (attendance.js penaltiesFor). Entries from
    // before the bands (a single late penalty) are dropped.
    if (d.attendance?.lateBands && (await hasColumn("org", "settings"))) {
      d.attendance.lateBands = validBands(d.attendance.lateBands);
      const { rows: o } = await pool.query("select settings->'attendance' as a from org where id = $1", [req.orgId]);
      const rawAtt = o[0]?.a ?? {};
      const old = normalizeAttendance(rawAtt);
      if (JSON.stringify(old.lateBands) !== JSON.stringify(d.attendance.lateBands)) {
        const ist = new Date(Date.now() + 330 * 60_000);
        const month = `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, "0")}`;
        const had = (Array.isArray(rawAtt.penaltyLog) ? rawAtt.penaltyLog : []).filter((e) => e && validBands(e.bands));
        const log = had.length ? had.filter((e) => String(e.from) < month) : [{ from: "0000-00", bands: old.lateBands }];
        log.push({ from: month, bands: d.attendance.lateBands });
        d.attendance.penaltyLog = log;
      }
    }
    if (d.name !== undefined) await pool.query("update org set name = $2 where id = $1", [req.orgId, d.name]);
    if (d.weekStart !== undefined || d.calendar !== undefined || d.attendance !== undefined || d.scheduling !== undefined || d.review !== undefined || d.pods !== undefined || d.podReview !== undefined) {
      if (!(await hasColumn("org", "settings"))) {
        return res.status(409).json({ error: "These settings need a database update first — ask whoever runs the database to apply 20261023120000_org_settings_notify_prefs." });
      }
      const patch = {};
      if (d.weekStart !== undefined) patch.weekStart = d.weekStart;
      if (d.calendar !== undefined) patch.calendar = nextCal;
      if (d.scheduling !== undefined) patch.scheduling = d.scheduling;
      if (d.review !== undefined) patch.review = d.review;
      if (d.pods !== undefined) patch.pods = d.pods;
      if (d.podReview !== undefined) patch.podReview = d.podReview;
      await pool.query("update org set settings = coalesce(settings, '{}'::jsonb) || $2::jsonb where id = $1", [req.orgId, JSON.stringify(patch)]);
      // Attendance merges, so the date attendance started (since) is kept.
      if (d.attendance !== undefined) {
        await pool.query(
          `update org set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{attendance}',
             coalesce(settings->'attendance', '{}'::jsonb) || $2::jsonb) where id = $1`,
          [req.orgId, JSON.stringify(d.attendance)],
        );
      }
      // what's kept for a few seconds (settings, capacity from the calendar) is stale now
      clearSettingsCache(req.orgId);
      clearCapacityCache(req.orgId);
    }
    res.json({ org: await readOrg(req.orgId) });
  } catch (err) {
    next(err);
  }
});
