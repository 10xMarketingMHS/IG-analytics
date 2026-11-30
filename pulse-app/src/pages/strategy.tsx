import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { useWorkspaces } from "@/lib/workspaces-context";
import { useEditors } from "@/lib/use-editors";
import { useChat } from "@/lib/chat";
import { whileVisible } from "@/lib/visible-poll";
import { TaskPanel } from "@/pages/tasks";
import "./pipeline.css";
import "./knowledge.css";
import "./strategy.css";

// Ideas & Strategy (server/src/routes/strategy.js), as the team's "Strategy
// meeting action plan tracker" sheet. A gap is a key metric short of its target
// (Department, Metric, Target/MPI, Actual; the gap is worked out); under it,
// numbered strategies — Problem statement, Category, Solution, Action plan
// (steps with who and by when; a step can become a task), Task owner, Start /
// End / Revised / Done dates, Status. Shown as cards or as a table like the sheet.
// Ideas: after each review whoever missed a goal writes, for each goal missed,
// the Problem, Solution and Action plan (the review deck's Deviation detail); a
// lead reads them and applies the good ones as strategies.
// ?tab=ideas; ?s=<id> opens a strategy; ?s=new writes one (&gap=, or
// &suggestion=&row=&review= to start it from an idea's row).

type Status = "open" | "ongoing" | "hold" | "closed";
type Category = "system" | "strategy";
type Gap = { id: string; department: string; metric: string; target: number | null; actual: number | null };
type Step = {
  id: string; text: string; editorId: string | null; editorName: string | null; editorImage: string | null;
  dueDate: string | null; doneAt: string | null; taskId: string | null; taskRef: string | null; taskStatus: string | null;
};
type Strategy = {
  id: string; number: number | null; title: string; gapId: string | null; category: Category | null;
  ownerId: string | null; ownerName: string | null; ownerImage: string | null;
  startDate: string | null; endDate: string | null; revisedDate: string | null; doneDate: string | null;
  problem: string; solution: string; status: Status; result: string | null;
  createdAt: string; updatedAt: string; createdByName: string | null; steps: Step[];
};
type Data = {
  gaps: Gap[]; strategies: Strategy[]; canEdit: boolean; me: string; myEditorId: string | null;
  statuses: Status[]; categories: Category[]; purposes: string[];
};
// one goal's row (or "all": every goal), with its done and target as they stood
type IdeaRow = {
  key: string; name: string; target: number | null; done: number | null; pending: number | null;
  problem: string; solution: string; actionPlan: string; due?: string | null; strategyId: string | null;
};
type GoalLine = { key: string; name: string; target: number; done: number; pending: number };
type Suggestion = {
  id: string; editorId: string; editorName: string; editorImage: string | null; designation: string | null; review: string; scorePct: number | null;
  rows: IdeaRow[]; status: "new" | "applied" | "not_now"; reply: string | null;
  strategyId: string | null; strategyNumber: number | null; createdAt: string; updatedAt: string;
  // how much is written: the goals not achieved that have their row (it can be saved a goal at a time)
  written?: number; missedCount?: number; complete?: boolean;
};
type Missing = {
  id: string; name: string; imageUrl: string | null; designation: string | null; scorePct: number | null; missedGoals: number; written?: number; pending: number;
  // a Team Lead with key results short of target: the reviews they owe — problem, solution, action plan (Goals › Lead goals)
  plans?: { needed: number; written: number; names: string[] };
  // the last time an admin asked them to fill it (active: their hour is still running)
  ask?: { askedAt: string; endsAt: string; active: boolean } | null;
};
type Suggestions = {
  review: string; reviews: string[]; canReview: boolean; myEditorId: string | null; myScore: number | null; myMissed: GoalLine[];
  mine: Suggestion | null; due: boolean; list: Suggestion[] | null; missing: Missing[] | null;
  // written only while open: from opens (2 days before the review's last day) to closes (that day);
  // myOpen: you can write now (those days, or for an hour after an admin asked you: myAsk)
  open: boolean; opens: string; closes: string; myOpen: boolean; myAsk: { endsAt: string; askedByName: string | null } | null;
  canAsk?: boolean;
};
type NewStep = { text: string; editorId: string | null; dueDate: string | null };
type Draft = {
  title: string; gapId: string | null; category: Category | null; ownerId: string | null; status: Status;
  startDate: string | null; endDate: string | null; revisedDate: string | null; doneDate: string | null;
  problem: string; solution: string; steps: NewStep[];
};

