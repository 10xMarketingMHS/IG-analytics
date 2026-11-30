// The tactical meeting report (Team › Report): each review's numbers, worked out
// the way Goals › Team goals works them out (lib/goal-periods.ts, server
// GET /goals/performance-all), so the deck and the Goals page always agree.
//   Goal card      — each goal counts up to its target (achievement())
//   Adjusted card  — with team goal credit and company task hours filling the
//                    missed goals (the server's scorePct), when there was such time
//   Deviation      — each goal not achieved, with the Problem / Solution / Action
//                    plan its person wrote (GET /strategy-suggestions)
// Pure functions: no React, so lib/tactical-deck.ts can be tried outside the app too.

import { achievement, bandOf, goalLines, monthName, periodBounds, tenths, type GoalLine, type PerfRow } from "@/lib/goal-periods";

export type Review = "h1" | "h2";
type TypeJobs = { contentFormatId: string; name: string | null; jobs: number; hours?: number };
type OtherTask = { taskId: string | null; title: string | null; typeName: string | null; hours: number };
export type PerfPerson = {
  rows: PerfRow[];
  creditHours?: number; credit?: TypeJobs[]; carried?: TypeJobs[];
  otherHours?: number; otherWork?: OtherTask[];
  shortHours?: number; filledHours?: number; stillShortHours?: number; scorePct?: number | null;
};
type OffCard = Record<string, { contentFormatId: string; name: string | null; done: number }[]>;
export type PerfAll = {
  month: string;
  people: Record<string, PerfPerson>;
  periods?: { h1: Record<string, PerfPerson>; h2: Record<string, PerfPerson> };
  offCard?: { m: OffCard; h1: OffCard; h2: OffCard };
};
export type SuggestionRow = { key: string; name?: string | null; problem?: string | null; solution?: string | null; actionPlan?: string | null; due?: string | null };
export type Suggestion = { editorId: string; rows: SuggestionRow[] | null };
export type ReportEditor = { id: string; name: string; designation?: string | null; employee_code?: string | null; active?: boolean };
// the month's pods (GET /pods): who's in which, and each pod's look (pic: its picture's stamp)
export type PodsMonth = {
  structure?: { pods: { id: string; name: string; color: string }[]; members: Record<string, { podId: string; roles?: string[] }> };
  looks?: Record<string, { pic?: string | null }>;
} | null;
// a pod in a review: the average of its people's adjusted goal cards (and before hours were added)
export type PodRank = {
  id: string; name: string; color: string; score: number; before: number; pic: string | null;
  people: { name: string; adjusted: number; lead: boolean }[];
};
// the review's best pod, the others below it, and how many reviews in a row it has been the best
export type BestPod = { pod: PodRank; others: PodRank[]; streak: number };

export type ReportLine = {
  id: string; name: string; target: number; done: number; pending: number; achieved: boolean;
  ownHours: number; creditHours: number; adjCount: number; adjX: number;
  // this person's done against the team's target for the type ("536% of 12.5")
  teamPct: number | null; teamTarget: number;
};
export type Chip = { text: string; pct: number; kind: "met" | "below" | "extra" };
export type ReportPerson = {
  id: string; name: string; short: string; designation: string; code: string;
  lines: ReportLine[]; goalCard: number; adjusted: number; hasFill: boolean;
  achievedCount: number; missed: number; hoursDone: number; pendingTotal: number;
  teamHours: number; companyHours: number; teamShare: number | null;
  // beyond their own target, or in types not on their card: what the team used, what's carried
  over: { name: string; over: number; used: number; carried: number }[];
  tasks: { title: string; count: number; hours: number }[];
  shortHours: number; stillShortHours: number; carriedHours: number;
  deviation: { name: string; done: number; target: number; pending: number; problem: string | null; solution: string | null; actionPlan: string | null; due?: string | null }[];
};
export type GapRow = { name: string; target: number; done: number; x: number; pending: number; short: number };
export type DeliveredRow = { name: string; target: number; done: number; x: number; carry: number; chips: Chip[] };
export type Report = {
  best: BestPod | null;
  org: string; month: string; review: Review;
  monthLong: string; monthUpper: string; monShort: string;
  range: string;          // "1–15" / "16–30"
  rangeMon: string;       // "1–15 Nov"
  next: string;           // where extra goes: "16–30" / "1–15 Dec"
  through: string | null; // the last day counted so far, while the review is still running
  upTo: string;           // the last day counted: today while it runs, else the review's last day
  people: ReportPerson[];
  teamAdjusted: number; teamBefore: number; missed: number; goals: number; onTrack: number;
  gaps: GapRow[]; met: GapRow[]; companyTasks: number; companyHours: number;
  delivered: DeliveredRow[];
};

