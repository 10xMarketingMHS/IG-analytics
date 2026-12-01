import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { whileVisible } from "@/lib/visible-poll";
import type { HomeRole } from "@/lib/home-role";
import { clockTime } from "@/lib/time-format";
import type { LeaveBalance } from "@/lib/use-leave";

// Attendance (server/src/routes/attendance.js): your own day, for the Start
// day card, and — for team leads and managers — your people's, for the Team
// today widget. Re-reads every minute and whenever the day changes.

// half_absent: not in by the half-day time (no points, like absent).
export type AttStatus = "on_time" | "late" | "no_sod" | "absent" | "leave" | "half_day" | "half_absent";
export type AttRow = {
  id: string; editorId: string; date: string;
  checkInAt: string | null; checkOutAt: string | null;
  planNote: string | null; eodNote: string | null;
  status: AttStatus; lateMinutes: number; excused: boolean;
  markedBy: string | null; autoMarked: boolean; reason: string | null;
  alertSentAt: string | null; nudgedAt: string | null;
  correctionAt: string | null; correctionNote: string | null; correctionStatus: "pending" | "approved" | "declined" | null;
  // the approved leave this day belongs to (kept when they check in anyway)
  leaveRequestId?: string | null;
  // why a late start, in the person's words (once the database has it)
  lateNote?: string | null;
  // your own day only: started late and hasn't said why yet
  lateNoteNeeded?: boolean;
  // started after the office closed: the closing time ("HH:MM"), the office hours missed
  afterHours?: string | null;
};
export type AttSettings = {
  requireSod: boolean; graceMinutes: number; noSodAlertAt: string; autoAbsentAt: string; autoAbsentEnabled: boolean;
  // not in by halfDayAt: half-day absent; still not in by autoAbsentAt: absent
  halfDayAt?: string;
  // permissions a month (morning: come in late; evening: leave early)
  permissionsPerMonth?: number;
  // the morning permission time: in after permissionFrom, up to permissionUntil
  // (10:31–11:15 AM), a permission is used by itself while one is left
  permissionFrom?: string; permissionUntil?: string;
  // the evening permission time, in minutes before closing: End day from
  // eveningFromMins up to eveningUntilMins before closing (4:00–5:45 PM with a
  // 6 PM close) asks whether they're going out on a permission
  eveningFromMins?: number; eveningUntilMins?: number;
  requireEodNote: boolean; allowCorrections: boolean; deductCapacity: boolean;
  // late points by how late, off the overall score (Super Admin only)
  lateBands?: LateBand[];
  // Who besides admins sees the whole team's attendance, by position.
  teamView?: TeamView;
};
export type TeamView = { manager: boolean; asstManager: boolean; teamLead: boolean };

