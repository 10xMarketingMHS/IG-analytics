import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { api, API_BASE, getActiveWorkspaceId, ApiError } from "@/lib/api";
import { useWorkspaces } from "@/lib/workspaces-context";
import { useAuth } from "@/lib/auth-context";
import { useEditors } from "@/lib/use-editors";
import { useResource } from "@/lib/use-resource";
import { gradFor } from "@/lib/editor-visuals";
import { ymd } from "@/lib/task-points";
import { onTasksChanged } from "@/lib/task-events";
import { byPosition } from "@/lib/home-role";
import { DEFAULT_SHARES, DISCIPLINE_CRITERIA, disciplineParts, goalBreakdown, RATER_LABEL, RATER_ROLES, type ByRole, type RaterRole, type Ratings, type Shares } from "@/lib/goal-points";
import {
  achievement, bandOf, currentPeriod, goalLines, monthName, pctText, periodBounds, periodLabel, tenths,
  type GoalLine, type PerfRow, type Period,
} from "@/lib/goal-periods";
import type { Editor } from "@/lib/types";
import { PositionMark } from "@/components/position-mark";
import { OrgGoals } from "@/pages/goals-org";
import { SetGoals } from "@/pages/goals-set";
import { BrandGoals } from "@/pages/goals-brand";
import { LeadGoals } from "@/pages/goals-lead";
import { PodGoals } from "@/pages/goals-pod";
import { TacButton, TacEditor, TacNudge, TacStrip, useTactical, type Tactical } from "@/pages/goals-tactical";
import "./goals.css";

// Goals (Pulse Redesign v5): Team goals — each person's monthly goals by
// content type against what they finished, for a review period or the month
// (anyone else sees only their own: My goals, read-only);
// Org goals — the admin-entered goals; Set goals — each person's job counts for
// the month, checked against their hours; and Discipline — the five ratings
// that make up 20% of each person's score.