const STATUS_WORDS: Record<Status, string> = { open: "Open", ongoing: "Ongoing", hold: "Hold", closed: "Closed" };
const CATEGORY_WORDS: Record<Category, string> = { system: "System", strategy: "Strategy" };
const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const todayYmd = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const dayWords = (ymd: string | null, year = false) =>
  ymd ? new Date(`${ymd}T12:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}) }) : "—";
const numWords = (n: number | null) => (n == null ? "—" : n.toLocaleString("en-IN"));
const gapOf = (g: Gap) => (g.target != null && g.actual != null ? g.target - g.actual : null);
const stepDone = (s: Step) => !!s.doneAt || s.taskStatus === "done";
const progressOf = (st: Strategy) => ({ done: st.steps.filter(stepDone).length, total: st.steps.length });
const gapName = (g: Gap) => `${g.metric}${g.department ? ` · ${g.department}` : ""}`;
const reviewWords = (key: string) => {
  const m = /^(\d{4})-(\d{2})-(h1|h2)$/.exec(key);
  if (!m) return key;
  const month = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1)).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
  const last = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
  return m[3] === "h1" ? `Review 1 · ${month} (1st–15th)` : `Review 2 · ${month} (16th–${last}${last === 31 ? "st" : "th"})`;
};
const time12 = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });
// "2026-11-30" → "30 Nov"
const shortDay = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
// "1. Do this\n2. Then that" → the steps
const planSteps = (plan: string): NewStep[] => plan.split(/\n+/).map((l) => l.replace(/^\s*(\d+[.):-]|[-*•])\s*/, "").trim()).filter(Boolean)
  .slice(0, 50).map((text) => ({ text: text.slice(0, 500), editorId: null, dueDate: null }));

export function StrategyPage() {
  const [params, setParams] = useSearchParams();
  const open = params.get("s");
  const tab = params.get("tab") === "ideas" ? "ideas" : "strategies";
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [due, setDue] = useState<{ review: string; missed: number; pending: number; till: string } | null>(null);
  // the Admins' and the Super Admin's page alone
  const { isAdmin, loading } = useWorkspaces();

  const load = useCallback(async () => {
    if (!isAdmin) return;
    try {
      setData(await api<Data>("/strategies"));
      setError(null);
    } catch (e) {
      setError(errText(e, "Couldn't load Ideas & Strategy."));
    }
  }, [isAdmin]);
  useEffect(() => { load(); }, [load]);
  // whether you still owe your ideas for the latest review
  useEffect(() => {
    if (!isAdmin) return;
    api<Suggestions>("/strategy-suggestions")
      .then((s) => setDue(s.due ? { review: s.review, missed: s.myMissed.length, pending: Math.round(s.myMissed.reduce((n, l) => n + l.pending, 0) * 10) / 10, till: !s.open && s.myAsk ? time12(s.myAsk.endsAt) : shortDay(s.closes) } : null))
      .catch(() => setDue(null));
  }, [isAdmin]);

  const go = (next: Record<string, string>) => setParams(next, { replace: false });

  if (!isAdmin) {
    if (loading) return null;
    return (
      <section className="screen pp kh ist">
        <div className="pp-card kh-empty">Ideas &amp; Strategy is for the Admins and the Super Admin. Write your tactical review on the Goals page.</div>
      </section>
    );
  }

  if (open) {
    return (
      <section className="screen pp kh ist">
        {open === "new"
          ? <NewStrategy data={data} start={params} onBack={() => go({})} onMade={(id) => { load(); go({ s: id }); }} />
          : <StrategyView key={open} data={data} error={error} id={open} onBack={() => go({})} onChanged={load} onGone={() => { load(); go({}); }} />}
      </section>
    );
  }

  return (
    <section className="screen pp kh ist">
      <div className="pp-top">
        <div className="pp-title">
          <h1>Ideas &amp; Strategy</h1>
          <span>Each gap in a key metric and the strategies to close it, and the team's ideas after each review.</span>
        </div>
      </div>
      <div className="ist-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "strategies"} className={tab === "strategies" ? "on" : ""} onClick={() => go({})}>Strategies</button>
        <button type="button" role="tab" aria-selected={tab === "ideas"} className={tab === "ideas" ? "on" : ""} onClick={() => go({ tab: "ideas" })}>
          Review{due && <em className="ist-due">Yours are due</em>}
        </button>
      </div>
      {due && tab === "strategies" && (
        <div className="pp-card ist-banner">
          <span><b>{reviewWords(due.review)}: your tactical review is open till {due.till}.</b> {due.missed} of your goals aren't achieved yet ({due.pending} pending). Write your ideas for each: the problem, your solution and your action plan.</span>
          <button type="button" className="kh-btn pri" onClick={() => go({ tab: "ideas" })}>Write my ideas</button>
        </div>
      )}
      {tab === "ideas"
        ? <IdeasTab data={data} onSent={() => setDue(null)} onApply={(sid, review, row) => go({ s: "new", suggestion: sid, review, row })} />
        : <StrategiesTab data={data} error={error} onChanged={load} go={go} />}
    </section>
  );
}

function StatusPill({ status }: { status: Status }) {
  return <span className={`ist-status ${status}`}>{STATUS_WORDS[status]}</span>;
}
function Person({ name, image }: { name: string | null; image?: string | null }) {
  if (!name) return <span className="pp-faint">—</span>;
  return (
    <span className="ist-person">
      {image ? <img src={image} alt="" /> : <i>{name.slice(0, 1).toUpperCase()}</i>}
      {name}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Strategies: each gap with its strategies, as cards or as the sheet's table.

type View = "cards" | "compact" | "table";
function StrategiesTab({ data, error, onChanged, go }: { data: Data | null; error: string | null; onChanged: () => void; go: (p: Record<string, string>) => void }) {
  // all of them by default, like the sheet
  const [status, setStatus] = useState<"active" | Status | "all">("all");
  const [q, setQ] = useState("");
  const [view, setView] = useState<View>(() => {
    try { const v = localStorage.getItem("echo-strategy-view"); return v === "table" || v === "compact" ? v : "cards"; } catch { return "cards"; }
  });
  const [adding, setAdding] = useState(false);
  const pickView = (v: View) => { setView(v); try { localStorage.setItem("echo-strategy-view", v); } catch { /* fine */ } };
  const match = (s: Strategy) =>
    (status === "all" || (status === "active" ? s.status === "open" || s.status === "ongoing" || s.status === "hold" : s.status === status))
    && (!q.trim() || `${s.number ?? ""} ${s.title} ${s.problem} ${s.solution} ${s.ownerName ?? ""}`.toLowerCase().includes(q.trim().toLowerCase()));
  const count = (k: typeof status) => (data?.strategies ?? []).filter((s) => k === "all" || (k === "active" ? s.status !== "closed" : s.status === k)).length;
  const groups = useMemo(() => {
    if (!data) return [];
    const out: { gap: Gap | null; strategies: Strategy[] }[] = data.gaps.map((g) => ({ gap: g, strategies: data.strategies.filter((s) => s.gapId === g.id && match(s)) }));
    const loose = data.strategies.filter((s) => !s.gapId && match(s));
    if (loose.length) out.push({ gap: null, strategies: loose });
    // a gap shows with its matching strategies; a new gap with none yet shows too (unless searching)
    const total = (g: Gap | null) => (g ? data.strategies.filter((s) => s.gapId === g.id).length : 0);
    return out.filter((g) => g.strategies.length || (g.gap && total(g.gap) === 0 && !q.trim()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, status, q]);

  return (
    <div className="ist-cols wide">
      <div className="ist-main">
        <div className="kh-bar ist-bar1">
          <div className="kh-shelves" role="group" aria-label="Status">
            {(["active", "open", "ongoing", "hold", "closed", "all"] as const).map((k) => (
              <button key={k} type="button" className={status === k ? "on" : ""} aria-pressed={status === k} onClick={() => setStatus(k)}>
                {k === "active" ? "Not closed" : k === "all" ? "All" : STATUS_WORDS[k]}<span>{count(k)}</span>
              </button>
            ))}
          </div>
          <span className="pp-grow" />
          <div className="ist-seg" role="group" aria-label="View">
            <button type="button" className={view === "cards" ? "on" : ""} aria-pressed={view === "cards"} onClick={() => pickView("cards")}>Cards</button>
            <button type="button" className={view === "compact" ? "on" : ""} aria-pressed={view === "compact"} onClick={() => pickView("compact")} title="One short line per strategy">Compact</button>
            <button type="button" className={view === "table" ? "on" : ""} aria-pressed={view === "table"} onClick={() => pickView("table")}>Table</button>
          </div>
        </div>
        <div className="kh-bar">
          <input className="kh-in kh-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search strategies, owners, problems…" aria-label="Search" />
          {data?.canEdit && <button type="button" className="kh-btn" onClick={() => setAdding(true)}>New gap</button>}
          {data?.canEdit && <button type="button" className="kh-btn pri" onClick={() => go({ s: "new" })}>New strategy</button>}
        </div>
        {adding && <GapForm onCancel={() => setAdding(false)} onSaved={() => { setAdding(false); onChanged(); }} />}

        {error ? <div className="pp-card kh-empty">{error}</div>
          : !data ? <div className="pp-card kh-empty">Loading…</div>
          : groups.length === 0 ? (
            <div className="pp-card kh-empty">
              {data.strategies.length === 0 && data.gaps.length === 0
                ? (data.canEdit ? "Nothing here yet. Start with New gap: the metric that's short of its target, like Page Followers 41,367 of 50,000." : "No strategies yet.")
                : "Nothing here with these filters."}
            </div>
          ) : view === "table"
            ? <SheetTable groups={groups} onOpen={(id) => go({ s: id })} />
            : view === "compact" ? <CompactList groups={groups} onOpen={(id) => go({ s: id })} />
            : groups.map((g) => <GapCard key={g.gap?.id ?? "loose"} gap={g.gap} strategies={g.strategies} data={data} onChanged={onChanged} go={go} />)}
      </div>
    </div>
  );
}

function GapForm({ gap, onCancel, onSaved }: { gap?: Gap; onCancel: () => void; onSaved: () => void }) {
  const [department, setDepartment] = useState(gap?.department ?? "Media House");
  const [metric, setMetric] = useState(gap?.metric ?? "");
  const [target, setTarget] = useState(gap?.target != null ? String(gap.target) : "");
  const [actual, setActual] = useState(gap?.actual != null ? String(gap.actual) : "");
  const [busy, setBusy] = useState(false);
  const n = (s: string) => (s.trim() === "" ? null : Number(s.replace(/,/g, "")));
  const bad = (s: string) => s.trim() !== "" && !Number.isFinite(n(s));
  async function save() {
    if (!metric.trim() || bad(target) || bad(actual) || busy) return;
    setBusy(true);
    try {
      const body = JSON.stringify({ department: department.trim(), metric: metric.trim(), target: n(target), actual: n(actual) });
      if (gap) await api(`/strategy-gaps/${gap.id}`, { method: "PATCH", body });
      else await api("/strategy-gaps", { method: "POST", body });
      onSaved();
    } catch (e) {
      toast.error(errText(e, "Couldn't save the gap."));
      setBusy(false);
    }
  }
  const g = n(target) != null && n(actual) != null && !bad(target) && !bad(actual) ? (n(target) as number) - (n(actual) as number) : null;
  return (
    <div className="pp-card ist-gapform">
      <b>{gap ? "Change the gap" : "New gap"}</b>
      <div className="ist-gapfields">
        <label><span>Department</span><input className="kh-in" value={department} maxLength={120} onChange={(e) => setDepartment(e.target.value)} /></label>
        <label className="grow"><span>Key metric</span><input className="kh-in" value={metric} maxLength={200} onChange={(e) => setMetric(e.target.value)} placeholder="e.g. Page Followers, Organic Leads Generated" autoFocus /></label>
        <label><span>Target</span><input className={"kh-in" + (bad(target) ? " bad" : "")} inputMode="decimal" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="50,000" /></label>
        <label><span>Actual</span><input className={"kh-in" + (bad(actual) ? " bad" : "")} inputMode="decimal" value={actual} onChange={(e) => setActual(e.target.value)} placeholder="41,367" /></label>
        <span className="ist-gapcalc"><span>Gap</span><b className={g != null && g > 0 ? "short" : ""}>{g == null ? "—" : numWords(g)}</b></span>
      </div>
      <div className="ist-foot">
        <button type="button" className="kh-btn" onClick={onCancel}>Cancel</button>
        <button type="button" className="kh-btn pri" disabled={!metric.trim() || bad(target) || bad(actual) || busy} onClick={save}>{busy ? "Saving…" : "Save gap"}</button>
      </div>
    </div>
  );
}

function GapCard({ gap, strategies, data, onChanged, go }: { gap: Gap | null; strategies: Strategy[]; data: Data; onChanged: () => void; go: (p: Record<string, string>) => void }) {
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  if (gap && editing) return <GapForm gap={gap} onCancel={() => setEditing(false)} onSaved={() => { setEditing(false); onChanged(); }} />;
  const g = gap ? gapOf(gap) : null;
  async function remove() {
    if (!gap) return;
    try {
      await api(`/strategy-gaps/${gap.id}`, { method: "DELETE" });
      toast.success("Gap taken away.");
      onChanged();
    } catch (e) {
      toast.error(errText(e, "Couldn't take it away."));
    }
  }
  return (
    <section className="pp-card ist-gap">
      <header className="ist-gaphead">
        {gap ? (
          <>
            <div className="ist-gapname">
              {gap.department && <span className="ist-dept">{gap.department}</span>}
              <b>{gap.metric}</b>
            </div>
            <div className="ist-nums">
              <span><small>Target</small>{numWords(gap.target)}</span>
              <span><small>Actual</small>{numWords(gap.actual)}</span>
              <span className={g != null && g > 0 ? "short" : g != null ? "met" : ""}><small>Gap</small>{g == null ? "—" : g > 0 ? numWords(g) : "Met"}</span>
            </div>
            {data.canEdit && (
              <div className="ist-gapacts">
                <button type="button" className="kh-link" onClick={() => go({ s: "new", gap: gap.id })}>+ Strategy</button>
                <button type="button" className="kh-link" onClick={() => setEditing(true)}>Change</button>
                {asking ? (
                  <>
                    <span className="ist-ask">Take away the gap and its {strategies.length} strateg{strategies.length === 1 ? "y" : "ies"}?</span>
                    <button type="button" className="kh-link" onClick={() => setAsking(false)}>Keep</button>
                    <button type="button" className="kh-link ist-danger" onClick={remove}>Take away</button>
                  </>
                ) : <button type="button" className="kh-link ist-danger" onClick={() => setAsking(true)}>Take away…</button>}
              </div>
            )}
          </>
        ) : <div className="ist-gapname"><b>Not under a gap</b></div>}
      </header>
      {strategies.length === 0
        ? <p className="ist-none pp-faint">No strategies for this gap yet.{data.canEdit ? " Add one with + Strategy." : ""}</p>
        : (
          <div className="ist-rows">
            {strategies.map((s) => <StrategyRow key={s.id} s={s} onOpen={() => go({ s: s.id })} />)}
          </div>
        )}
    </section>
  );
}

function StrategyRow({ s, onOpen }: { s: Strategy; onOpen: () => void }) {
  const { done, total } = progressOf(s);
  const end = s.revisedDate ?? s.endDate;
  const late = s.status !== "closed" && end && end < todayYmd();
  return (
    <button type="button" className="ist-row" onClick={onOpen}>
      <span className="ist-no">#{s.number ?? "—"}</span>
      <span className="ist-rowmain">
        <b>{s.title}</b>
        {s.problem && <span className="ist-snip">{s.problem}</span>}
        {total > 0 && (
          <span className="ist-progress">
            <span className="ist-bar"><i style={{ width: `${(done / total) * 100}%` }} /></span>
            <small>{done} of {total} steps done</small>
          </span>
        )}
      </span>
      <span className="ist-rowside">
        <span className="ist-rowtop">{s.category && <span className="ist-cat">{CATEGORY_WORDS[s.category]}</span>}<StatusPill status={s.status} /></span>
        <Person name={s.ownerName} image={s.ownerImage} />
        <small className={"ist-dates" + (late ? " late" : "")}>
          {s.startDate ? dayWords(s.startDate) : "—"} → {dayWords(s.endDate)}
          {s.revisedDate && <> · revised {dayWords(s.revisedDate)}</>}
          {s.doneDate && <> · done {dayWords(s.doneDate)}</>}
        </small>
      </span>
    </button>
  );
}

// Compact: one short line per strategy under a slim line for its gap.
function CompactList({ groups, onOpen }: { groups: { gap: Gap | null; strategies: Strategy[] }[]; onOpen: (id: string) => void }) {
  return (
    <section className="pp-card ist-compact">
      {groups.map((g) => {
        const gap = g.gap ? gapOf(g.gap) : null;
        return (
          <div key={g.gap?.id ?? "loose"} className="ist-cgroup">
            <div className="ist-cgap">
              {g.gap ? (
                <>
                  {g.gap.department && <span className="ist-dept">{g.gap.department}</span>}
                  <b>{g.gap.metric}</b>
                  <span className="ist-cnums">
                    {numWords(g.gap.actual)} of {numWords(g.gap.target)}
                    {gap != null && <em className={gap > 0 ? "short" : "met"}>{gap > 0 ? `gap ${numWords(gap)}` : "met"}</em>}
                  </span>
                </>
              ) : <b>Not under a gap</b>}
              <span className="pp-grow" />
              <small className="pp-faint">{g.strategies.length} strateg{g.strategies.length === 1 ? "y" : "ies"}</small>
            </div>
            {g.strategies.length === 0
              ? <p className="ist-none pp-faint">No strategies for this gap yet.</p>
              : g.strategies.map((s) => {
                const { done, total } = progressOf(s);
                const end = s.revisedDate ?? s.endDate;
                const late = s.status !== "closed" && end && end < todayYmd();
                return (
                  <button key={s.id} type="button" className="ist-crow" onClick={() => onOpen(s.id)}>
                    <span className="ist-no">#{s.number ?? "—"}</span>
                    <b className="ist-ctitle" title={s.title}>{s.title}</b>
                    <span className="ist-cside">{s.category && <span className="ist-cat">{CATEGORY_WORDS[s.category]}</span>}<StatusPill status={s.status} /></span>
                    <span className="ist-cwho"><Person name={s.ownerName} image={s.ownerImage} /></span>
                    <small className={"ist-cdate" + (late ? " late" : "")} title={s.revisedDate ? `Revised from ${dayWords(s.endDate)}` : undefined}>
                      {end ? `${s.status === "closed" ? "Ended" : "Due"} ${dayWords(end)}` : "—"}
                    </small>
                    <small className="ist-csteps">{total ? `${done}/${total} steps` : ""}</small>
                  </button>
                );
              })}
          </div>
        );
      })}
    </section>
  );
}

// The sheet's own layout: one line per strategy, the gap's cells spanning its strategies.
function SheetTable({ groups, onOpen }: { groups: { gap: Gap | null; strategies: Strategy[] }[]; onOpen: (id: string) => void }) {
  let sno = 0;
  return (
    <div className="pp-card ist-tablewrap">
      <table className="ist-table">
        <thead>
          <tr>
            <th>S.No</th><th>Department</th><th>Key metric</th><th className="r">Target</th><th className="r">Actual</th><th className="r">Gap</th>
            <th>Problem statement</th><th>Category</th><th className="c">Strategy No.</th><th>Solution</th><th>Action plan</th>
            <th>Task owner</th><th>Start</th><th>End</th><th>Revised</th><th>Done</th><th>Status</th>
          </tr>
        </thead>
        <tbody>
          {groups.map(({ gap, strategies }) => {
            const rows = Math.max(1, strategies.length);
            const g = gap ? gapOf(gap) : null;
            sno += 1;
            const gapCells = (
              <>
                <td rowSpan={rows} className="c">{gap ? sno : "—"}</td>
                <td rowSpan={rows}>{gap?.department || "—"}</td>
                <td rowSpan={rows}><b>{gap?.metric ?? "Not under a gap"}</b></td>
                <td rowSpan={rows} className="r">{gap ? numWords(gap.target) : ""}</td>
                <td rowSpan={rows} className="r">{gap ? numWords(gap.actual) : ""}</td>
                <td rowSpan={rows} className={"r" + (g != null && g > 0 ? " short" : "")}>{g == null ? "" : g > 0 ? numWords(g) : "Met"}</td>
              </>
            );
            if (!strategies.length) return <tr key={gap?.id ?? "loose"}>{gapCells}<td colSpan={11} className="pp-faint">No strategies yet</td></tr>;
            return strategies.map((s, i) => (
              <tr key={s.id} className="ist-trow" onClick={() => onOpen(s.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") onOpen(s.id); }}>
                {i === 0 && gapCells}
                <td className="ist-tclip">{s.problem}</td>
                <td>{s.category ? CATEGORY_WORDS[s.category] : "—"}</td>
                <td className="c"><b>{s.number ?? "—"}</b></td>
                <td className="ist-tclip"><b>{s.title}</b>{s.solution ? <> {s.solution}</> : null}</td>
                <td className="ist-tclip">{s.steps.length ? s.steps.map((x, j) => <Fragment key={x.id}>{j + 1}. {x.text}{j < s.steps.length - 1 ? <br /> : null}</Fragment>) : "—"}</td>
                <td>{s.ownerName ?? "—"}</td>
                <td className="nw">{dayWords(s.startDate, true)}</td>
                <td className="nw">{dayWords(s.endDate, true)}</td>
                <td className="nw">{dayWords(s.revisedDate, true)}</td>
                <td className="nw">{dayWords(s.doneDate, true)}</td>
                <td><StatusPill status={s.status} /></td>
              </tr>
            ));
          })}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Ideas: after each review, whoever missed a goal writes, for each goal missed,
// the Problem, Solution and Action plan (plus one row for all their goals) — the
// review deck's "Deviation detail". A lead reads them all, applies any row as a
// strategy, or answers Not now.

const reviewShort = (key: string) => {
  const m = /^(\d{4})-(\d{2})-(h1|h2)$/.exec(key);
  if (!m) return key;
  const month = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1)).toLocaleDateString("en-IN", { month: "long", timeZone: "UTC" }).toUpperCase();
  const last = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
  return m[3] === "h1" ? `${month} 1–15` : `${month} 16–${last}`;
};
const pendingOf = (rows: { pending: number | null }[]) => Math.round(rows.reduce((n, r) => n + (r.pending ?? 0), 0) * 10) / 10;
const goalsWord = (n: number) => `${n} goal${n === 1 ? "" : "s"} not achieved`;

function IdeasTab({ data, onSent, onApply }: { data: Data | null; onSent: () => void; onApply: (suggestionId: string, review: string, row: string) => void }) {
  const [review, setReview] = useState<string | null>(null);
  const [s, setS] = useState<Suggestions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [show, setShow] = useState<"new" | "applied" | "not_now" | "all">("new");
  const load = useCallback(async () => {
    try {
      setS(await api<Suggestions>(`/strategy-suggestions${review ? `?review=${review}` : ""}`));
      setError(null);
    } catch (e) {
      setError(errText(e, "Couldn't load the ideas."));
    }
  }, [review]);
  useEffect(() => { load(); }, [load]);
  // stays current without a refresh: at once when someone saves theirs, is asked or
  // gets an answer (the chat stream), and every minute while the tab is in view
  const { subscribe } = useChat();
  useEffect(() => subscribe((e) => { if (e.type === "tactical-update" || e.type === "resync") load(); }), [subscribe, load]);
  useEffect(() => whileVisible(load, 60_000), [load]);
  if (error) return <div className="pp-card kh-empty">{error}</div>;
  if (!s) return <div className="pp-card kh-empty">Loading…</div>;
  const list = (s.list ?? []).filter((g) => show === "all" || g.status === show);
  const count = (k: typeof show) => (s.list ?? []).filter((g) => k === "all" || g.status === k).length;
  return (
    <div className="ist-sugs">
      <div className="kh-bar">
        <select className="kh-in" value={s.review} onChange={(e) => setReview(e.target.value)} aria-label="Review">
          {s.reviews.map((r) => <option key={r} value={r}>{reviewWords(r)}</option>)}
        </select>
        <span className="pp-faint ist-sugnote">After each review, everyone who missed a goal writes why, their solution and their action plan for it.{s.canReview ? " Read them, and apply the good ones as strategies." : ""}</span>
      </div>

      {s.myEditorId && <MyIdeas s={s} onSaved={() => { load(); onSent(); }} />}

      {s.canReview && (
        <>
          {s.missing && s.missing.length > 0 && <MissingCard s={s} onAsked={load} />}
          <div className="kh-shelves" role="group" aria-label="Which ideas">
            {(["new", "applied", "not_now", "all"] as const).map((k) => (
              <button key={k} type="button" className={show === k ? "on" : ""} aria-pressed={show === k} onClick={() => setShow(k)}>
                {k === "new" ? "To read" : k === "applied" ? "Applied" : k === "not_now" ? "Not now" : "All"}<span>{count(k)}</span>
              </button>
            ))}
          </div>
          {list.length === 0
            ? <div className="pp-card kh-empty">{(s.list ?? []).length === 0 ? "Nobody has written theirs for this review yet." : "Nothing here."}</div>
            : list.map((g) => <IdeaCard key={g.id} g={g} canEdit={!!data?.canEdit} onChanged={load} onApply={(row) => onApply(g.id, s.review, row)} />)}
        </>
      )}
    </div>
  );
}

// The deck's table: Goal | Problem | Solution | Action plan | By when.
function DeviationTable({ rows, onApply }: { rows: IdeaRow[]; onApply?: (row: IdeaRow) => void }) {
  return (
    <div className="ist-devwrap">
      <table className="ist-dev">
        <thead><tr><th>Goal</th><th>Problem</th><th>Solution</th><th>Action plan</th><th className="due">By when</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td className="ist-devgoal">
                <b>{r.name}</b>
                {r.key === "all" ? <small>applies to every goal above</small> : <small>{r.done} of {r.target} · <em>{r.pending} pending</em></small>}
                {r.strategyId
                  ? <span className="ist-devdone">Applied as a strategy</span>
                  : onApply && <button type="button" className="kh-link" onClick={() => onApply(r)}>Apply as strategy</button>}
              </td>
              <td>{r.problem}</td>
              <td>{r.solution}</td>
              <td>{r.actionPlan}</td>
              <td className="due">{r.due ? dayWords(r.due) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// total: the goals not achieved, when only some are written so far (then the pending isn't known in full)
function DevHead({ review, name, rows, total, children }: { review: string; name: string; rows: IdeaRow[]; total?: number; children?: ReactNode }) {
  const missed = rows.filter((r) => r.key !== "all");
  const part = total != null && total > missed.length;
  return (
    <div className="ist-devhead">
      <div>
        <small>Deviation detail · {reviewShort(review)}</small>
        <b>{name}</b>
      </div>
      <span className="pp-grow" />
      {children}
      {part ? <span className="ist-devbadge">{goalsWord(total)}</span>
        : missed.length > 0 && <span className="ist-devbadge">{goalsWord(missed.length)} · {pendingOf(missed)} pending</span>}
    </div>
  );
}

// Who still owes theirs (or, once closed, didn't write it). An Admin or Super Admin
// asks one person or everyone: their screen opens the Goals page on this review,
// and they have an hour to write it. After the hour, Ask again.
function MissingCard({ s, onAsked }: { s: Suggestions; onAsked: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(id); }, []);
  const missing = s.missing ?? [];
  const minsLeft = (iso: string) => Math.min(60, Math.ceil((Date.parse(iso) - now) / 60_000));
  const running = (p: Missing) => !!p.ask?.active && minsLeft(p.ask.endsAt) > 0;
  const askable = missing.filter((p) => !running(p));
  const when = (iso: string) => {
    const d = new Date(iso), t = new Date(now);
    return d.toDateString() === t.toDateString() ? time12(iso) : `${d.toLocaleDateString("en-IN", { day: "numeric", month: "short" })}, ${time12(iso)}`;
  };
  async function ask(ids: string[] | null, key: string) {
    setBusy(key);
    try {
      const r = await api<{ asked: string[]; alreadyAsked: number }>("/strategy-review-asks", {
        method: "POST", body: JSON.stringify({ review: s.review, ...(ids ? { editorIds: ids } : {}) }),
      });
      toast.success(r.asked.length
        ? `Asked ${r.asked.length === 1 ? r.asked[0] : `${r.asked.length} people`}. Their screen opens the Goals page now (Lead goals for a Team Lead), with 1 hour to fill it.`
        : "Already asked. Their hour is still running.");
      setSure(false);
      onAsked();
    } catch (e) {
      toast.error(errText(e, "Couldn't ask them."));
    } finally {
      setBusy(null);
    }
  }
  return (
    <div className="pp-card ist-missing">
      <div className="ist-missinghd">
        <b>{s.open ? `Still to write (${missing.length}) · open till ${shortDay(s.closes)}` : `Didn't write (${missing.length})`}</b>
        <span className="pp-grow" />
        {s.canAsk && askable.length > 0 && (sure ? (
          <span className="ist-asksure">
            <span>Ask {askable.length === 1 ? askable[0].name : `all ${askable.length}`} to fill it within 1 hour? Their screens open the Goals page.</span>
            <button type="button" className="kh-btn" onClick={() => setSure(false)}>Cancel</button>
            <button type="button" className="kh-btn pri" disabled={!!busy} onClick={() => ask(null, "all")}>{busy === "all" ? "Asking…" : "Ask now"}</button>
          </span>
        ) : (
          <button type="button" className="kh-btn" onClick={() => setSure(true)}>Ask all to fill ({askable.length})</button>
        ))}
      </div>
      <div className="ist-missinglist">
        {missing.map((p) => (
          <span key={p.id} className="ist-missingp">
            <Person name={p.name} image={p.imageUrl} />
            {p.missedGoals > 0 && <small>{p.written ? `${p.written} of ${p.missedGoals} written` : goalsWord(p.missedGoals).replace(" not achieved", "")} · {p.pending} pending</small>}
            {p.plans && (
              <small className="ist-leadowe" title={`Key results short of target: ${p.plans.names.join(", ")} — a problem, solution and action plan for each, on Goals › Lead goals`}>
                Team Lead · {p.plans.written} of {p.plans.needed} key results reviewed
              </small>
            )}
            {p.ask && (running(p)
              ? <em className="ist-asked on" title={`Asked at ${time12(p.ask.askedAt)}`}>Asked · {minsLeft(p.ask.endsAt)} min left</em>
              : <em className="ist-asked">Asked {when(p.ask.askedAt)} · not filled</em>)}
            {s.canAsk && !running(p) && (
              <button type="button" className="ist-askbtn" disabled={!!busy} onClick={() => ask([p.id], p.id)}>
                {busy === p.id ? "Asking…" : p.ask ? "Ask again" : "Ask"}
              </button>
            )}
          </span>
        ))}
      </div>
    </div>
  );
}

