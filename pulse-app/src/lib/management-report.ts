// The management review deck (Team › Report › Management): Media House's effort and
// result goals, and each person's results, in the team's "MHT" layout. Numbers:
//   Effort goals  — each content type across the team: everyone's targets added up
//                   against everything done in it (as "Who delivered what"); or the
//                   rows chosen on the Report page (GET /report/settings): chosen types,
//                   in that order, several on one row added together ("Reels")
//   Result goals  — Goals › Lead goals (key results), the same names added up across
//                   leads; Followers is read from the connected accounts
//   Action plan   — effort rows: what the editors wrote in their deviation forms for
//                   those content types (GET /strategy-suggestions), each by first name;
//                   result rows: what the Team Lead wrote on Goals › Lead goals (GET
//                   /report/plans), with its date. The full month takes Review 2's, else
//                   Review 1's; two leads' plans both show, by name
//   Individual    — each person's goals: Actual counts the team goal credit and company
//                   task hours that filled missed goals (the goal card's count), each
//                   goal up to 100%
// A Review 1 deck covers the 1st–15th; a Review 2 deck the 16th–end and the full month,
// with both halves' individual results.

import { goalLines, monthName, periodBounds, tenths, type Period } from "@/lib/goal-periods";
import { makeReport, type PerfAll, type ReportEditor, type Review, type Suggestion } from "@/lib/tactical-report";

export type LeadGoalsResp = {
  goals?: { editorId?: string; name: string; kind: "count" | "followers"; target: number; r1Actual: number | null; r2Actual: number | null }[];
  followers?: { accounts: number; r1: number; r2: number; month: number } | null;
  leads?: { id: string; name: string; imageUrl?: string | null }[];
} | null;
// the Team Leads' action plans (GET /report/plans): per review, per key result (its name, lower case),
// with its problem and solution (a Team Lead's review, like a deviation form)
export type ReportPlan = { half: Review; kind: "effort" | "result"; key: string; editorId: string; editorName: string; plan: string; due: string | null; problem?: string; solution?: string };
export const planKey = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

// the Management deck's chosen effort rows (null: every type, each its own row)
export type EffortChoice = { label: string; formats: string[] }[] | null;
// extra: a key result with no target (0) that was still done — shown as achieved, outside the efficiency
export type MgmtRow = { name: string; target: number; actual: number | null; eff: number | null; plan: string | null; date: string | null; extra?: boolean };
export type MgmtPeriod = { key: Period; label: string; short: string; effort: MgmtRow[]; result: MgmtRow[] };
export type MgmtPerson = { name: string; designation: string; rows: { name: string; target: number; actual: number; eff: number }[]; target: number; actual: number; eff: number };
export type Mgmt = {
  org: string; month: string; review: Review;
  title: string;            // "16 NOV to 30 NOV 26"
  monthShort: string;       // "Nov"
  periods: MgmtPeriod[];
  individuals: { label: string; people: MgmtPerson[] }[];
  // the headline numbers for the section slide
  effortEff: number | null; resultEff: number | null; peopleEff: number | null;
};

const r1 = tenths;
const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`;

function periodLabel(month: string, per: Period) {
  const [a, b] = periodBounds(month, per);
  const mon = monthName(month, "short");
  return `${ordinal(Number(a.slice(8)))} ${mon} – ${ordinal(Number(b.slice(8)))} ${mon}`;
}

// What the Team Lead wrote for a key result in a period (the full month: Review 2's, else Review 1's)
function planFor(name: string, per: Period, plans: ReportPlan[] | null): { plan: string | null; date: string | null } {
  const key = planKey(name);
  const of = (h: Review) => (plans ?? []).filter((p) => p.half === h && p.kind === "result" && p.key === key && (p.plan.trim() || p.due));
  const hits = per === "m" ? (of("h2").length ? of("h2") : of("h1")) : of(per);
  if (!hits.length) return { plan: null, date: null };
  const first = (n: string) => n.trim().split(/\s+/)[0];
  const plan = hits.length === 1 ? hits[0].plan.trim() || null
    : hits.filter((p) => p.plan.trim()).map((p) => `${first(p.editorName)}: ${p.plan.trim()}`).join("\n") || null;
  const due = hits.map((p) => p.due).filter(Boolean).sort()[0] ?? null;
  const date = due ? new Date(`${due}T00:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : null;
  return { plan, date };
}

// the review's deviation forms (GET /strategy-suggestions list), each review on its own
export type ReviewForms = Record<Review, Suggestion[] | null>;
const firstName = (n: string) => { const f = n.trim().split(/\s+/)[0] || "Someone"; return f[0].toUpperCase() + f.slice(1); };

