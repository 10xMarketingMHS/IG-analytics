// Ads › Tracker (server/src/ad-tracker.js): every finished ad, numbered
// ADID 1, ADID 2… across the Ads teams — Echo's copy of the "VSL Ads Tracker"
// sheet, which it replaces. Data: GET /ad-tracker.
import { useEffect, useState } from "react";
import type { AdResults } from "@/lib/ad-results";
import { api } from "@/lib/api";

export type ListKey = "category" | "persona" | "angle" | "format";
export const LIST_KEYS: ListKey[] = ["category", "persona", "angle", "format"];
export const LIST_WORDS: Record<ListKey, string> = { category: "Category", persona: "Persona", angle: "Angle", format: "Format" };

// An Ad task's Persona, Angle and Format: picked from these lists (kept by the
// Admins and the Super Admin in Ads › Tracker › Lists) when it's made, needed
// before it's handed in, and its tracker row starts with them.
export const AD_DETAILS = [
  { key: "persona", field: "ad_persona", api: "adPersona", word: "Persona" },
  { key: "angle", field: "ad_angle", api: "adAngle", word: "Angle" },
  { key: "format", field: "ad_format", api: "adFormat", word: "Format" },
] as const;
let listsAsked: Promise<Record<ListKey, string[]> | null> | null = null;
// The lists, asked once (forgetAdLists after they change); null until there.
export function useAdLists(on: boolean) {
  const [lists, setLists] = useState<Record<ListKey, string[]> | null>(null);
  useEffect(() => {
    if (!on) return;
    let alive = true;
    listsAsked ??= api<{ lists: Record<ListKey, string[]> | null }>("/ad-tracker/lists")
      .then((r) => r.lists)
      .catch(() => { listsAsked = null; return null; });
    listsAsked.then((l) => { if (alive) setLists(l); });
    return () => { alive = false; };
  }, [on]);
  return lists;
}
export const forgetAdLists = () => { listsAsked = null; };

export type Typed = {
  publishedOn: string | null; adStatus: string | null; hookRate: number | null; holdRate: number | null;
  leads: number | null; conversions: number | null; roas: number | null;
};
export type ResultKey = keyof Typed;
// where a shown result came from: Animus, an ad's own typed numbers, the row's typed ones
export type From = "animus" | "ad" | "typed" | null;

export type TrackerRow = {
  id: string; adNo: number | null; taskId: string | null; taskRef: string | null; taskStatus: string | null; typeName: string | null;
  teamId: string | null; teamName: string | null; madeOn: string | null;
  editorId: string | null; editorName: string | null; editorImage: string | null;
  title: string; category: string | null; persona: string | null; angle: string | null; format: string | null;
  rawLink: string | null; link: string | null; status: "Publish" | "Pending" | "Done" | null; notes: string | null;
  source: "echo" | "sheet" | "manual"; sheetRow: number | null;
  ads: { id: string; ref: string; recordedBy: string; results: AdResults | null }[];
  typed: Typed; shown: Typed; from: Record<ResultKey, From>; spend: number | null;
  window: string | null; createdAt: string; updatedAt: string;
};

export type TrackerData = {
  nextNo: number | null; lists: Record<ListKey, string[]>; importedAt: string | null; importedBy: string | null;
  today: string; rows: TrackerRow[]; canEdit: boolean; canResults: boolean;
  // the lists themselves (Persona, Angle, Format, Category): Admins and the Super Admin
  canLists?: boolean;
  // the Category list is the Ads task types in Settings (Tasks & time › Ads)
  categoryFromTypes?: boolean;
  teams: { id: string; name: string }[]; people: { id: string; name: string; imageUrl: string | null }[];
  statuses: string[]; adStatuses: string[];
};

// What a row still needs: its four details, and an Animus number once it's to be published.
export const missingDetails = (r: TrackerRow) => LIST_KEYS.filter((k) => !r[k]);
export const needsAnimus = (r: TrackerRow) => r.ads.length === 0 && r.status !== "Done";
// 14 days past going live, and no results in yet
export const resultsDue = (r: TrackerRow) => r.window === "Overdue" && r.shown.hookRate == null && r.shown.leads == null;
// approved in Echo and not all filled in yet (the sidebar's Ads number counts these)
export const isNew = (r: TrackerRow) => r.source === "echo" && missingDetails(r).length > 0;

// Is the ad out? Stopped when its Ad status is Inactive (Animus sends this, or it's
// typed); published when it's marked Publish; Done rows aren't run as an ad;
// anything else isn't published yet. Shown as a dot before the title.
export type LiveState = "live" | "waiting" | "stopped" | "done";
export const liveStateOf = (r: TrackerRow): LiveState =>
  r.shown.adStatus === "Inactive" ? "stopped" : r.status === "Publish" ? "live" : r.status === "Done" ? "done" : "waiting";
export const LIVE_WORDS: Record<LiveState, string> = {
  live: "Published", waiting: "Not published yet", stopped: "Stopped", done: "Marked Done",
};

export const adNoWords =(n: number | null | undefined) => (n == null ? "—" : `ADID ${n}`);
// "AD 160", "ad160", "160" → 160
export function adNoOf(raw: string): number | null {
  const m = raw.trim().match(/^(?:ad(?:id)?[\s\-_]*)?0*(\d{1,6})$/i);
  return m ? Number(m[1]) : null;
}
// "2026-11-03" → "3 Nov"; another year → "3 Nov 25"
export function dayWords(ymd: string | null, today: string) {
  if (!ymd) return "—";
  const d = new Date(`${ymd}T12:00:00`);
  const same = ymd.slice(0, 4) === today.slice(0, 4);
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(same ? {} : { year: "2-digit" }) });
}
export const monthKey = (ymd: string | null) => (ymd ? ymd.slice(0, 7) : "none");
export const monthWords = (key: string) => (key === "none" ? "No date" : new Date(`${key}-01T12:00:00`).toLocaleDateString("en-GB", { month: "short", year: "numeric" }));
