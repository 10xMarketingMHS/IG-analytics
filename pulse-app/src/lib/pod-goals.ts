// Pod goals (server/src/routes/pod-goals.js): the kinds, and how each goal
// stands — one rule for Goals › Pod goals and the cards on Pods.
import { tenths } from "@/lib/goal-periods";

export type PodGoalKind = "count" | "followers" | "leads" | "conversions" | "impressions" | "cpl" | "roas" | "hook" | "hold";
export type PodGoal = { id: string; podId: string; name: string; kind: PodGoalKind; target: number; value: number | null; r1Actual: number | null; r2Actual: number | null };
export type AdNums = { ads: number; leads: number | null; conversions: number | null; impressions: number | null; spend: number | null; cpl: number | null; roas: number | null; hook: number | null; hold: number | null };
export type FollowerChannel = { id: string; provider: string; name: string; brand: string | null; now: number; r1: number; r2: number; month: number };
export type Followers = { accounts: number; now: number; r1: number; r2: number; month: number; list: FollowerChannel[] };
export type Half = { target: number; done: number; pct: number | null; missed: number };
export type PodMember = { editorId: string; name: string; imageUrl: string | null; designation: string | null; h1: Half; h2: Half };
export type PodChannel = { key: string; kind: "channel" | "ads"; id: string; name: string };
export type PodRow = {
  id: string; name: string; kind: "organic" | "ads" | "floater"; color: string; memberIds: string[]; leadIds: string[]; channels: PodChannel[];
  // what it makes (Pods): null, both Social and Ads
  workKinds?: string[] | null;
  canType: boolean; goals: PodGoal[]; followers: Followers | null; ads: { r1: AdNums; r2: AdNums; month: AdNums; tracker: boolean } | null;
  effort: PodMember[]; plan: { key: string; name: string; kind: "channel" | "ads"; need: number; done: number }[];
};
export type PodGoalsResp = { ready: boolean; error?: string; month: string; prevMonth?: string; canEdit: boolean; me: string | null; inPods?: number; adsReady?: boolean; pods: PodRow[] };

export const n0 = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 1 });
// rupees, Indian grouping: ₹5,80,000 · a crore and up: ₹1.2 Cr
export const inr = (n: number) => (n >= 1e7 ? `₹${(n / 1e7).toLocaleString("en-IN", { maximumFractionDigits: 2 })} Cr` : `₹${n.toLocaleString("en-IN", { maximumFractionDigits: n < 100 ? 2 : 0 })}`);

// rate: a level to reach each review (not added up); lower: less is better (cost per lead)
export const KIND: Record<PodGoalKind, { label: string; short: string; rate: boolean; lower?: boolean; ads?: boolean; fmt: (n: number) => string }> = {
  // Leads, Conversions… from the pod's own channels (organic): Echo doesn't record those, so they're typed in
  count: { label: "Typed in (organic leads, conversions…)", short: "From the pod's channels · typed in at the meetings", rate: false, fmt: n0 },
  followers: { label: "Followers", short: "New followers of the pod's channels", rate: false, fmt: n0 },
  leads: { label: "Ad leads", short: "From the pod's ad brands' ads", rate: false, ads: true, fmt: n0 },
  conversions: { label: "Ad conversions", short: "From the pod's ad brands' ads", rate: false, ads: true, fmt: n0 },
  impressions: { label: "Impressions (ads)", short: "How often the pod's ad brands' ads were shown", rate: false, ads: true, fmt: n0 },
  cpl: { label: "Cost per lead (ads)", short: "Spend ÷ leads of the pod's ad brands", rate: true, lower: true, ads: true, fmt: inr },
  roas: { label: "ROAS (ads)", short: "Average ROAS of the pod's ad brands", rate: true, ads: true, fmt: (n) => `${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}×` },
  hook: { label: "Hook rate (ads)", short: "Average hook rate of the pod's ad brands", rate: true, ads: true, fmt: (n) => `${n0(n)}%` },
  hold: { label: "Hold rate (ads)", short: "Average hold rate of the pod's ad brands", rate: true, ads: true, fmt: (n) => `${n0(n)}%` },
};
export const KIND_ORDER: PodGoalKind[] = ["count", "followers", "leads", "conversions", "impressions", "hook", "hold", "cpl", "roas"];