// Late points (server/src/attendance.js lateBands): by minutes late after
// opening, each band up to its minutes, the last until the half-day time. They
// come off the overall score; a morning permission or a lead's excuse clears
// them. Half-day absent and absent cost none.
export type LateBand = { upTo: number | null; pts: number };
export const DEFAULT_LATE_BANDS: LateBand[] = [{ upTo: 30, pts: 3 }, { upTo: 90, pts: 5 }, { upTo: null, pts: 6 }];
const hm = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return (h || 0) * 60 + (m || 0); };
// "HH:MM" that many minutes after opening
export const bandTime = (opening: string, minutes: number) => {
  const t = hm(opening) + minutes;
  return `${String(Math.floor(t / 60) % 24).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
};
export const bandMinutes = (opening: string, hhmm: string) => hm(hhmm) - hm(opening);
const clockOf = (hhmm: string) => { const d = new Date(); d.setHours(Math.floor(hm(hhmm) / 60), hm(hhmm) % 60, 0, 0); return clockTime(d); };
// "−3 until 9:30 AM · −5 until 10:30 AM · −6 until 11:00 AM"
export function lateBandWords(bands: LateBand[] | undefined, opening: string, halfDayAt: string) {
  return (bands?.length ? bands : DEFAULT_LATE_BANDS)
    .map((b) => `−${b.pts} until ${clockOf(b.upTo == null ? halfDayAt : bandTime(opening, b.upTo))}`).join(" · ");
}

// What a person shows as in Team today ("waiting" = not in yet; "permission" =
// came in late with a morning permission).
export type ShownStatus = AttStatus | "waiting" | "permission";
// A permission (server/src/attendance.js): asked ahead, approved, or used.
export type Permission = { id: string; date: string; part: "morning" | "evening"; status: "requested" | "approved" | "declined" | "used"; emergency: boolean; note: string | null };
export type PermissionRequest = { id: string; editorId: string; date: string; part: "morning" | "evening"; note: string | null };
export type TeamPerson = {
  editorId: string; name: string; imageUrl: string | null; designation: string | null;
  status: ShownStatus; row: AttRow | null; penalty: number;
  // permission requests waiting for a lead
  permissionRequests?: PermissionRequest[];
  // you can mark, excuse and answer for them (people below you)
  canAct?: boolean;
};
export type AttToday = {
  date: string; now: string; opening: string | null; closing: string | null;
  settings: AttSettings; role: HomeRole; scope: "all" | "self";
  checksIn: boolean; me: AttRow | null; team: TeamPerson[] | null;
  // yours this month (null before the database has permissions)
  permissions?: { perMonth: number; left: number; mine: Permission[] } | null;
  // your CL / SL this year, and how many requests wait for a manager (null
  // before the database has leave)
  leave?: TodayLeave | null;
};
export type TodayLeave = { year: number; counting: boolean; balance: LeaveBalance | null; waiting: number; teamWaiting: number; canApprove: boolean };

// The last answer is kept for this tab (today only), so Home shows your day
// at once and refreshes it in the background instead of waiting on the server.
const CACHE_KEY = "pulse-att-today";
const localYmd = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
function readCache(who: string): AttToday | null {
  try {
    const c = JSON.parse(window.sessionStorage.getItem(`${CACHE_KEY}:${who}`) || "null") as AttToday | null;
    return c && c.date === localYmd() ? c : null;
  } catch { return null; }
}

// `who`: the signed-in user's id, so a different login never sees another's day.
export function useAttendanceToday(enabled = true, who = "") {
  const [data, setData] = useState<AttToday | null>(() => (who ? readCache(who) : null));
  const [missing, setMissing] = useState(false);
  const refresh = useCallback(async () => {
    try {
      const d = await api<AttToday>("/attendance/today");
      setData(d);
      if (who) { try { window.sessionStorage.setItem(`${CACHE_KEY}:${who}`, JSON.stringify(d)); } catch { /* not kept, still shown */ } }
      setMissing(false);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setMissing(true);
    }
  }, [who]);
  useEffect(() => {
    if (!enabled) return;
    refresh();
    // every minute while the tab is in view
    const stop = whileVisible(refresh, 60_000);
    const on = () => refresh();
    window.addEventListener("pulse:attendance-changed", on);
    window.addEventListener("pulse:workday-changed", on);
    return () => {
      stop();
      window.removeEventListener("pulse:attendance-changed", on);
      window.removeEventListener("pulse:workday-changed", on);
    };
  }, [enabled, refresh]);
  return { data, missing, refresh };
}

// A lead's or manager's action on one person's day; says the day changed.
export async function attendanceAction(editorId: string, action: "excuse" | "undo" | "nudge" | "mark" | "correction" | "permission", body?: object) {
  const d = await api<{ attendance: AttRow | null }>(`/attendance/${editorId}/${action}`, { method: "POST", body: body ? JSON.stringify(body) : undefined });
  window.dispatchEvent(new Event("pulse:attendance-changed"));
  return d;
}

// "9:00" → minutes after midnight.
export const minutesOf = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

// Your own late start today, covered by one of your morning permissions (your
// choice: a start before the permission time stays late otherwise).
export async function coverLateWithPermission() {
  const d = await api<{ attendance: AttRow; permissions: { perMonth: number; left: number; mine: Permission[] } }>("/attendance/use-permission", { method: "POST" });
  window.dispatchEvent(new Event("pulse:attendance-changed"));
  return d;
}

// Ask ahead for a morning (come in late) or evening (leave early) permission.
export async function askPermission(date: string, part: "morning" | "evening", note?: string) {
  const d = await api<{ permissions: Permission[] }>("/attendance/permission", { method: "POST", body: JSON.stringify({ date, part, note }) });
  window.dispatchEvent(new Event("pulse:attendance-changed"));
  return d;
}