const r1 = tenths;
const fmt = (n: number) => String(r1(n));

// First names, as the deck has them ("Muthu", "Sasil"); two people with the same
// first name get their second name's first letter ("Rahul R"), the other stays as is.
function shortNames(list: { id: string; name: string }[]) {
  const first = (n: string) => n.trim().split(/\s+/)[0] ?? n;
  const count = new Map<string, number>();
  for (const p of list) count.set(first(p.name).toLowerCase(), (count.get(first(p.name).toLowerCase()) ?? 0) + 1);
  const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);
  return new Map(list.map((p) => {
    const words = p.name.trim().split(/\s+/);
    const f = cap(words[0] ?? p.name);
    return [p.id, (count.get(f.toLowerCase()) ?? 0) > 1 && words[1] ? `${f} ${words[1][0].toUpperCase()}` : f];
  }));
}

// The pods of a review, best first: each pod's people who had goals in it.
export function rankPods(people: ReportPerson[], pods: PodsMonth): PodRank[] {
  const s = pods?.structure;
  if (!s?.pods?.length) return [];
  const out: PodRank[] = [];
  for (const pod of s.pods) {
    const ids = new Set(Object.entries(s.members ?? {}).filter(([, m]) => m.podId === pod.id).map(([id]) => id));
    const mine = people.filter((p) => ids.has(p.id));
    if (!mine.length) continue;
    const avg = (f: (p: ReportPerson) => number) => mine.reduce((t, p) => t + f(p), 0) / mine.length;
    out.push({
      id: pod.id, name: pod.name, color: pod.color, score: avg((p) => p.adjusted), before: avg((p) => p.goalCard),
      pic: pods?.looks?.[pod.id]?.pic ?? null,
      people: mine.map((p) => ({ name: p.name, adjusted: p.adjusted, lead: (s.members[p.id]?.roles ?? []).includes("lead") }))
        .sort((a, z) => z.adjusted - a.adjusted || a.name.localeCompare(z.name)),
    });
  }
  return out.sort((a, z) => z.score - a.score || z.before - a.before || a.name.localeCompare(z.name));
}