type Tab = "team" | "org" | "brand" | "pod" | "lead" | "set" | "disc";
const sv = (d: ReactNode, size = 16) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);
const IC = {
  team: sv(<><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.6a6.5 6.5 0 0 1 3.5 5.4" /></>),
  flag: sv(<><path d="M5 21V4" /><path d="M5 4h11l-2 4 2 4H5" /></>),
  verified: sv(<><path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6z" /><path d="m9 12 2 2 4-4" /></>),
  tune: sv(<><path d="M4 7h10M18 7h2M4 17h4M12 17h8" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="17" r="2" /></>),
  brand: sv(<><path d="M3 9 5 4h14l2 5" /><path d="M4 9v11h16V9" /><path d="M3 9h18" /><path d="M9 20v-6h6v6" /></>),
  lead: sv(<><circle cx="12" cy="8" r="4" /><path d="M5 21a7 7 0 0 1 14 0" /><path d="m17 3 1.5 1.5L21 2" /></>),
  pod: sv(<><rect x="3.5" y="3.5" width="7" height="7" rx="2" /><rect x="13.5" y="3.5" width="7" height="7" rx="2" /><rect x="3.5" y="13.5" width="7" height="7" rx="2" /><circle cx="17" cy="17" r="3.5" /></>),
  download: sv(<><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></>, 15),
  group: sv(<><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /></>, 14),
  edit: sv(<><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></>, 14),
};
const STAR = (on: boolean) => (
  <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true" fill={on ? "currentColor" : "none"} stroke="currentColor" strokeWidth={on ? 0 : 1.6} strokeLinejoin="round">
    <path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z" />
  </svg>
);

const initials = (name: string) => name.split(/\s+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
function Face({ editor, size = "md" }: { editor: Pick<Editor, "name" | "image_url">; size?: "sm" | "md" | "lg" }) {
  return editor.image_url
    ? <img className={"gl-ava " + size} src={editor.image_url} alt="" />
    : <span className={"gl-ava " + size} style={{ background: gradFor(editor.name) }}>{initials(editor.name)}</span>;
}

export function GoalsPage() {
  const { isAdmin, hasPermission, pageRule } = useWorkspaces();
  const [params, setParams] = useSearchParams();
  // Pod goals: whoever sets the goals (every pod), and whoever sees Pods (their own pod)
  const seesPods = hasPermission("edit_goals") || pageRule("pods", "see", true);
  // Set goals is for whoever sets them; everyone else has My goals.
  const canSet = hasPermission("edit_goals");
  // Lead goals: whoever sets the goals, and the Team Leads themselves (their own)
  const { user } = useAuth();
  const { editors: roster } = useEditors();
  const isTeamLead = (roster ?? []).find((e) => e.id === user?.editorId)?.designation?.trim().toLowerCase() === "team lead";
  const seesLead = canSet || isTeamLead;
  // Discipline: whoever has its permission, and the Manager, Asst. Manager and Team Leads (each rates their part)
  const myPos = (roster ?? []).find((e) => e.id === user?.editorId)?.designation?.trim().toLowerCase() ?? "";
  const canDisc = isAdmin || hasPermission("discipline") || ["manager", "asst. manager", "assistant manager", "team lead"].includes(myPos);
  // Everyone but admins and the goal grants sees only their own goals.
  const selfOnly = !isAdmin && !hasPermission("edit_goals") && !hasPermission("discipline");
  const raw = params.get("tab");
  const tab: Tab = raw === "org" ? "org" : raw === "brand" && canSet ? "brand" : raw === "pod" && seesPods ? "pod" : raw === "lead" && seesLead ? "lead" : raw === "set" && canSet ? "set" : raw === "disc" && canDisc ? "disc" : "team";
  const setTab = (t: Tab) => setParams(t === "team" ? {} : { tab: t }, { replace: true });
  const thisMonth = ymd(new Date()).slice(0, 7);
  // opened on a review (?review=2026-11-h1, from the Task Board's tactical review card): that month and review, your own card
  const reviewParam = params.get("review");
  const askedReview = /^(\d{4}-\d{2})-(h1|h2)$/.exec(reviewParam ?? "");
  const [month, setMonth] = useState(askedReview?.[1] ?? thisMonth);
  // a new ?review= while the page is open (an admin's ask opens it): its month, straight away
  const [seenReview, setSeenReview] = useState(reviewParam);
  if (reviewParam !== seenReview) {
    setSeenReview(reviewParam);
    if (askedReview) setMonth(askedReview[1]);
  }
  const { data: monthsData } = useResource<{ months: string[] }>("/goals/months");
  const months = useMemo(() => [...new Set([thisMonth, ...(monthsData?.months ?? [])])].sort().reverse(), [monthsData, thisMonth]);

  const TABS: { k: Tab; l: string; icon: ReactNode; admin?: boolean; show: boolean }[] = [
    { k: "team", l: selfOnly ? "My goals" : "Team goals", icon: IC.team, show: true },
    { k: "org", l: "Org goals", icon: IC.flag, show: isAdmin },
    { k: "brand", l: "Brand goals", icon: IC.brand, admin: true, show: canSet },
    { k: "pod", l: "Pod goals", icon: IC.pod, show: seesPods },
    { k: "lead", l: "Lead goals", icon: IC.lead, admin: !isTeamLead, show: seesLead },
    { k: "set", l: "Set goals", icon: IC.tune, admin: true, show: canSet },
    { k: "disc", l: "Discipline", icon: IC.verified, admin: true, show: canDisc },
  ];
  return (
    <section className="screen gl">
      <div className="gl-tabs">
        {TABS.filter((t) => t.show).map((t) => (
          <button key={t.k} type="button" className={tab === t.k ? "on" : ""} onClick={() => setTab(t.k)} aria-pressed={tab === t.k}>
            {t.icon}{t.l}{t.admin && <span className="gl-admin">ADMIN</span>}
          </button>
        ))}
        <span className="gl-grow" />
        {tab !== "org" && tab !== "set" && tab !== "brand" && tab !== "lead" && (
          <select className="gl-select gl-month" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Month">
            {months.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
          </select>
        )}
      </div>
      {tab === "team" && <TeamGoals key={`${reviewParam ?? ""}|${params.get("ask") ?? ""}`} month={month} isCurrent={month === thisMonth} focusId={params.get("editor") ?? (askedReview ? user?.editorId ?? null : null)} selfOnly={selfOnly}
        startPer={askedReview?.[2] as Period | undefined} fillFirst={!!askedReview && params.get("fill") === "1"} />}
      {tab === "org" && <OrgGoals />}
      {tab === "brand" && <BrandGoals />}
      {tab === "pod" && <PodGoals />}
      {tab === "lead" && <LeadGoals />}
      {tab === "set" && <SetGoals />}
      {tab === "disc" && <Discipline month={month} />}
    </section>
  );
}

type Person = { editor: Editor; rows: PerfRow[]; lines: GoalLine[]; target: number; done: number; x: number; missed: number };
// A period's time away from the goal (server/src/goal-score.js): approved
// leave shrinks it; team goal credit (work beyond their goal that the team still
// needed) and Other work (tasks outside the team's goals, given to them or their
// own once approved, at the time they took) fill the goals they missed; work the
// team didn't need is carried to next month (in a review: not counted in it).
// The full month and each review are worked out on their own.
type OtherTask = { taskId: string | null; title: string | null; typeName: string | null; requestedBy: string | null; hours: number; completedAt: string | null; selfMade?: boolean };
type TypeJobs = { contentFormatId: string; name: string | null; jobs: number; hours?: number };
type TimeOff = {
  leaveDays?: number; otherHours?: number; otherWork?: OtherTask[]; monthHours?: number;
  creditHours?: number; credit?: TypeJobs[]; carried?: TypeJobs[];
  // each split or carried type: the team's goal for it, and what was done within everyone's own goals
  teamNeed?: Record<string, { target: number; own: number }>;
  shortHours?: number; filledHours?: number; stillShortHours?: number; scorePct?: number | null;
};

// Time away from the goal in the period: leave, then the hours check (how short
// the goals were, what team goal credit and company tasks — Other work —
// filled), the credited and carried jobs, and the company tasks themselves (who
// asked, how long each took). Colours as the tactical meeting's: own goal work
// green, team goal blue, company task purple.
function TimeAway({ off, rows, review }: { off?: TimeOff; rows: PerfRow[]; review: string | null }) {
  const other = off?.otherWork ?? [], credit = off?.credit ?? [], carried = off?.carried ?? [];
  // the team's need for each type split or carried (one line, so the split can be checked)
  const need = [...new Map([...credit, ...carried].map((c) => [c.contentFormatId, c.name ?? "A type"])).entries()]
    .filter(([cf]) => off?.teamNeed?.[cf]).map(([cf, name]) => ({ name, ...off!.teamNeed![cf] }));
  const team = off?.creditHours ?? 0, co = off?.otherHours ?? 0, fill = team + co;
  if (!off || (!fill && !(off.leaveDays ?? 0) && !carried.length)) return null;
  const set = rows.find((r) => r.goalJC > 0);
  const left = set && set.goalAdjusted != null ? set.goalAdjusted / set.goalJC : null;
  const hrs = (h: number) => `${Math.round(h * 10) / 10}h`;
  const Team = () => <span className="gl-c team"><i className="gl-dot team" />{hrs(team)} team goal</span>;
  const Co = () => <span className="gl-c co"><i className="gl-dot co" />{hrs(co)} company tasks</span>;
  const short = off.shortHours ?? 0, still = off.stillShortHours ?? 0;
  return (
    <div className="gl-away">
      {(off.leaveDays ?? 0) > 0 && (
        <span className="gl-awayline">
          <b>Approved leave: {off.leaveDays} day{off.leaveDays === 1 ? "" : "s"}</b>
          {left != null && <span>The goal counts {Math.round(left * 100)}% of what was set, so it's still fair.</span>}
        </span>
      )}
      {fill > 0 && (
        <span className="gl-awayline">
          <b>Time that fills the missed goals: {team > 0 && <Team />}{team > 0 && co > 0 && " and "}{co > 0 && <Co />}</b>
          <span>{short > 0
            ? <>Hours check: {hrs(short)} short{team > 0 && <> − <Team /></>}{co > 0 && <> − <Co /></>} = {hrs(still)} still short{still <= 0 ? " · all covered" : ""}.</>
            : "Every goal is met, so this time isn't needed."}</span>
        </span>
      )}
      {credit.length > 0 && (
        <span className="gl-awayline">
          <span><i className="gl-dot team" />Team goal, beyond their own goal while the team still needed it: {credit.map((c) => `${c.name ?? "A type"} +${c.jobs} (${hrs(c.hours ?? 0)})`).join(" · ")}</span>
        </span>
      )}
      {carried.length > 0 && (
        <span className="gl-awayline">
          <span>{review ? `Past what the team needed in ${review}, so not counted in this review` : "Carried to next month, as the team didn't need it"}: {carried.map((c) => `${c.name ?? "A type"} +${c.jobs}`).join(" · ")}</span>
        </span>
      )}
      {need.length > 0 && (
        <span className="gl-awayline">
          <span>The team's need {review ? `in ${review}` : "this month"}: {need.map((n) => `${n.name}: team goal ${n.target}, ${n.own} done within everyone's own goals, so ${Math.max(0, Math.round((n.target - n.own) * 10) / 10)} more needed`).join(" · ")}. {review ? "Jobs past that don't count in this review" : "Jobs past that are carried"}, first done first counted.</span>
        </span>
      )}
      {other.length > 0 && (
        <div className="gl-awaylist">
          {other.map((t, n) => (
            <span key={t.taskId ?? n} className="gl-awayrow">
              <b><i className="gl-dot co" />{t.title ?? "A task"}</b>
              <span>{[t.typeName, t.requestedBy ? `asked by ${t.requestedBy}` : null, t.selfMade ? "added by them, approved" : null, t.completedAt ? new Date(t.completedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" }) : null].filter(Boolean).join(" · ")}</span>
              <em>{hrs(t.hours)}</em>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function TeamGoals({ month, isCurrent, focusId, selfOnly, startPer, fillFirst = false }: { month: string; isCurrent: boolean; focusId: string | null; selfOnly: boolean; startPer?: Period; fillFirst?: boolean }) {
  const { isAdmin, hasPermission } = useWorkspaces();
  const { user } = useAuth();
  const { editors } = useEditors();
  const navigate = useNavigate();
  const [per, setPer] = useState<Period>(() => startPer ?? (isCurrent ? currentPeriod() : "m"));
  // back to the usual period only when the month really changes (not on the first load)
  const perFor = useRef(`${month}|${isCurrent}`);
  useEffect(() => {
    const k = `${month}|${isCurrent}`;
    if (perFor.current === k) return;
    perFor.current = k;
    setPer(isCurrent ? currentPeriod() : "m");
  }, [month, isCurrent]);
  const [view, setView] = useState<"people" | "types">("people");
  const [selId, setSelId] = useState<string | null>(focusId);
  // each period's rows and time away, by person: the full month and both reviews
  const [perfBy, setPerfBy] = useState<Record<Period, Record<string, PerfRow[]>> | null>(null);
  const [offBy, setOffBy] = useState<Record<Period, Record<string, TimeOff>>>({ m: {}, h1: {}, h2: {} });
  const perf = perfBy?.[per] ?? null, timeOff = offBy[per];
  // reload when a task changes (done, approved, deleted), without blanking the page
  const [changed, setChanged] = useState(0);
  useEffect(() => onTasksChanged(() => setChanged((n) => n + 1)), []);
  const shown = useRef<string | null>(null);
  const [exporting, setExporting] = useState(false);

  // Each person's goals and the month's done counts, in one request — only
  // your own unless you oversee the team.
  const active = useMemo(
    () => (editors ?? []).filter((e) => e.active && (!selfOnly || e.id === user?.editorId)),
    [editors, selfOnly, user?.editorId],
  );
  useEffect(() => {
    const blank = (): Record<Period, Record<string, PerfRow[]>> => {
      const none = Object.fromEntries(active.map((e) => [e.id, [] as PerfRow[]]));
      return { m: none, h1: none, h2: none };
    };
    if (!active.length) { if (editors) setPerfBy(blank()); return; }
    let live = true;
    if (shown.current !== month) { setPerfBy(null); shown.current = month; }
    type Card = Record<string, { rows: PerfRow[] } & TimeOff>;
    api<{ people: Card; periods?: { h1: Card; h2: Card } }>(`/goals/performance-all?month=${month}-01`)
      .then((d) => {
        if (!live) return;
        const all: Record<Period, Card> = { m: d.people, h1: d.periods?.h1 ?? {}, h2: d.periods?.h2 ?? {} };
        const rowsOf = (c: Card) => Object.fromEntries(active.map((e) => [e.id, c[e.id]?.rows ?? []]));
        const offOf = (c: Card) => Object.fromEntries(Object.entries(c).map(([id, p]) => [id, {
          leaveDays: p.leaveDays, otherHours: p.otherHours, otherWork: p.otherWork, monthHours: p.monthHours,
          creditHours: p.creditHours, credit: p.credit, carried: p.carried, teamNeed: p.teamNeed,
          shortHours: p.shortHours, filledHours: p.filledHours, stillShortHours: p.stillShortHours, scorePct: p.scorePct,
        }]));
        setPerfBy({ m: rowsOf(all.m), h1: rowsOf(all.h1), h2: rowsOf(all.h2) });
        setOffBy({ m: offOf(all.m), h1: offOf(all.h1), h2: offOf(all.h2) });
      })
      .catch(() => { if (live) setPerfBy(blank()); });
    return () => { live = false; };
  }, [active, month, editors, changed]);

  const people = useMemo((): Person[] => {
    if (!perf) return [];
    return active
      .filter((e) => (perf[e.id] ?? []).length > 0)
      .map((e) => {
        const rows = perf[e.id];
        const lines = goalLines(rows, per);
        const a = achievement(lines);
        return { editor: e, rows, lines, target: a.target, done: a.done, x: a.x, missed: a.missed };
      })
      .filter((p) => p.target > 0);
  }, [perf, active, per]);
  const noGoals = perf ? active.filter((e) => !(perf[e.id] ?? []).length) : [];

  const sorted = [...people].sort((a, b) => b.x - a.x || a.editor.name.localeCompare(b.editor.name));
  const sel = people.find((p) => p.editor.id === selId) ?? [...people].sort((a, b) => a.x - b.x)[0] ?? null;
  const TT = tenths(people.reduce((s, p) => s + p.target, 0)), TD = tenths(people.reduce((s, p) => s + p.done, 0));
  const allLines = people.reduce((s, p) => s + p.lines.length, 0), missed = people.reduce((s, p) => s + p.missed, 0);
  const label = periodLabel(month, per);
  // your own card, on a review that has ended: the tactical review beside each goal not achieved
  const mineSel = !!sel && !!user?.editorId && sel.editor.id === user.editorId;
  const tacKey = mineSel && per !== "m" ? `${month}-${per}` : null;
  const [tacV, setTacV] = useState(0);
  const { t: tac, saved: tacSaved } = useTactical(tacKey);
  const { t: tacDue } = useTactical(mineSel ? "" : null, tacV);
  const [tacOpen, setTacOpen] = useState<string | null>(null);
  useEffect(() => { setTacOpen(null); }, [tacKey]);
  // room for the buttons: while it's open, or afterwards to read what was written
  const tacOn = !!(tac && tac.missedCount && (tac.open || tac.rows.length));
  const onTacSaved = (mine: Tactical) => { tacSaved(mine); setTacV((v) => v + 1); };
  const tacToggle = (key: string) => setTacOpen((o) => (o === key ? null : key));
  // opened to fill it (&fill=1): the first goal not yet written opens, once
  const filledFirst = useRef(false);
  useEffect(() => {
    if (!fillFirst || filledFirst.current || !tac?.open) return;
    filledFirst.current = true;
    const owed = new Set(tac.missed.filter((m) => !tac.rows.some((r) => r.key === m.key)).map((m) => m.key));
    const first = [...(sel?.lines ?? [])].sort((a, z) => a.done / a.target - z.done / z.target).find((l) => owed.has(l.id))
      ?? tac.missed.find((m) => owed.has(m.key));
    if (!first) return;
    setTacOpen("id" in first ? first.id : first.key);
    window.setTimeout(() => document.querySelector(".gl-tac")?.scrollIntoView({ block: "center", behavior: "smooth" }), 250);
  }, [fillFirst, tac, sel]);
  const tacEditor = (key: string, name: string) => tac && tacOpen === key && (
    <TacEditor key={key} t={tac} goal={tac.missed.find((m) => m.key === key) ?? { key, name }} onSaved={onTacSaved} onClose={() => setTacOpen(null)} />
  );
  const kpis = [
    { l: selfOnly ? "Your achievement" : "Team achievement", v: TT ? pctText(TD / TT) : "–", s: label, tone: TT ? bandOf(TD / TT).tone : "" },
    { l: "Jobs done", v: String(TD), s: `of ${TT} targeted`, tone: "" },
    { l: "Goals not achieved", v: String(missed), s: `of ${allLines} goals`, tone: missed ? "bad" : "good" },
    ...(selfOnly ? [] : [{ l: "People at target", v: String(people.filter((p) => p.x >= 1).length), s: `of ${people.length} people`, tone: "" }]),
  ];

  // Where the gaps are: each goal type across everyone, weakest first.
  const types = useMemo(() => {
    const m = new Map<string, { name: string; t: number; d: number; short: Editor[] }>();
    for (const p of people) for (const l of p.lines) {
      const a = m.get(l.id) ?? { name: l.name, t: 0, d: 0, short: [] };
      a.t += l.target; a.d += Math.min(l.done, l.target);
      if (l.done < l.target) a.short.push(p.editor);
      m.set(l.id, a);
    }
    return [...m.values()].map((a) => ({ ...a, t: tenths(a.t), d: tenths(a.d), x: a.t ? a.d / a.t : 1 })).sort((a, b) => a.x - b.x);
  }, [people]);

  async function onExport() {
    setExporting(true);
    try {
      const ws = getActiveWorkspaceId();
      const res = await fetch(`${API_BASE}/goals/export?month=${month}`, { credentials: "include", headers: ws ? { "X-Workspace-Id": ws } : {} });
      if (!res.ok) throw new Error();
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url; a.download = `goal-setting-${month}.xlsx`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      toast.error("Couldn't create the report.");
    } finally {
      setExporting(false);
    }
  }

  const PERIODS: [Period, string][] = [["h1", `Review 1 · 1–15`], ["h2", `Review 2 · 16–${periodBounds(month, "h2")[1].slice(8)}`], ["m", "Full month"]];
  return (
    <div className="gl-stack">
      <div className="gl-bar">
        <div className="gl-seg" role="group" aria-label="Period">
          {PERIODS.map(([k, l]) => <button key={k} type="button" className={per === k ? "on" : ""} onClick={() => setPer(k)}>{l}</button>)}
        </div>
        {!selfOnly && (
          <div className="gl-seg" role="group" aria-label="View">
            <button type="button" className={view === "people" ? "on" : ""} onClick={() => setView("people")}>People</button>
            <button type="button" className={view === "types" ? "on" : ""} onClick={() => setView("types")}>Goal types</button>
          </div>
        )}
        <span className="gl-hint">{selfOnly ? "Set by your admin · counts come from your approved tasks" : "Counts come from approved tasks, by content type"}</span>
        <span className="gl-grow" />
        {hasPermission("edit_goals") && <Link to="/goals-board?tab=set" className="gl-btn">{IC.edit}Set goals</Link>}
        {isAdmin && (
          <button type="button" className="gl-btn pri" onClick={onExport} disabled={exporting} title={`Download ${monthName(month)}'s goals and performance as an Excel file`}>
            {IC.download}{exporting ? "Preparing…" : "Excel report"}
          </button>
        )}
      </div>

      {perf === null ? (
        <div className="gl-card gl-empty">Loading goals…</div>
      ) : selfOnly && !user?.editorId ? (
        <div className="gl-card gl-empty">Your login isn't linked to a team member yet, so there are no goals to show. Ask an admin to link you on Team · Roster.</div>
      ) : people.length === 0 ? (
        <div className="gl-card gl-empty">
          {selfOnly ? `No goals set for you for ${per === "m" ? monthName(month) : label} yet.` : <>No goals set for {per === "m" ? monthName(month) : label} yet. <Link to="/goals-board?tab=set">Set them in Set goals</Link>.</>}
        </div>
      ) : (
        <>
          <div className="gl-kpis">
            {kpis.map((k) => (
              <div key={k.l}><span>{k.l}</span><span><b className={k.tone}>{k.v}</b><em>{k.s}</em></span></div>
            ))}
          </div>

          {view === "people" ? (
            <div className={"gl-row" + (selfOnly ? " self" : "")}>
              {!selfOnly && (
              <section className="gl-card gl-people">
                <div className="gl-sechd">
                  <b>By person</b><span className="gl-grow" />
                  <span className="gl-key good"><i />80%+</span><span className="gl-key warn"><i />50–79%</span><span className="gl-key bad"><i />under 50%</span>
                </div>
                {sorted.map((p) => {
                  const b = bandOf(p.x), on = sel?.editor.id === p.editor.id;
                  return (
                    <button key={p.editor.id} type="button" className={"gl-person" + (on ? " on" : "")} onClick={() => setSelId(p.editor.id)} aria-pressed={on}>
                      <Face editor={p.editor} size="sm" />
                      <span className="gl-pmain">
                        <span><b>{p.editor.name}<PositionMark designation={p.editor.designation} /></b><em>{p.missed ? `${p.missed} to discuss` : "all met"}</em></span>
                        <span className="gl-track sm"><span className={"gl-fill " + b.tone} style={{ width: `${Math.min(100, p.x * 100)}%` }} /></span>
                      </span>
                      <span className="gl-ppct"><b className={b.tone}>{pctText(p.x)}</b><em>{p.done} / {p.target}</em></span>
                    </button>
                  );
                })}
                {noGoals.length > 0 && (
                  <p className="gl-nogoal">{noGoals.length === 1 ? `${noGoals[0].name} has` : `${noGoals.length} people have`} no goals for {monthName(month, "short")}. <Link to="/goals-board?tab=set">Set them</Link>.</p>
                )}
              </section>
              )}

              {sel && (() => {
                const b = bandOf(sel.x);
                const lines = [...sel.lines].sort((a, z) => a.done / a.target - z.done / z.target);
                // the period with time filling its goals (server/src/goal-score.js rule 6):
                // the tactical meeting's goal card → adjusted goal card, goal by goal —
                // the full month, or a review on its own
                const off = timeOff[sel.editor.id];
                const fillTime = (off?.creditHours ?? 0) + (off?.otherHours ?? 0);
                const adjusted = fillTime > 0;
                const adjPct = off?.scorePct ?? null;
                // the time fills every missed goal evenly, so each goal's credit splits the same way
                const teamShare = fillTime > 0 ? (off?.creditHours ?? 0) / fillTime : 0;
                return (
                  <section className="gl-card gl-detail">
                    <div className="gl-dhead">
                      <Face editor={sel.editor} size="lg" />
                      <span className="gl-dwho"><b>{sel.editor.name}<PositionMark designation={sel.editor.designation} size={15} /></b><span>{sel.editor.designation || "Team member"} · {label}</span></span>
                      <span className="gl-grow" />
                      {isAdmin && <button type="button" className="gl-btn sm" onClick={() => navigate(`/my-team?tab=tracker&p=${sel.editor.id}`)}>{IC.group}View in Team</button>}
                      <span className="gl-dpct"><b className={b.tone}>{pctText(sel.x)}</b><em>{adjusted ? "Goal card · " : ""}{sel.done} of {sel.target} jobs done</em></span>
                      {adjusted && adjPct != null && (
                        <>
                          <span className="gl-darrow" aria-hidden>→</span>
                          <span className="gl-dpct adj" title={per === "m" ? "With team goal credit and company tasks filling the missed goals, as the Leaderboard counts it" : `With team goal credit and company tasks done in ${label} filling this review's missed goals`}>
                            <b className={bandOf(adjPct / 100).tone}>{Math.round(adjPct)}%</b><em>Adjusted goal card</em>
                          </span>
                        </>
                      )}
                      <span className={"gl-tag " + (adjusted && adjPct != null ? bandOf(adjPct / 100) : b).tone}>{(adjusted && adjPct != null ? bandOf(adjPct / 100) : b).label}</span>
                    </div>
                    <div className="gl-monthgoal">
                      <span>{monthName(month, "short")} goal</span>
                      {sel.rows.map((r) => <span key={r.contentFormatId} className="gl-mchip">{r.name}<b>{r.goalJC}</b></span>)}
                    </div>
                    <TimeAway off={timeOff[sel.editor.id]} rows={sel.rows} review={per === "m" ? null : label} />
                    {tacDue && tacDue.review !== tac?.review && <TacNudge t={tacDue} month={month} onOpen={(h) => setPer(h)} />}
                    {tac && <TacStrip t={tac} label={label} allOpen={tacOpen === "all"} onAll={() => tacToggle("all")} />}
                    {tacEditor("all", "All goals")}
                    <div className="gl-tablewrap">
                      {adjusted ? (
                        <>
                        <div className="gl-legend" aria-label="Colours">
                          <span><i className="gl-dot own" />Own goal work</span>
                          <span><i className="gl-dot team" />Team goal</span>
                          <span><i className="gl-dot co" />Company task</span>
                        </div>
                        <div className={"gl-table adj" + (tacOn ? " tac" : "")}>
                          <div className="gl-th"><span>Goal</span><span className="num">Target</span><span className="num">Done</span><span className="num">Hours</span><span className="num">+ Credit</span><span className="num">Adj. count</span><span>Adjusted</span><span>Status</span></div>
                          {lines.map((l) => {
                            const a = l.adj ?? { counted: Math.min(l.done, l.target), creditHours: 0, ownHours: 0 };
                            const adj = Math.min(l.target, a.counted), own = Math.min(l.done, l.target, adj);
                            const x = l.target ? adj / l.target : 1, ok = l.done >= l.target;
                            const tone = x >= 1 - 1e-9 ? "good" : x >= 0.5 ? "warn" : "bad";
                            // the bar: own work, then the team goal's share of the credit, then the company tasks'
                            const teamJobs = (adj - own) * teamShare, coJobs = adj - own - teamJobs;
                            const w = (n: number) => (l.target ? Math.max(0, Math.min(100, (n / l.target) * 100)) : 0);
                            const teamH = tenths(a.creditHours * teamShare), coH = tenths(a.creditHours - teamH);
                            return (
                              <Fragment key={l.id}>
                              <div className="gl-tr">
                                <b><i className="gl-dot own" />{l.name}</b><span className="num">{l.target}</span><b className="num">{l.done}</b>
                                <span className="num gl-hrs">{a.ownHours > 0 ? `${a.ownHours} h` : "—"}</span>
                                <span className={"num " + (a.creditHours > 0 ? "gl-credit" : "gl-muted")} title={a.creditHours > 0 ? [teamH > 0 && `${teamH} h team goal`, coH > 0 && `${coH} h company tasks`].filter(Boolean).join(" + ") : undefined}>
                                  {a.creditHours > 0 ? <>{teamH > 0 && <i className="gl-dot team" />}{coH > 0 && <i className="gl-dot co" />}+{a.creditHours} h</> : "—"}
                                </span>
                                <b className="num">{tenths(adj)}</b>
                                <span className="gl-prog">
                                  <span className="gl-track sm stack" title={`${tenths(own)} own${teamJobs > 0.05 ? ` · ${tenths(teamJobs)} from the team goal` : ""}${coJobs > 0.05 ? ` · ${tenths(coJobs)} from company tasks` : ""}`}>
                                    <span className="gl-fill own" style={{ width: `${w(own)}%` }} />
                                    <span className="gl-fill team" style={{ left: `${w(own)}%`, width: `${w(teamJobs)}%` }} />
                                    <span className="gl-fill co" style={{ left: `${w(own + teamJobs)}%`, width: `${w(coJobs)}%` }} />
                                  </span>
                                  <b className={tone}>{pctText(x)}</b>
                                </span>
                                <span className="gl-stcell"><span className={"gl-tag " + (ok ? "good" : "bad")}>{ok ? "Achieved" : "Not achieved"}</span><TacButton t={tac} goalKey={l.id} open={tacOpen === l.id} onToggle={() => tacToggle(l.id)} /></span>
                              </div>
                              {tacEditor(l.id, l.name)}
                              </Fragment>
                            );
                          })}
                        </div>
                        </>
                      ) : (
                      <div className={"gl-table" + (tacOn ? " tac" : "")}>
                        <div className="gl-th"><span>Goal</span><span className="num">Month</span><span className="num">Target</span><span className="num">Done</span><span className="num">Pending</span><span>Progress</span><span>Status</span></div>
                        {lines.map((l) => {
                          const x = l.target ? l.done / l.target : 1, ok = l.done >= l.target;
                          const tone = ok ? "good" : x >= 0.5 ? "warn" : "bad";
                          return (
                            <Fragment key={l.id}>
                            <div className="gl-tr">
                              <b><i className="gl-dot own" />{l.name}</b><span className="num gl-muted">{l.month}</span><span className="num">{l.target}</span><b className="num">{l.done}</b>
                              <span className={"num " + (ok ? "gl-muted" : "bad")}>{tenths(Math.max(0, l.target - l.done))}</span>
                              <span className="gl-prog"><span className="gl-track sm"><span className={"gl-fill " + tone} style={{ width: `${Math.min(100, x * 100)}%` }} /></span><b className={tone}>{pctText(x)}</b></span>
                              <span className="gl-stcell"><span className={"gl-tag " + (ok ? "good" : "bad")}>{ok ? "Achieved" : "Not achieved"}</span><TacButton t={tac} goalKey={l.id} open={tacOpen === l.id} onToggle={() => tacToggle(l.id)} /></span>
                            </div>
                            {tacEditor(l.id, l.name)}
                            </Fragment>
                          );
                        })}
                      </div>
                      )}
                    </div>
                  </section>
                );
              })()}
            </div>
          ) : (
            <section className="gl-card gl-types">
              <div className="gl-sechd"><b>Where the gaps are</b><span className="gl-hint">By goal type, weakest first · each person counted only up to their own target</span></div>
              <div className="gl-tablewrap">
                <div className="gl-table types">
                  <div className="gl-th"><span>Goal type</span><span>Achieved</span><span className="num">Done</span><span className="num">Pending</span><span>People short</span></div>
                  {types.map((a) => {
                    const tone = a.x >= 1 ? "good" : a.x >= 0.5 ? "warn" : "bad";
                    return (
                      <div key={a.name} className="gl-tr">
                        <b>{a.name}</b>
                        <span className="gl-prog"><span className="gl-track"><span className={"gl-fill " + tone} style={{ width: `${Math.min(100, a.x * 100)}%` }} /></span><b className={tone}>{pctText(a.x)}</b></span>
                        <span className="num">{a.d} / {a.t}</span>
                        <span className={"num " + (a.t > a.d ? "bad" : "gl-muted")}>{tenths(a.t - a.d)}</span>
                        <span className="gl-short">
                          {a.short.slice(0, 5).map((e) => <span key={e.id} title={e.name}><Face editor={e} size="sm" /></span>)}
                          <em>{a.short.length ? `${a.short.length} short` : "All met"}</em>
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

type DiscEditor = {
  editorId: string; editorName: string;
  // per type: the goal after approved leave, jobs done, jobs that count (server/src/goal-score.js)
  rows: { goalJC: number; actualJC: number; countedJC?: number; points: number }[];
  coveredPoints?: number; leaveDays?: number;
  // everyone's stars by role (two Team Leads averaged); `ratings` is the caller's own
  byRole?: ByRole;
  ratings: Ratings; note: string | null; updatedAt: string | null;
  // leave points (off Disc.) and late points (off the Overall)
  leavePoints?: number; latePoints?: number;
};

function Discipline({ month }: { month: string }) {
  // the bands Management Performance labels people by (Settings › Performance bands)
  const { data: bands } = useResource<{ epiMinPct: number; mpiMinPct: number }>("/management-performance/thresholds");
  const epi = bands?.epiMinPct ?? 85, mpi = bands?.mpiMinPct ?? 75;
  const { editors } = useEditors();
  const [data, setData] = useState<DiscEditor[] | null>(null);
  const [shares, setShares] = useState<Shares>(DEFAULT_SHARES);
  const [myRole, setMyRole] = useState<RaterRole>("manager");
  // the roles whose stars you see: yours and those below it (server/src/discipline.js)
  const [sees, setSees] = useState<RaterRole[]>(RATER_ROLES);
  const [draft, setDraft] = useState<Record<string, Ratings>>({});
  const [saving, setSaving] = useState(false);
  const load = () => {
    setData(null);
    api<{ editors: DiscEditor[]; shares?: Shares; myRole?: RaterRole; sees?: RaterRole[] }>(`/goals/discipline?month=${month}-01`)
      .then((d) => { setData(d.editors); setShares(d.shares ?? DEFAULT_SHARES); setMyRole(d.myRole ?? "manager"); setSees(d.sees ?? RATER_ROLES); setDraft({}); })
      .catch(() => setData([]));
  };
  useEffect(load, [month]);

  const dirty = Object.keys(draft);
  const ratingsOf = (e: DiscEditor): Ratings => ({ ...e.ratings, ...(draft[e.editorId] ?? {}) });
  function rate(e: DiscEditor, key: (typeof DISCIPLINE_CRITERIA)[number]["key"], n: number) {
    const cur = ratingsOf(e)[key];
    setDraft((d) => ({ ...d, [e.editorId]: { ...ratingsOf(e), [key]: cur === n ? null : n } }));
  }
  async function save() {
    if (!data || !dirty.length) return;
    setSaving(true);
    try {
      // Each entry carries its note back: saving replaces the whole row.
      const entries = data.filter((e) => draft[e.editorId]).map((e) => ({ editorId: e.editorId, ratings: ratingsOf(e), note: e.note }));
      await api("/goals/discipline", { method: "PUT", body: JSON.stringify({ month: `${month}-01`, entries }) });
      toast.success(`Ratings saved for ${entries.length} ${entries.length === 1 ? "person" : "people"}.`);
      load();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Couldn't save the ratings.");
    } finally {
      setSaving(false);
    }
  }

  // The Manager sees every rater's stars, the total and the Overall. An Asst.
  // Manager or a Team Lead doesn't see a role above theirs: their column is
  // only their own part (and the roles below), with no total or Overall.
  const full = RATER_ROLES.every((k) => !(shares[k] > 0) || sees.includes(k));
  const shown: Shares = full ? shares : { ...shares, ...Object.fromEntries(RATER_ROLES.filter((k) => !sees.includes(k)).map((k) => [k, 0])) };
  const myShare = RATER_ROLES.reduce((s, k) => s + (shown[k] ?? 0), 0);
  const hidden = RATER_ROLES.filter((k) => shares[k] > 0 && !sees.includes(k)).map((k) => RATER_LABEL[k]);
  const desOf = (id: string) => editors?.find((x) => x.id === id)?.designation;
  // Senior before Junior
  const list = [...(data ?? [])].sort((a, b) => byPosition({ name: a.editorName, designation: desOf(a.editorId) }, { name: b.editorName, designation: desOf(b.editorId) }));

  return (
    <section className="gl-card gl-disc">
      <div className="gl-sechd">
        <b>Discipline · {monthName(month)}</b>
        <span className="gl-hint">
          20% of each person's score: {RATER_ROLES.filter((r) => shares[r] > 0).map((r) => `${RATER_LABEL[r]} ${shares[r]}%`).join(" · ")}.
          You're rating as <b>{RATER_LABEL[myRole]}</b>{full ? "" : ` — your part is ${myShare}%; the ${hidden.join(" and ")}'s ratings aren't shown to you`}. Unrated criteria count as full marks; tap a star again to clear it.
        </span>
        <span className="gl-grow" />
        <button type="button" className="gl-btn pri" onClick={save} disabled={saving || !dirty.length}>
          {saving ? "Saving…" : dirty.length ? `Save ratings (${dirty.length})` : "Save ratings"}
        </button>
      </div>
      {data === null ? <div className="gl-empty">Loading…</div> : data.length === 0 ? <div className="gl-empty">No team members to rate.</div> : (
        <div className="gl-tablewrap">
          <div className={"gl-table disc" + (full ? "" : " part")}>
            <div className="gl-th">
              <span>Person</span>{DISCIPLINE_CRITERIA.map((c) => <span key={c.key}>{c.label}</span>)}
              {full ? <><span className="num">Disc.</span><span className="num">Overall</span><span>Status</span></> : <span className="num">Your part</span>}
            </div>
            {list.map((e) => {
              const r = ratingsOf(e);
              const ed = editors?.find((x) => x.id === e.editorId);
              // everyone's stars, with yours as you set them
              const byRole: ByRole = { ...(e.byRole ?? {}), [myRole]: draft[e.editorId] ? r : e.byRole?.[myRole] ?? r };
              // leave points come off Disc. and late points off the Overall, so only with the total
              const bd = goalBreakdown(e.rows, byRole, shown, full ? e.leavePoints ?? 0 : 0, e.coveredPoints ?? 0, full ? e.latePoints ?? 0 : 0);
              const parts = bd?.parts ?? disciplineParts(100, byRole, shown).parts;
              const rated = Object.values(parts).some((p) => p?.any);
              const discX = bd ? (bd.discipline / bd.total) * 100 : disciplineParts(100, byRole, shown).points;
              const disc = full ? Math.round(discX) : Math.round(discX * 10) / 10;
              const overall = bd ? Math.round((bd.overall / bd.total) * 100) : null;
              const st = !rated ? { l: "Not rated yet", t: "" } : overall == null ? { l: "No goals", t: "" } : overall >= epi ? { l: "Excellent", t: "good" } : overall >= mpi ? { l: "On track", t: "ac" } : { l: "Needs support", t: "warn" };
              return (
                <div key={e.editorId} className={"gl-tr" + (draft[e.editorId] ? " dirty" : "")}>
                  <span className="gl-who"><Face editor={ed ?? { name: e.editorName, image_url: null }} size="sm" /><span><b>{e.editorName}<PositionMark designation={ed?.designation} /></b><em>{ed?.designation || ""}</em></span></span>
                  {DISCIPLINE_CRITERIA.map((c) => (
                    <span key={c.key} className="gl-stars" role="radiogroup" aria-label={`${c.label} for ${e.editorName}`}>
                      {[1, 2, 3, 4, 5].map((n) => (
                        <button key={n} type="button" role="radio" aria-checked={r[c.key] === n} aria-label={`${n} of 5`}
                          className={(r[c.key] ?? 0) >= n ? "on" : ""} onClick={() => rate(e, c.key, n)}>{STAR((r[c.key] ?? 0) >= n)}</button>
                      ))}
                    </span>
                  ))}
                  <span className="num gl-disc-n" title={full && e.leavePoints ? `Includes −${e.leavePoints} leave pt${e.leavePoints === 1 ? "" : "s"} (short notice, unpaid days)` : undefined}>
                    <b>{disc}/{full ? 20 : myShare}</b>
                    <small>{RATER_ROLES.filter((k) => parts[k]).map((k) => `${k === "manager" ? "M" : k === "lead" ? "TL" : "AM"} ${parts[k]!.any ? `${parts[k]!.stars}/25` : "—"}`).join(" · ")}</small>
                  </span>
                  {full && <b className="num lg" title={e.latePoints ? `Includes −${e.latePoints} late pt${e.latePoints === 1 ? "" : "s"} (late starts)` : undefined}>{overall ?? "–"}</b>}
                  {full && <span>{<span className={"gl-tag " + st.t}>{st.l}</span>}</span>}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