// What the editors wrote as their action plan for these content types in a period, each by
// first name (the full month: Review 2's forms, else Review 1's), and the soonest "by when" they gave.
function formPlan(formats: string[], per: Period, forms: ReviewForms | null, names: Map<string, string>): { plan: string | null; date: string | null } {
  const ids = new Set(formats);
  const of = (h: Review) => (forms?.[h] ?? []).flatMap((s) => {
    const rows = (s.rows ?? []).filter((r) => ids.has(r.key) && r.actionPlan?.trim());
    const mine = [...new Set(rows.map((r) => r.actionPlan!.trim().replace(/\s+/g, " ")))];
    return mine.length ? [{ who: firstName(names.get(s.editorId) ?? ""), plan: mine.join(" · "), dues: rows.map((r) => r.due).filter((d): d is string => !!d) }] : [];
  });
  const hits = per === "m" ? (of("h2").length ? of("h2") : of("h1")) : of(per);
  if (!hits.length) return { plan: null, date: null };
  const due = hits.flatMap((x) => x.dues).sort()[0] ?? null;
  const date = due ? new Date(`${due}T00:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : null;
  return { plan: hits.sort((a, b) => a.who.localeCompare(b.who)).map((x) => `${x.who}: ${x.plan}`).join("\n"), date };
}

// Each content type across the team in a period: everyone's own targets, and all that was done
// (in the rows chosen, when there are: their types added together, in their order)
function effortRows(perf: PerfAll, per: Period, forms: ReviewForms | null, names: Map<string, string>, chosen: EffortChoice = null): MgmtRow[] {
  const card = per === "m" ? perf.people : perf.periods?.[per] ?? {};
  const off = perf.offCard?.[per] ?? {};
  const order: string[] = [], name = new Map<string, string>(), T = new Map<string, number>(), D = new Map<string, number>();
  for (const p of Object.values(card)) for (const l of goalLines(p.rows ?? [], per)) {
    if (!T.has(l.id)) { order.push(l.id); name.set(l.id, l.name); }
    T.set(l.id, (T.get(l.id) ?? 0) + l.target);
    D.set(l.id, (D.get(l.id) ?? 0) + l.done);
  }
  for (const list of Object.values(off)) for (const o of list) if (T.has(o.contentFormatId)) D.set(o.contentFormatId, (D.get(o.contentFormatId) ?? 0) + o.done);
  if (chosen?.length) {
    return chosen.map((row) => {
      const t = r1(row.formats.reduce((n, id) => n + (T.get(id) ?? 0), 0)), a = r1(row.formats.reduce((n, id) => n + (D.get(id) ?? 0), 0));
      return { name: row.label, target: t, actual: a, eff: t ? a / t : null, ...formPlan(row.formats, per, forms, names) };
    }).filter((r) => r.target > 0);
  }
  return order.map((id) => {
    const t = r1(T.get(id) ?? 0), a = r1(D.get(id) ?? 0);
    return { name: name.get(id) ?? "A type", target: t, actual: a, eff: t ? a / t : null, ...formPlan([id], per, forms, names) };
  }).filter((r) => r.target > 0);
}

// Lead goals in a period: a half's target is half the month's; Followers from the accounts
function resultRows(lg: LeadGoalsResp, per: Period, plans: ReportPlan[] | null): MgmtRow[] {
  const goals = lg?.goals ?? [];
  const by = new Map<string, { name: string; kind: string; target: number; actual: number | null }>();
  const share = per === "m" ? 1 : 0.5;
  for (const g of goals) {
    const k = planKey(g.name);
    const x = by.get(k) ?? { name: g.name.trim().replace(/\s+/g, " "), kind: g.kind, target: 0, actual: null as number | null };
    x.target += (g.target ?? 0) * share;
    if (g.kind === "followers") {
      const f = lg?.followers;
      x.actual = f && f.accounts ? (per === "h1" ? f.r1 : per === "h2" ? f.r2 : f.month) : null;
    } else {
      const v = per === "h1" ? g.r1Actual : per === "h2" ? g.r2Actual : g.r1Actual == null && g.r2Actual == null ? null : (g.r1Actual ?? 0) + (g.r2Actual ?? 0);
      if (v != null) x.actual = (x.actual ?? 0) + v;
    }
    by.set(k, x);
  }
  return [...by.values()].map((x) => {
    const t = r1(x.target), a = x.actual == null ? null : r1(x.actual);
    // no target but done (L2 Conversions at 0): it shows, as achieved
    const extra = t <= 0 && (a ?? 0) > 0;
    return { name: x.name, target: t, actual: a, eff: a != null && t ? a / t : null, extra, ...planFor(x.name, per, plans) };
  }).filter((r) => r.target > 0 || r.extra);
}

export function makeMgmt(args: {
  org: string; month: string; review: Review; perf: PerfAll; editors: ReportEditor[];
  leadGoals: LeadGoalsResp; plans: ReportPlan[] | null; forms?: ReviewForms | null; today?: Date; effort?: EffortChoice;
}): Mgmt {
  const { month, review, perf, editors } = args;
  const [y, m] = month.split("-").map(Number);
  const [a, b] = periodBounds(month, review);
  const MON = monthName(month, "short").toUpperCase();
  const pers: Period[] = review === "h1" ? ["h1"] : ["h2", "m"];
  const names = new Map(editors.map((e) => [e.id, e.name]));
  const periods: MgmtPeriod[] = pers.map((per) => ({
    key: per, label: periodLabel(month, per), short: per === "m" ? monthName(month) : `${periodBounds(month, per)[0].slice(8).replace(/^0/, "")}–${Number(periodBounds(month, per)[1].slice(8))} ${monthName(month, "short")}`,
    effort: effortRows(perf, per, args.forms ?? null, names, args.effort ?? null), result: resultRows(args.leadGoals, per, args.plans),
  }));
  // each person's results in a half (both halves in a Review 2 deck), A to Z
  const halves: Review[] = review === "h1" ? ["h1"] : ["h1", "h2"];
  const individuals = halves.map((h) => {
    const r = makeReport({ org: args.org, month, review: h, perf, editors, suggestions: null, today: args.today });
    const people: MgmtPerson[] = r.people.map((p) => {
      const rows = p.lines.map((l) => ({ name: l.name, target: l.target, actual: r1(l.adjCount), eff: l.target ? Math.min(1, l.adjCount / l.target) : 1 }));
      const target = r1(rows.reduce((t, x) => t + x.target, 0)), actual = r1(rows.reduce((t, x) => t + x.actual, 0));
      return { name: p.name, designation: p.designation, rows, target, actual, eff: target ? Math.min(1, actual / target) : 1 };
    }).sort((x, z) => x.name.localeCompare(z.name));
    return { label: periodLabel(month, h), people };
  });
  const first = periods[0];
  const sumEff = (rows: MgmtRow[]) => {
    const ok = rows.filter((x) => x.actual != null);
    const t = ok.reduce((s, x) => s + x.target, 0);
    return t ? ok.reduce((s, x) => s + Math.min(x.actual as number, x.target), 0) / t : null;
  };
  const last = individuals[individuals.length - 1].people;
  return {
    org: args.org || "Echo", month, review,
    title: `${Number(a.slice(8))} ${MON} to ${Number(b.slice(8))} ${MON} ${String(y).slice(2)}`,
    monthShort: new Date(y, m - 1, 1).toLocaleDateString("en-GB", { month: "short" }),
    periods, individuals,
    effortEff: sumEff(first.effort), resultEff: sumEff(first.result),
    peopleEff: last.length ? last.reduce((s, p) => s + p.eff, 0) / last.length : null,
  };
}

// The content types with a goal this month, in order (for choosing the effort rows)
export function effortTypes(perf: PerfAll): { id: string; name: string; target: number }[] {
  const seen = new Map<string, { id: string; name: string; target: number }>();
  for (const p of Object.values(perf.people ?? {})) for (const l of goalLines(p.rows ?? [], "m")) {
    const x = seen.get(l.id) ?? { id: l.id, name: l.name, target: 0 };
    x.target = r1(x.target + l.target);
    seen.set(l.id, x);
  }
  return [...seen.values()];
}

// A key result is short in a review when it's below that review's share of the month's
// target (Review 1 half of it, Review 2 the rest) — as Lead goals counts it. Followers is
// read from the connected accounts. Each Team Lead's short key results need their action
// plan (Goals › Lead goals) before the review's decks open.
export function shortKeyResults(lg: LeadGoalsResp, half: Review): { leadId: string; key: string; name: string }[] {
  const out: { leadId: string; key: string; name: string }[] = [];
  for (const g of lg?.goals ?? []) {
    if (!g.editorId || !(g.target > 0)) continue;
    const first = tenths(g.target / 2), target = half === "h1" ? first : tenths(g.target - first);
    const actual = g.kind === "followers"
      ? (lg?.followers?.accounts ? (half === "h1" ? lg.followers.r1 : lg.followers.r2) : null)
      : half === "h1" ? g.r1Actual : g.r2Actual;
    if (target > 0 && (actual ?? 0) < target) out.push({ leadId: g.editorId, key: planKey(g.name), name: g.name.trim() });
  }
  return out;
}

export const mgmtFileName = (g: Mgmt) => `Tactical Meeting — ${monthName(g.month).split(" ")[0]} ${g.review === "h1" ? "1–15" : `16–${Number(periodBounds(g.month, "h2")[1].slice(8))}`} (Management).pptx`;