// how far along the month is: 0 not started, 1 over
export function elapsedOf(month: string, now = new Date()) {
  const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  if (month < ym) return 1;
  if (month > ym) return 0;
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  return now.getDate() / last;
}

export type Standing = { target: number; r1t: number; r2t: number; a1: number | null; a2: number | null; month: number | null; value: number; pct: number | null; text: string; cls: "" | "good" | "warn" | "bad" };

// A goal's standing. A sum (a count, followers, leads, conversions): each review
// against half its target (Review 1 the first half), the month against all of it,
// and whether it's on pace. A rate (cost per lead, ROAS, hook, hold): the same
// level each review, the month's level against it.
export function standingOf(g: { kind: PodGoalKind; target: number; value?: number | null; r1Actual?: number | null; r2Actual?: number | null }, pod: Pick<PodRow, "followers" | "ads">, elapsed: number): Standing {
  const k = KIND[g.kind];
  const target = Number(g.target) || 0;
  const ad = (h: "r1" | "r2" | "month") => (pod.ads ? (pod.ads[h][g.kind as keyof AdNums] as number | null) : null);
  if (k.rate) {
    const a1 = ad("r1"), a2 = ad("r2"), month = ad("month");
    if (month == null || !target) return { target, r1t: target, r2t: target, a1, a2, month, value: 0, pct: null, text: month == null ? (pod.ads?.month.ads ? "No results yet" : "No ads yet") : "—", cls: "" };
    const met = k.lower ? month <= target : month >= target;
    const pct = k.lower ? target / month : month / target;
    const text = met ? "Met" : k.lower ? `Over by ${k.fmt(tenths(month - target))}` : `Under by ${k.fmt(tenths(target - month))}`;
    return { target, r1t: target, r2t: target, a1, a2, month, value: 0, pct, text, cls: met ? "good" : elapsed === 1 ? "bad" : "warn" };
  }
  const r1t = tenths(target / 2), r2t = tenths(target - r1t);
  let a1: number, a2: number, month: number;
  if (g.kind === "followers") {
    const f = pod.followers;
    // nothing to count from: say so, rather than "behind"
    if (f && !f.accounts) return { target, r1t, r2t, a1: null, a2: null, month: null, value: 0, pct: null, text: "No connected account", cls: "" };
    a1 = f?.r1 ?? 0; a2 = f?.r2 ?? 0; month = f?.month ?? 0;
  } else if (k.ads) {
    if (pod.ads && ad("month") == null) {
      return { target, r1t, r2t, a1: null, a2: null, month: null, value: 0, pct: null, text: pod.ads.month.ads ? "No results yet" : "No ads yet", cls: "" };
    }
    a1 = ad("r1") ?? 0; a2 = ad("r2") ?? 0; month = ad("month") ?? 0;
  } else {
    a1 = g.r1Actual ?? 0; a2 = g.r2Actual ?? 0; month = a1 + a2;
  }
  const value = g.kind === "count" ? Number(g.value) || 0 : 0;
  const pct = target ? month / target : null;
  const text = !target ? "—" : month >= target ? "Met"
    : elapsed === 0 ? "Not started" : elapsed === 1 ? `Short by ${k.fmt(target - month)}`
    : (pct ?? 0) >= elapsed - 0.05 ? "On pace" : `Behind by ${k.fmt(Math.ceil(target * elapsed - month))}`;
  const cls = !target ? "" : month >= target ? "good" : elapsed === 1 ? "bad" : (pct ?? 0) >= elapsed - 0.05 ? "good" : "warn";
  return { target, r1t, r2t, a1, a2, month, value, pct, text, cls };
}