// earlier: the best pod's name in each review before this one, the latest first (null: none
// that review) — the streak runs while it's the same pod (pods are matched by name, month to month)
export function makeReport(args: {
  org: string; month: string; review: Review; perf: PerfAll; editors: ReportEditor[];
  suggestions: Suggestion[] | null; today?: Date; pods?: PodsMonth; earlier?: (string | null)[];
}): Report {
  const { month, review, perf, editors } = args;
  const card = perf.periods?.[review] ?? {};
  const offCard = perf.offCard?.[review] ?? {};
  const [, end] = periodBounds(month, review);
  const lastDay = Number(end.slice(8));
  const monShort = monthName(month, "short");
  const range = review === "h1" ? "1–15" : `16–${lastDay}`;
  const [y, m] = month.split("-").map(Number);
  const nextMonth = new Date(y, m, 1).toLocaleDateString("en-GB", { month: "short" });
  const monthEnd = Number(periodBounds(month, "h2")[1].slice(8));
  const next = review === "h1" ? `16–${monthEnd}` : `1–15 ${nextMonth}`;
  // still running: count up to today
  const today = args.today ?? new Date();
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const through = todayKey < end ? today.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : null;

  const byId = new Map(editors.map((e) => [e.id, e]));
  // everyone with a goal in the review, and everyone who did work in it
  const withGoals = editors
    .filter((e) => card[e.id] && goalLines(card[e.id].rows ?? [], review).length > 0)
    .map((e) => ({ e, p: card[e.id], lines: goalLines(card[e.id].rows ?? [], review) }));
  const names = shortNames([...new Set([...withGoals.map((x) => x.e.id), ...Object.keys(offCard)])]
    .map((id) => ({ id, name: byId.get(id)?.name ?? "Someone" })));

  // each type's team target (everyone's own targets added up), in the order the types come
  const typeOrder: string[] = [];
  const typeName = new Map<string, string>();
  const teamT = new Map<string, number>();
  for (const { lines } of withGoals) for (const l of lines) {
    if (!teamT.has(l.id)) { typeOrder.push(l.id); typeName.set(l.id, l.name); }
    teamT.set(l.id, (teamT.get(l.id) ?? 0) + l.target);
  }
  for (const list of Object.values(offCard)) for (const o of list) if (o.name && !typeName.has(o.contentFormatId)) typeName.set(o.contentFormatId, o.name);

  const sugBy = new Map((args.suggestions ?? []).map((s) => [s.editorId, s.rows ?? []]));
  const teamCreditTotal = withGoals.reduce((s, x) => s + (x.p.creditHours ?? 0), 0);

  const people: ReportPerson[] = withGoals.map(({ e, p, lines }) => {
    const a = achievement(lines);
    const teamHours = p.creditHours ?? 0, companyHours = p.otherHours ?? 0;
    const hasFill = teamHours + companyHours > 0 && p.scorePct != null;
    const adjusted = hasFill ? (p.scorePct as number) / 100 : a.x;
    const rl: ReportLine[] = lines.map((l: GoalLine) => {
      const adjCount = Math.min(l.target, l.adj.counted);
      const tt = teamT.get(l.id) ?? 0;
      return {
        id: l.id, name: l.name, target: l.target, done: l.done, pending: r1(Math.max(0, l.target - l.done)), achieved: l.done >= l.target,
        ownHours: r1(l.adj.ownHours), creditHours: r1(l.adj.creditHours), adjCount: r1(adjCount), adjX: l.target ? adjCount / l.target : 1,
        teamPct: tt > 0 ? l.done / tt : null, teamTarget: r1(tt),
      };
    });
    // work beyond their own targets, and in types not on their card
    const credit = new Map((p.credit ?? []).map((c) => [c.contentFormatId, c]));
    const carried = new Map((p.carried ?? []).map((c) => [c.contentFormatId, c]));
    const over: ReportPerson["over"] = [];
    for (const l of rl) if (l.done > l.target) over.push({ name: l.name, over: r1(l.done - l.target), used: r1(credit.get(l.id)?.jobs ?? 0), carried: r1(carried.get(l.id)?.jobs ?? 0) });
    for (const o of offCard[e.id] ?? []) over.push({ name: o.name ?? typeName.get(o.contentFormatId) ?? "A type", over: r1(o.done), used: r1(credit.get(o.contentFormatId)?.jobs ?? 0), carried: r1(carried.get(o.contentFormatId)?.jobs ?? 0) });
    over.sort((x, z) => z.over - x.over);
    // company tasks, the same title together
    const tasks = new Map<string, { title: string; count: number; hours: number }>();
    for (const t of p.otherWork ?? []) {
      const title = (t.title || t.typeName || "A task").trim();
      const k = title.toLowerCase();
      const x = tasks.get(k) ?? { title, count: 0, hours: 0 };
      x.count++; x.hours += t.hours ?? 0;
      tasks.set(k, x);
    }
    const rows = sugBy.get(e.id) ?? [];
    const rowOf = (key: string) => rows.find((r) => r.key === key);
    const missedLines = rl.filter((l) => !l.achieved);
    const deviation: ReportPerson["deviation"] = missedLines.map((l) => {
      const r = rowOf(l.id);
      return { name: l.name, done: l.done, target: l.target, pending: l.pending, problem: r?.problem || null, solution: r?.solution || null, actionPlan: r?.actionPlan || null, due: r?.due || null };
    });
    const all = rowOf("all");
    if (all && (all.problem || all.solution || all.actionPlan)) {
      deviation.push({ name: "All goals", done: NaN, target: NaN, pending: NaN, problem: all.problem || null, solution: all.solution || null, actionPlan: all.actionPlan || null, due: all.due || null });
    }
    return {
      id: e.id, name: e.name, short: names.get(e.id) ?? e.name,
      designation: (e.designation || "Team member").trim(), code: (e.employee_code || "").trim(),
      lines: rl, goalCard: a.x, adjusted, hasFill,
      achievedCount: rl.filter((l) => l.achieved).length, missed: a.missed,
      hoursDone: r1(rl.reduce((s, l) => s + l.ownHours, 0)),
      pendingTotal: r1(missedLines.reduce((s, l) => s + l.pending, 0)),
      teamHours: r1(teamHours), companyHours: r1(companyHours),
      teamShare: teamCreditTotal > 0 && teamHours > 0 ? teamHours / teamCreditTotal : null,
      over, tasks: [...tasks.values()].map((t) => ({ ...t, hours: r1(t.hours) })).sort((x, z) => z.hours - x.hours),
      shortHours: r1(p.shortHours ?? 0), stillShortHours: r1(p.stillShortHours ?? 0),
      carriedHours: r1((p.carried ?? []).reduce((s, c) => s + (c.hours ?? 0), 0)),
      deviation,
    };
  }).sort((x, z) => z.adjusted - x.adjusted || x.name.localeCompare(z.name));

  const avg = (f: (p: ReportPerson) => number) => (people.length ? people.reduce((s, p) => s + f(p), 0) / people.length : 0);

  // where the gaps are: each type across everyone, each person counted up to their own target
  const gapsAll: GapRow[] = typeOrder.map((id) => {
    let t = 0, d = 0, short = 0;
    for (const p of people) for (const l of p.lines) if (l.id === id) { t += l.target; d += Math.min(l.done, l.target); if (!l.achieved) short++; }
    return { name: typeName.get(id) ?? "A type", target: r1(t), done: r1(d), x: t ? d / t : 1, pending: r1(Math.max(0, t - d)), short };
  });
  const gaps = gapsAll.filter((g) => g.x < 1 - 1e-9).sort((a, z) => a.x - z.x || a.name.localeCompare(z.name));
  const met = gapsAll.filter((g) => g.x >= 1 - 1e-9);

  // who delivered what: each type's team target and everyone's part of it
  const delivered: DeliveredRow[] = typeOrder.map((id) => {
    const T = teamT.get(id) ?? 0;
    const chips: (Chip & { done: number; rank: number })[] = [];
    let D = 0;
    for (const p of people) {
      const l = p.lines.find((x) => x.id === id);
      if (!l) continue;
      D += l.done;
      const pct = T ? l.done / T : 0;
      chips.push(l.achieved
        ? { text: `${p.short} ${fmt(l.done)}`, pct, kind: "met", done: l.done, rank: 0 }
        : { text: `${p.short} ${fmt(l.done)}/${fmt(l.target)}`, pct, kind: "below", done: l.done, rank: 2 });
    }
    for (const [eid, list] of Object.entries(offCard)) for (const o of list) {
      if (o.contentFormatId !== id) continue;
      D += o.done;
      chips.push({ text: `${names.get(eid) ?? "Someone"} +${fmt(o.done)}`, pct: T ? o.done / T : 0, kind: "extra", done: o.done, rank: 1 });
    }
    chips.sort((a, z) => a.rank - z.rank || z.done - a.done || a.text.localeCompare(z.text));
    return { name: typeName.get(id) ?? "A type", target: r1(T), done: r1(D), x: T ? D / T : 1, carry: r1(Math.max(0, D - T)), chips: chips.map(({ text, pct, kind }) => ({ text, pct, kind })) };
  }).filter((r) => r.target > 0);

  const allTasks = people.flatMap((p) => p.tasks);
  const ranked = rankPods(people, args.pods ?? null);
  let best: BestPod | null = null;
  if (ranked.length) {
    const name = ranked[0].name.trim().toLowerCase();
    let streak = 1;
    for (const n of args.earlier ?? []) { if (n && n.trim().toLowerCase() === name) streak++; else break; }
    best = { pod: ranked[0], others: ranked.slice(1), streak };
  }
  return {
    best,
    org: args.org || "Echo", month, review,
    monthLong: monthName(month), monthUpper: new Date(y, m - 1, 1).toLocaleDateString("en-GB", { month: "long" }).toUpperCase(), monShort,
    range, rangeMon: `${range} ${monShort}`, next, through, upTo: through ?? `${Number(end.slice(8))} ${monShort}`,
    people,
    teamAdjusted: avg((p) => p.adjusted), teamBefore: avg((p) => p.goalCard),
    missed: people.reduce((s, p) => s + p.missed, 0), goals: people.reduce((s, p) => s + p.lines.length, 0),
    onTrack: people.filter((p) => p.adjusted >= 0.8).length,
    gaps, met, companyTasks: allTasks.reduce((s, t) => s + t.count, 0), companyHours: r1(allTasks.reduce((s, t) => s + t.hours, 0)),
    delivered,
  };
}

export const bandFor = bandOf;
