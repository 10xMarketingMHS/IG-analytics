import { useResource } from "@/lib/use-resource";
import type { WorkCalendar } from "@/lib/work-calendar";
import type { AttSettings } from "@/lib/use-attendance";

// The organisation's own settings (Settings › General): its name, which day a
// week starts on, and the work calendar. canSaveSettings is false until the
// database has the change that stores the week start and calendar.
export type Org = {
  name: string;
  weekStart: "mon" | "sun";
  calendar: WorkCalendar;
  calendarSaved: boolean;
  canSaveSettings: boolean;
  // Settings › Attendance (missing before the server has it).
  attendance?: AttSettings;
  // Settings › Tasks & time › Scheduling: each post scheduled a Schedule job, or not (off by default)
  scheduling?: { perPostJob: boolean };
  // Settings › Workspace › People in a pod: the most a pod may have (2 till it's set)
  pods?: { maxPeople: number };
  // Settings › Tasks & time › Pod review chain (server/src/review-route.js)
  podReview?: { on: boolean; pod: boolean; lead: boolean; manager: "approve" | "notify" | "off"; passHours: number | null };
  // Settings › Tasks & time › Review hand-offs: hours a review waits before
  // the Team Leads, the Asst. Managers, then the Managers can review it too
  // (null: never; Asst. Managers: with the Managers)
  review?: { leadHours: number | null; asstHours?: number | null; managerHours: number | null };
  // Whether you may change what only the Super Admin changes: the work
  // calendar, task points, attendance penalties, the scoring bands and Access.
  superAdmin?: boolean;
};

export function useOrg() {
  const { data, refetch } = useResource<{ org: Org }>("/org");
  return { org: data?.org ?? null, refetch };
}

export function useIsSuper() {
  return !!useOrg().org?.superAdmin;
}