function MyIdeas({ s, onSaved }: { s: Suggestions; onSaved: () => void }) {
  const mine = s.mine;
  const blank = () => Object.fromEntries([...s.myMissed.map((l) => l.key), "all"].map((k) => {
    const r = mine?.rows.find((x) => x.key === k);
    return [k, { problem: r?.problem ?? "", solution: r?.solution ?? "", actionPlan: r?.actionPlan ?? "", due: r?.due ?? "" }];
  })) as Record<string, { problem: string; solution: string; actionPlan: string; due: string }>;
  const [text, setText] = useState(blank);
  const [editing, setEditing] = useState(s.myOpen && s.myMissed.length > 0 && !mine?.complete);
  const [busy, setBusy] = useState(false);
  // starts again only when what's saved changes (not on every re-read, so typing isn't lost)
  useEffect(() => { setText(blank()); setEditing(s.myOpen && s.myMissed.length > 0 && !mine?.complete); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [mine?.updatedAt, mine?.id, s.review, s.myMissed.length, s.myOpen]);
  if (!mine && s.myMissed.length === 0) {
    return (
      <div className="pp-card ist-mine ist-mineok">
        <b>Your ideas</b>
        <span className="pp-faint">{s.myScore == null ? "You had no goals in this review." : "You met every goal in this review. Nothing to write."}</span>
      </div>
    );
  }
  // each goal saves on its own: a row is either fully written or left empty (for later)
  const filled = (k: string) => { const t = text[k]; return !!(t?.problem.trim() && t.solution.trim() && t.actionPlan.trim()); };
  const empty = (k: string) => { const t = text[k]; return !(t?.problem.trim() || t?.solution.trim() || t?.actionPlan.trim()); };
  const keys = [...s.myMissed.map((l) => l.key), "all"];
  const half = keys.some((k) => !empty(k) && !filled(k));
  const hadAll = !!mine?.rows.some((r) => r.key === "all");
  const dropAll = hadAll && empty("all");
  const ready = !half && (keys.some(filled) || dropAll);
  const set = (k: string, f: "problem" | "solution" | "actionPlan" | "due", v: string) => setText((t) => ({ ...t, [k]: { ...t[k], [f]: v } }));
  async function send() {
    if (!ready || busy) return;
    setBusy(true);
    try {
      const rows = [...s.myMissed.map((l) => l.key).filter(filled), ...(filled("all") || dropAll ? ["all"] : [])].map((k) => ({ key: k, ...text[k], due: text[k].due || null }));
      const { mine: m } = await api<{ mine: Suggestion }>("/strategy-suggestions", { method: "POST", body: JSON.stringify({ review: s.review, rows }) });
      const left = (m.missedCount ?? 0) - (m.written ?? 0);
      toast.success(m.complete ? "Saved. Your tactical review is complete and sent to the admins." : `Saved. ${left} more goal${left === 1 ? "" : "s"} to write.`);
      setEditing(false);
      onSaved();
    } catch (e) {
      toast.error(errText(e, "Couldn't send them."));
    } finally {
      setBusy(false);
    }
  }
  const rowsNow: { key: string; name: string; target: number | null; done: number | null; pending: number | null }[] = [
    ...s.myMissed.map((l) => ({ key: l.key, name: l.name, target: l.target, done: l.done, pending: l.pending })),
    { key: "all", name: "All goals", target: null, done: null, pending: null },
  ];
  return (
    <div className="pp-card ist-mine">
      <DevHead review={s.review} name="Your ideas" rows={(mine?.complete !== false && mine ? mine.rows : s.myMissed.map((l) => ({ ...l, problem: "", solution: "", actionPlan: "", strategyId: null }))) as IdeaRow[]}>
        {mine && (mine.complete === false && mine.status === "new"
          ? <span className="ist-sugstatus part">{mine.written} of {mine.missedCount} written</span>
          : <span className={`ist-sugstatus ${mine.status}`}>{mine.status === "new" ? "Sent, waiting to be read" : mine.status === "applied" ? "Applied as a strategy" : "Not now"}</span>)}
      </DevHead>
      {mine?.reply && <p className="ist-reply"><b>Reply:</b> {mine.reply}</p>}
      {editing ? (
        <>
          <p className="pp-faint ist-minehint">For each goal you missed, write why, your solution and your action plan. You can save some now and the rest later. The last row is for something that affects all your goals (you can leave it empty).</p>
          <div className="ist-devwrap">
            <table className="ist-dev ist-devin">
              <thead><tr><th>Goal</th><th>Problem</th><th>Solution</th><th>Action plan</th><th className="due">By when</th></tr></thead>
              <tbody>
                {rowsNow.map((r) => (
                  <tr key={r.key}>
                    <td className="ist-devgoal">
                      <b>{r.name}</b>
                      {r.key === "all" ? <small>applies to every goal above (optional)</small> : <small>{r.done} of {r.target} · <em>{r.pending} pending</em></small>}
                    </td>
                    {(["problem", "solution", "actionPlan"] as const).map((f) => (
                      <td key={f}>
                        <textarea className="kh-in" rows={4} maxLength={5000} value={text[r.key]?.[f] ?? ""} aria-label={`${r.name}: ${f === "actionPlan" ? "action plan" : f}`}
                          placeholder={f === "problem" ? "Why was it missed?" : f === "solution" ? "What will fix it?" : "What will you do, step by step?"}
                          onChange={(e) => set(r.key, f, e.target.value)} />
                      </td>
                    ))}
                    <td className="due">
                      <input className="kh-in" type="date" value={text[r.key]?.due ?? ""} aria-label={`${r.name}: by when`} onChange={(e) => set(r.key, "due", e.target.value)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="ist-foot">
            {mine && <button type="button" className="kh-btn" onClick={() => { setText(blank()); setEditing(false); }}>Cancel</button>}
            <button type="button" className="kh-btn pri" disabled={!ready || busy} onClick={send}>{busy ? "Saving…" : "Save"}</button>
          </div>
        </>
      ) : mine ? (
        <>
          <DeviationTable rows={mine.rows} />
          {s.myOpen && mine.status !== "applied" && s.myMissed.length > 0 && <div className="ist-foot"><button type="button" className="kh-btn" onClick={() => setEditing(true)}>Change them</button></div>}
          {!s.myOpen && mine.complete === false && <p className="pp-faint ist-minehint">Closed with {mine.written} of {mine.missedCount} written.</p>}
        </>
      ) : (
        <p className="pp-faint ist-minehint">
          {todayYmd() < s.opens
            ? `It opens on ${shortDay(s.opens)}, 2 days before the review ends, and stays open till ${shortDay(s.closes)}.`
            : `Closed. Nothing was written for this review.`}
        </p>
      )}
    </div>
  );
}

function IdeaCard({ g, canEdit, onChanged, onApply }: { g: Suggestion; canEdit: boolean; onChanged: () => void; onApply: (row: string) => void }) {
  const [replying, setReplying] = useState(false);
  const [reply, setReply] = useState(g.reply ?? "");
  const [busy, setBusy] = useState(false);
  async function answer(status: "new" | "not_now") {
    setBusy(true);
    try {
      await api(`/strategy-suggestions/${g.id}`, { method: "PATCH", body: JSON.stringify({ status, reply: status === "not_now" ? reply.trim() || null : null }) });
      setReplying(false);
      onChanged();
    } catch (e) {
      toast.error(errText(e, "Couldn't save that."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={"pp-card ist-sug " + g.status}>
      <DevHead review={g.review} name={g.editorName} rows={g.rows} total={g.missedCount}>
        <small className="pp-faint">Sent {dayWords(g.createdAt.slice(0, 10))}{g.updatedAt.slice(0, 16) !== g.createdAt.slice(0, 16) ? ", changed since" : ""}</small>
        {g.complete === false && <span className="ist-sugstatus part">{g.written} of {g.missedCount} written</span>}
        <span className={`ist-sugstatus ${g.status}`}>{g.status === "new" ? "To read" : g.status === "applied" ? "Applied" : "Not now"}</span>
      </DevHead>
      <DeviationTable rows={g.rows} onApply={canEdit ? (r) => onApply(r.key) : undefined} />
      {g.reply && g.status === "not_now" && <p className="ist-reply"><b>Your reply:</b> {g.reply}</p>}
      {canEdit && g.status !== "applied" && (
        replying ? (
          <div className="ist-replybox">
            <input className="kh-in" value={reply} maxLength={2000} onChange={(e) => setReply(e.target.value)} placeholder="A short reply for them (optional)" autoFocus />
            <button type="button" className="kh-btn" onClick={() => setReplying(false)}>Cancel</button>
            <button type="button" className="kh-btn" disabled={busy} onClick={() => answer("not_now")}>Not now</button>
          </div>
        ) : (
          <div className="ist-foot">
            {g.status === "not_now" && <button type="button" className="kh-btn" disabled={busy} onClick={() => answer("new")}>Back to To read</button>}
            {g.status === "new" && <button type="button" className="kh-btn" onClick={() => setReplying(true)}>Not now…</button>}
          </div>
        )
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// A strategy's fields, written once (new) or saved as you go (open one).

function Part({ n, title, hint, children }: { n: number; title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="ist-part">
      <h3><span>{n}</span>{title}</h3>
      {hint && <p className="pp-faint">{hint}</p>}
      {children}
    </section>
  );
}

function MetaFields({ data, v, set, disabled }: { data: Data | null; v: Draft; set: (patch: Partial<Draft>) => void; disabled?: boolean }) {
  const { editors } = useEditors();
  const people = (editors ?? []).filter((e) => e.active);
  const owner = v.ownerId && !people.some((p) => p.id === v.ownerId) ? [{ id: v.ownerId, name: "Someone" }] : [];
  return (
    <div className="ist-metagrid">
      <label><span>Gap</span>
        <select className="kh-in" value={v.gapId ?? ""} disabled={disabled} onChange={(e) => set({ gapId: e.target.value || null })}>
          <option value="">Not under a gap</option>
          {(data?.gaps ?? []).map((g) => <option key={g.id} value={g.id}>{gapName(g)}</option>)}
        </select>
      </label>
      <label><span>Category</span>
        <select className="kh-in" value={v.category ?? ""} disabled={disabled} onChange={(e) => set({ category: (e.target.value || null) as Category | null })}>
          <option value="">Pick one</option>
          <option value="system">System</option>
          <option value="strategy">Strategy</option>
        </select>
      </label>
      <label><span>Task owner</span>
        <select className="kh-in" value={v.ownerId ?? ""} disabled={disabled} onChange={(e) => set({ ownerId: e.target.value || null })}>
          <option value="">Pick someone</option>
          {[...people, ...owner].map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <label><span>Status</span>
        <select className="kh-in" value={v.status} disabled={disabled} onChange={(e) => set({ status: e.target.value as Status })}>
          {(["open", "ongoing", "hold", "closed"] as Status[]).map((x) => <option key={x} value={x}>{STATUS_WORDS[x]}</option>)}
        </select>
      </label>
      <label><span>Start date</span><input className="kh-in" type="date" value={v.startDate ?? ""} disabled={disabled} onChange={(e) => set({ startDate: e.target.value || null })} /></label>
      <label><span>End date</span><input className="kh-in" type="date" value={v.endDate ?? ""} disabled={disabled} onChange={(e) => set({ endDate: e.target.value || null })} /></label>
      <label><span>Revised date</span><input className="kh-in" type="date" value={v.revisedDate ?? ""} disabled={disabled} onChange={(e) => set({ revisedDate: e.target.value || null })} /></label>
      <label><span>Actual done date</span><input className="kh-in" type="date" value={v.doneDate ?? ""} disabled={disabled} onChange={(e) => set({ doneDate: e.target.value || null })} /></label>
    </div>
  );
}

function NewStrategy({ data, start, onBack, onMade }: { data: Data | null; start: URLSearchParams; onBack: () => void; onMade: (id: string) => void }) {
  const { editors } = useEditors();
  const suggestionId = start.get("suggestion");
  const rowKey = start.get("row");
  const [d, setD] = useState<Draft>({
    title: "", gapId: start.get("gap"), category: null, ownerId: null, status: "open",
    startDate: todayYmd(), endDate: null, revisedDate: null, doneDate: null,
    problem: "", solution: "", steps: [{ text: "", editorId: null, dueDate: null }],
  });
  const [from, setFrom] = useState<{ g: Suggestion; row: IdeaRow } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));
  // started from a row of someone's ideas: its words, and its person as the owner
  useEffect(() => {
    if (!suggestionId) return;
    api<Suggestions>(`/strategy-suggestions?review=${start.get("review") ?? ""}`).then((s) => {
      const g = (s.list ?? []).find((x) => x.id === suggestionId);
      const row = g?.rows.find((r) => r.key === rowKey) ?? g?.rows[0];
      if (!g || !row) return;
      setFrom({ g, row });
      // its steps by the date they wrote, and the strategy ends then
      const steps = planSteps(row.actionPlan).map((x) => ({ ...x, editorId: g.editorId, dueDate: row.due ?? null }));
      const context = row.key === "all" ? "" : `${row.name}: ${row.done} of ${row.target} done in ${reviewWords(g.review)} (${row.pending} pending).\n`;
      setD((x) => ({
        ...x, title: `${row.key === "all" ? "" : `${row.name}: `}${row.solution.split(/\n/)[0]}`.slice(0, 120),
        problem: `${context}${row.problem}`, solution: row.solution, ownerId: g.editorId, steps: steps.length ? steps : x.steps, endDate: row.due ?? x.endDate,
      }));
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suggestionId]);
  if (data && !data.canEdit) return <><button type="button" className="kh-link kh-back" onClick={onBack}>← Ideas &amp; Strategy</button><div className="pp-card kh-empty">Writing strategies is for the Managers, Team Leads and admins.</div></>;
  async function save() {
    if (!d.title.trim() || busy) return;
    setBusy(true);
    try {
      const { steps, ...rest } = d;
      const r = await api<{ strategy: Strategy }>("/strategies", { method: "POST", body: JSON.stringify({
        ...rest, title: d.title.trim(),
        steps: steps.filter((s) => s.text.trim()).map((s) => ({ ...s, text: s.text.trim() })),
        ...(from ? { fromSuggestion: from.g.id, fromRow: from.row.key } : {}),
      }) });
      toast.success(`Saved as Strategy ${r.strategy.number ?? ""}.`);
      onMade(r.strategy.id);
    } catch (e) {
      toast.error(errText(e, "Couldn't save the strategy."));
      setBusy(false);
    }
  }
  const people = (editors ?? []).filter((e) => e.active);
  return (
    <>
      <button type="button" className="kh-link kh-back" onClick={onBack}>← Ideas &amp; Strategy</button>
      <article className="pp-card ist-doc">
        <input className="ist-titlein" value={d.title} maxLength={200} onChange={(e) => set({ title: e.target.value })} placeholder="Strategy name, e.g. Content Quality & Trend Strategy" autoFocus aria-label="Strategy name" />
        {from && <p className="ist-from">From {from.g.editorName}'s ideas for {from.row.name} ({reviewWords(from.g.review)}).</p>}
        <MetaFields data={data} v={d} set={set} />
        <Part n={1} title="Problem statement" hint="What's short, by how much, and why? e.g. 17,236 followers against a target of 25,000.">
          <textarea className="kh-in ist-area" rows={4} value={d.problem} onChange={(e) => set({ problem: e.target.value })} />
        </Part>
        <Part n={2} title="Solution" hint="What will we do about it, and why should it work?">
          <textarea className="kh-in ist-area" rows={4} value={d.solution} onChange={(e) => set({ solution: e.target.value })} />
        </Part>
        <Part n={3} title="Action plan" hint="The steps, who does each, and by when.">
          <div className="ist-steps">
            {d.steps.map((s, i) => (
              <div key={i} className="ist-newstep">
                <span className="ist-stepno">{i + 1}</span>
                <input className="kh-in" value={s.text} maxLength={500} placeholder="A step, e.g. Publish 10 posts during the evaluation" aria-label={`Step ${i + 1}`}
                  onChange={(e) => set({ steps: d.steps.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) })} />
                <select className="kh-in" value={s.editorId ?? ""} aria-label={`Who does step ${i + 1}`}
                  onChange={(e) => set({ steps: d.steps.map((x, j) => (j === i ? { ...x, editorId: e.target.value || null } : x)) })}>
                  <option value="">Who?</option>
                  {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                <input className="kh-in" type="date" value={s.dueDate ?? ""} aria-label={`By when, step ${i + 1}`}
                  onChange={(e) => set({ steps: d.steps.map((x, j) => (j === i ? { ...x, dueDate: e.target.value || null } : x)) })} />
                <button type="button" className="ist-x" aria-label={`Remove step ${i + 1}`} title="Remove this step" onClick={() => set({ steps: d.steps.filter((_, j) => j !== i) })}>×</button>
              </div>
            ))}
            <button type="button" className="kh-link" onClick={() => set({ steps: [...d.steps, { text: "", editorId: null, dueDate: null }] })}>+ Add a step</button>
          </div>
        </Part>
        <div className="ist-foot">
          <button type="button" className="kh-btn" onClick={onBack}>Cancel</button>
          <button type="button" className="kh-btn pri" disabled={!d.title.trim() || busy} onClick={save}>{busy ? "Saving…" : "Save strategy"}</button>
        </div>
      </article>
    </>
  );
}

function StrategyView({ data, error, id, onBack, onChanged, onGone }: {
  data: Data | null; error: string | null; id: string; onBack: () => void; onChanged: () => void; onGone: () => void;
}) {
  const navigate = useNavigate();
  const { workspaces, active } = useWorkspaces();
  const { editors } = useEditors();
  const found = data?.strategies.find((s) => s.id === id) ?? null;
  const [s, setS] = useState<Strategy | null>(found);
  useEffect(() => { if (found) setS(found); }, [found]);
  const [title, setTitle] = useState(found?.title ?? "");
  const [problem, setProblem] = useState(found?.problem ?? "");
  const [solution, setSolution] = useState(found?.solution ?? "");
  const [result, setResult] = useState(found?.result ?? "");
  const [seeded, setSeeded] = useState(!!found);
  useEffect(() => {
    if (found && !seeded) { setTitle(found.title); setProblem(found.problem); setSolution(found.solution); setResult(found.result ?? ""); setSeeded(true); }
  }, [found, seeded]);
  const [adding, setAdding] = useState<NewStep>({ text: "", editorId: null, dueDate: null });
  const [taskFor, setTaskFor] = useState<Step | null>(null);
  const [asking, setAsking] = useState(false);
  const people = useMemo(() => (editors ?? []).filter((e) => e.active), [editors]);
  const back = <button type="button" className="kh-link kh-back" onClick={onBack}>← Ideas &amp; Strategy</button>;
  if (error) return <>{back}<div className="pp-card kh-empty">{error}</div></>;
  if (!data) return <>{back}<div className="pp-card kh-empty">Loading…</div></>;
  if (!s) return <>{back}<div className="pp-card kh-empty">This strategy isn't here any more.</div></>;
  const edit = data.canEdit;
  const gap = data.gaps.find((g) => g.id === s.gapId) ?? null;

  async function patch(body: Record<string, unknown>) {
    try {
      const r = await api<{ strategy: Strategy }>(`/strategies/${id}`, { method: "PATCH", body: JSON.stringify(body) });
      setS(r.strategy);
      onChanged();
    } catch (e) {
      toast.error(errText(e, "Couldn't save that."));
    }
  }
  async function stepCall(path: string, method: string, body?: Record<string, unknown>) {
    try {
      const r = await api<{ strategy: Strategy }>(path, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
      setS(r.strategy);
      onChanged();
      return true;
    } catch (e) {
      toast.error(errText(e, "Couldn't save that step."));
      return false;
    }
  }
  async function addStep() {
    if (!adding.text.trim()) return;
    if (await stepCall(`/strategies/${id}/steps`, "POST", { ...adding, text: adding.text.trim() })) setAdding({ text: "", editorId: null, dueDate: null });
  }
  async function remove() {
    try {
      await api(`/strategies/${id}`, { method: "DELETE" });
      toast.success("Strategy taken away.");
      onGone();
    } catch (e) {
      toast.error(errText(e, "Couldn't take it away."));
    }
  }
  const { done, total } = progressOf(s);
  const mine = (st: Step) => !!st.editorId && st.editorId === data.myEditorId;
  const draft: Draft = {
    title: s.title, gapId: s.gapId, category: s.category, ownerId: s.ownerId, status: s.status,
    startDate: s.startDate, endDate: s.endDate, revisedDate: s.revisedDate, doneDate: s.doneDate,
    problem: s.problem, solution: s.solution, steps: [],
  };

  return (
    <>
      {back}
      <article className="pp-card ist-doc">
        <div className="ist-docnum">
          <span className="ist-no big">Strategy {s.number ?? "—"}</span>
          <StatusPill status={s.status} />
          {gap && <span className="ist-gaptag">{gapName(gap)} · gap {gapOf(gap) != null && (gapOf(gap) as number) > 0 ? numWords(gapOf(gap)) : "met"}</span>}
          <span className="pp-grow" />
          <span className="ist-by pp-faint">By {s.createdByName ?? "someone"} · {dayWords(s.createdAt.slice(0, 10), true)}</span>
        </div>
        {edit
          ? <input className="ist-titlein" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} aria-label="Strategy name"
              onBlur={() => { if (title.trim() && title.trim() !== s.title) patch({ title: title.trim() }); else setTitle(s.title); }} />
          : <h2 className="ist-title">{s.title}</h2>}
        {edit
          ? <MetaFields data={data} v={draft} set={(p) => patch(p)} />
          : (
            <div className="ist-readmeta">
              <span><small>Category</small>{s.category ? CATEGORY_WORDS[s.category] : "—"}</span>
              <span><small>Task owner</small><Person name={s.ownerName} image={s.ownerImage} /></span>
              <span><small>Start</small>{dayWords(s.startDate, true)}</span>
              <span><small>End</small>{dayWords(s.endDate, true)}</span>
              <span><small>Revised</small>{dayWords(s.revisedDate, true)}</span>
              <span><small>Done</small>{dayWords(s.doneDate, true)}</span>
            </div>
          )}

        <Part n={1} title="Problem statement">
          {edit
            ? <textarea className="kh-in ist-area" rows={4} value={problem} onChange={(e) => setProblem(e.target.value)} placeholder="What's short, by how much, and why?"
                onBlur={() => { if (problem !== s.problem) patch({ problem }); }} />
            : <p className="ist-text">{s.problem || <span className="pp-faint">Not written yet.</span>}</p>}
        </Part>
        <Part n={2} title="Solution">
          {edit
            ? <textarea className="kh-in ist-area" rows={4} value={solution} onChange={(e) => setSolution(e.target.value)} placeholder="What will we do about it, and why should it work?"
                onBlur={() => { if (solution !== s.solution) patch({ solution }); }} />
            : <p className="ist-text">{s.solution || <span className="pp-faint">Not written yet.</span>}</p>}
        </Part>
        <Part n={3} title="Action plan">
          <span className="ist-progress big">
            <span className="ist-bar"><i style={{ width: total ? `${(done / total) * 100}%` : "0%" }} /></span>
            <small>{total ? `${done} of ${total} steps done` : "No steps yet"}</small>
          </span>
          <div className="ist-steps">
            {s.steps.map((st, i) => {
              const isDone = stepDone(st);
              const late = !isDone && st.dueDate && st.dueDate < todayYmd();
              const canTick = edit || mine(st);
              return (
                <div key={st.id} className={"ist-step" + (isDone ? " done" : "")}>
                  <input type="checkbox" className="ist-tick" checked={isDone} disabled={!canTick || st.taskStatus === "done"} aria-label={`Step ${i + 1} done`}
                    title={st.taskStatus === "done" ? "Its task is completed" : undefined}
                    onChange={(e) => stepCall(`/strategy-steps/${st.id}`, "PATCH", { done: e.target.checked })} />
                  <div className="ist-stepbody">
                    {edit
                      ? <input className="ist-stepin" defaultValue={st.text} maxLength={500} aria-label={`Step ${i + 1}`}
                          onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== st.text) stepCall(`/strategy-steps/${st.id}`, "PATCH", { text: v }); else e.target.value = st.text; }} />
                      : <span className="ist-steptext">{st.text}</span>}
                    <span className="ist-stepmeta">
                      {edit ? (
                        <>
                          <select className="ist-mini" value={st.editorId ?? ""} aria-label={`Who does step ${i + 1}`}
                            onChange={(e) => stepCall(`/strategy-steps/${st.id}`, "PATCH", { editorId: e.target.value || null })}>
                            <option value="">Nobody yet</option>
                            {people.concat(st.editorId && !people.some((p) => p.id === st.editorId) ? [{ id: st.editorId, name: st.editorName ?? "Someone" } as (typeof people)[number]] : [])
                              .map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                          </select>
                          <input className={"ist-mini" + (late ? " late" : "")} type="date" value={st.dueDate ?? ""} aria-label={`By when, step ${i + 1}`}
                            onChange={(e) => stepCall(`/strategy-steps/${st.id}`, "PATCH", { dueDate: e.target.value || null })} />
                        </>
                      ) : (
                        <>
                          <span>{st.editorName ?? "Nobody yet"}</span>
                          {st.dueDate && <span className={late ? "late" : ""}>{late ? "was due" : "by"} {dayWords(st.dueDate)}</span>}
                        </>
                      )}
                      {st.taskId ? (
                        <button type="button" className="ist-taskchip" onClick={() => navigate("/tasks", { state: { openTask: st.taskId } })}>
                          {st.taskRef ?? "Task"} · {st.taskStatus === "done" ? "completed" : st.taskStatus === "review" ? "in review" : st.taskStatus === "in_progress" ? "in progress" : "to do"}
                        </button>
                      ) : (edit || mine(st)) && !isDone && (
                        <button type="button" className="kh-link" onClick={() => setTaskFor(st)}>Make a task</button>
                      )}
                      {edit && (
                        <button type="button" className="ist-x" title="Remove this step" aria-label={`Remove step ${i + 1}`}
                          onClick={() => stepCall(`/strategy-steps/${st.id}`, "DELETE")}>×</button>
                      )}
                    </span>
                  </div>
                </div>
              );
            })}
            {edit && (
              <div className="ist-newstep">
                <span className="ist-stepno">+</span>
                <input className="kh-in" value={adding.text} maxLength={500} placeholder="Add a step…" aria-label="New step"
                  onChange={(e) => setAdding({ ...adding, text: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") addStep(); }} />
                <select className="kh-in" value={adding.editorId ?? ""} aria-label="Who does the new step" onChange={(e) => setAdding({ ...adding, editorId: e.target.value || null })}>
                  <option value="">Who?</option>
                  {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                <input className="kh-in" type="date" value={adding.dueDate ?? ""} aria-label="By when, the new step"
                  onChange={(e) => setAdding({ ...adding, dueDate: e.target.value || null })} />
                <button type="button" className="kh-btn" disabled={!adding.text.trim()} onClick={addStep}>Add</button>
              </div>
            )}
          </div>
        </Part>
        {(s.status === "closed" || s.status === "hold" || s.result) && (
          <Part n={4} title="Impact" hint="What happened? The numbers before and after help the next strategy.">
            {edit
              ? <textarea className="kh-in ist-area" rows={3} value={result} onChange={(e) => setResult(e.target.value)} placeholder="e.g. Back to 26,000 followers in 3 weeks."
                  onBlur={() => { if (result !== (s.result ?? "")) patch({ result: result || null }); }} />
              : <p className="ist-text">{s.result || <span className="pp-faint">Not written yet.</span>}</p>}
          </Part>
        )}
        {edit && (
          <div className="ist-foot">
            <span className="pp-faint">Changes save as you go.</span>
            <span className="pp-grow" />
            {asking ? (
              <>
                <span>Take this strategy away for good?</span>
                <button type="button" className="kh-btn" onClick={() => setAsking(false)}>Keep it</button>
                <button type="button" className="kh-btn danger" onClick={remove}>Take it away</button>
              </>
            ) : <button type="button" className="kh-btn danger" onClick={() => setAsking(true)}>Take it away…</button>}
          </div>
        )}
      </article>

      {taskFor && (
        <TaskPanel
          mode="create" task={null} canWrite={active?.role !== "viewer"} editors={editors ?? []} channels={workspaces ?? []}
          prefill={{
            title: taskFor.text,
            description: `A step of Strategy ${s.number ?? ""} “${s.title}” (Ideas & Strategy).${s.solution ? `\n\nThe plan: ${s.solution}` : ""}`,
            editorId: taskFor.editorId, dueDate: taskFor.dueDate && taskFor.dueDate >= todayYmd() ? taskFor.dueDate : null,
          }}
          onClose={() => setTaskFor(null)}
          onChanged={() => {}}
          onCreated={async (taskId) => {
            const st = taskFor;
            setTaskFor(null);
            if (st && await stepCall(`/strategy-steps/${st.id}`, "PATCH", { taskId })) toast.success("Task made and linked to the step.");
          }}
        />
      )}
    </>
  );
}
