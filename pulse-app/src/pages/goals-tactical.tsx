import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { monthName, periodLabel, tenths } from "@/lib/goal-periods";
import { ASK_EVENT, SAVED_EVENT } from "@/components/tactical-ask";

// The tactical review on the Goals page: near the end of Review 1 (1st–15th) or
// Review 2 (16th–end), from 2 days before its last day to that day, each goal
// you haven't achieved gets a "Write review" button beside it. It opens right under that goal: the problem, your solution
// and your action plan, and by when (optional — the Management deck's Date). Each goal saves on its own; admins read them all in
// Ideas & Strategy → Review. The server's list of missed goals decides which
// goals ask for one (server/src/routes/strategy.js, /strategy-ideas/mine).

export type TacRow = {
  key: string; name: string; target: number | null; done: number | null; pending: number | null;
  problem: string; solution: string; actionPlan: string; due?: string | null; strategyId: string | null;
};
export type TacGoal = { key: string; name: string; target: number; done: number; pending: number };
export type TacAsk = { id: string; askedAt: string; endsAt: string; askedByName: string | null };
export type Tactical = {
  // open: written from opens (2 days before the review's last day) to closes (its last day),
  // or for an hour after an admin asks (ask: who, and till when)
  ready: boolean; review: string; open: boolean; opens: string; closes: string; ask?: TacAsk | null;
  missed: TacGoal[]; rows: TacRow[]; status: "new" | "not_now" | "applied" | null; reply: string | null;
  written: number; missedCount: number; complete: boolean; due: boolean;
};
type Field = "problem" | "solution" | "actionPlan";

const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
export const reviewName = (key: string) => (key.endsWith("-h1") ? "Review 1" : "Review 2");
// "2026-11-30" → "30 Nov"
const dayName = (ymd: string) => `${Number(ymd.slice(8))} ${monthName(ymd.slice(0, 7), "short")}`;
const time12 = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });
const localYmd = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
// till when you can write: the review's last day, or (asked by an admin, outside its days) the hour's end
const tillWords = (t: Tactical) => {
  const inDays = localYmd() >= t.opens && localYmd() <= t.closes;
  return !inDays && t.ask ? time12(t.ask.endsAt) : dayName(t.closes);
};

const sv = (d: ReactNode) => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);
const PEN = sv(<><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></>);
const TICK = sv(<path d="m5 12 5 5L20 7" />);

// yours for one review ("2026-11-h1"), "" for the newest that ended, null for none
export function useTactical(review: string | null, version = 0) {
  const [t, setT] = useState<Tactical | null>(null);
  // an admin's ask arrived or ended: read it again (it opens or closes the review)
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    const on = () => setAsked((n) => n + 1);
    window.addEventListener(ASK_EVENT, on);
    return () => window.removeEventListener(ASK_EVENT, on);
  }, []);
  useEffect(() => {
    if (review == null) { setT(null); return; }
    let live = true;
    api<Tactical>(`/strategy-ideas/mine${review ? `?review=${review}` : ""}`)
      .then((d) => { if (live) setT(d.ready ? d : null); })
      .catch(() => { if (live) setT(null); });
    return () => { live = false; };
  }, [review, version, asked]);
  // a save answers with the whole of it; keep the goals as they were
  const saved = useCallback((mine: Pick<Tactical, "rows" | "status" | "written" | "missedCount" | "complete"> & { reply?: string | null }) => {
    setT((cur) => (cur ? { ...cur, rows: mine.rows, status: mine.status, reply: mine.reply ?? null, written: mine.written, complete: mine.complete, due: cur.open && cur.missed.length > 0 && !mine.complete } : cur));
  }, []);
  // only the review asked for (not the one before, while it loads)
  return { t: t && (review === "" || t.review === review) ? t : null, saved };
}

// beside "Not achieved": write it, or see what you wrote
export function TacButton({ t, goalKey, open, onToggle }: { t: Tactical | null; goalKey: string; open: boolean; onToggle: () => void }) {
  if (!t || !t.missed.some((m) => m.key === goalKey)) return null;
  const done = t.rows.some((r) => r.key === goalKey);
  // after it closes, only to read what was written
  if (!t.open && !done) return null;
  return (
    <button type="button" className={"gl-tacbtn" + (done ? " done" : "") + (open ? " on" : "")} aria-expanded={open} onClick={onToggle}
      title={done ? "Your tactical review for this goal" : "Write why it was missed, your solution and your action plan"}>
      {done ? TICK : PEN}{done ? "Written" : "Write review"}
    </button>
  );
}

// the strip above the goals: how much is written, the lead's answer, and the All goals row
export function TacStrip({ t, label, allOpen, onAll }: { t: Tactical; label: string; allOpen: boolean; onAll: () => void }) {
  if (!t.open || !t.missedCount) return null;
  const left = t.missedCount - t.written;
  const till = `Open till ${tillWords(t)}${t.ask ? ` (${t.ask.askedByName ?? "an admin"} asked you)` : ""}`;
  const hasAll = t.rows.some((r) => r.key === "all");
  return (
    <div className={"gl-tacstrip" + (t.complete ? " done" : "")}>
      <span className="gl-tacic" aria-hidden>{t.complete ? TICK : PEN}</span>
      <span className="gl-tactx">
        <b>Tactical review · {reviewName(t.review)} · {label}</b>
        <span>
          {t.complete
            ? `All ${t.missedCount} not-achieved goal${t.missedCount === 1 ? "" : "s"} written. You can still change them till ${tillWords(t)}.`
            : `${till}. ${t.written} of ${t.missedCount} written. For each goal not achieved, press Write review and fill in the problem, your solution and your action plan.`}
        </span>
        {t.reply && <span className="gl-tacreply"><b>Reply:</b> {t.reply}</span>}
      </span>
      <span className="gl-grow" />
      {t.status === "applied" ? <span className="gl-tag good">Applied as a strategy</span>
        : t.status === "not_now" ? <span className="gl-tag warn">Read · not now</span>
        : t.complete ? <span className="gl-tag good">Sent to admins</span>
        : <span className="gl-tag bad">{left} to write</span>}
      {t.status !== "applied" && (
        <button type="button" className={"gl-tacbtn ghost" + (allOpen ? " on" : "")} aria-expanded={allOpen} onClick={onAll}
          title="Something that held back every goal, like a slow computer (optional)">
          {hasAll ? TICK : PEN}{hasAll ? "All goals: written" : "Something for all goals?"}
        </button>
      )}
    </div>
  );
}

// the form under a goal (or under the strip, for All goals)
export function TacEditor({ t, goal, onSaved, onClose }: {
  t: Tactical; goal: { key: string; name: string; target?: number | null; done?: number | null; pending?: number | null };
  onSaved: (mine: Tactical) => void; onClose: () => void;
}) {
  const had = t.rows.find((r) => r.key === goal.key);
  const [f, setF] = useState<Record<Field, string>>({ problem: had?.problem ?? "", solution: had?.solution ?? "", actionPlan: had?.actionPlan ?? "" });
  const [due, setDue] = useState(had?.due ?? "");
  const [busy, setBusy] = useState(false);
  const locked = t.status === "applied" || !t.open;
  const isAll = goal.key === "all";
  const filled = !!(f.problem.trim() && f.solution.trim() && f.actionPlan.trim());
  const changed = !had || f.problem !== had.problem || f.solution !== had.solution || f.actionPlan !== had.actionPlan || due !== (had.due ?? "");

  async function save(clear = false) {
    if (busy) return;
    setBusy(true);
    try {
      const row = clear ? { key: goal.key, problem: "", solution: "", actionPlan: "", due: null }
        : { key: goal.key, problem: f.problem.trim(), solution: f.solution.trim(), actionPlan: f.actionPlan.trim(), due: due || null };
      const { mine } = await api<{ mine: Tactical }>("/strategy-suggestions", { method: "POST", body: JSON.stringify({ review: t.review, rows: [row] }) });
      onSaved(mine);
      window.dispatchEvent(new Event(SAVED_EVENT));
      const left = mine.missedCount - mine.written;
      toast.success(clear ? "Taken out." : mine.complete ? "Saved. Your tactical review is complete and sent to the admins." : `Saved. ${left} more goal${left === 1 ? "" : "s"} to write.`);
      onClose();
    } catch (e) {
      toast.error(errText(e, "Couldn't save it."));
    } finally {
      setBusy(false);
    }
  }

  const FIELDS: [Field, string, string][] = [
    ["problem", "Problem", isAll ? "What held back all your goals?" : "Why was it not achieved?"],
    ["solution", "Solution", "What will fix it?"],
    ["actionPlan", "Action plan", "What will you do, step by step?"],
  ];
  return (
    <div className="gl-tac" role="group" aria-label={`Tactical review: ${goal.name}`}>
      <div className="gl-tachd">
        <b>{goal.name}</b>
        {isAll ? <span className="gl-muted sm">Optional · for something that affected every goal</span>
          : <span className="gl-muted sm">{goal.done} of {goal.target} done · <em>{goal.pending} pending</em></span>}
        <span className="gl-grow" />
        <label className="gl-tacdue">
          <span>By when</span>
          {locked
            ? <b>{due ? dayName(due) : "—"}</b>
            : <input type="date" value={due} aria-label={`By when, for ${goal.name}`} onChange={(e) => setDue(e.target.value)} />}
        </label>
      </div>
      <div className="gl-tacgrid">
        {FIELDS.map(([k, name, hint]) => (
          <label key={k} className="gl-tacf">
            <span>{name}</span>
            <textarea rows={3} maxLength={5000} value={f[k]} placeholder={hint} readOnly={locked}
              onChange={(e) => setF((x) => ({ ...x, [k]: e.target.value }))} />
          </label>
        ))}
      </div>
      <div className="gl-tacfoot">
        <span className="gl-muted sm">{t.status === "applied" ? "Applied as a strategy, so it can't change now." : !t.open ? `Closed on ${dayName(t.closes)}, so it can't change now.` : `Admins read it in Ideas & Strategy → Review. Open till ${tillWords(t)}.`}</span>
        <span className="gl-grow" />
        {isAll && had && !locked && <button type="button" className="gl-btn sm danger" disabled={busy} onClick={() => save(true)}>Take it out</button>}
        <button type="button" className="gl-btn sm" onClick={onClose}>{locked ? "Close" : "Cancel"}</button>
        {!locked && <button type="button" className="gl-btn sm pri" disabled={!filled || !changed || busy} onClick={() => save()}>{busy ? "Saving…" : had ? "Save changes" : "Save"}</button>}
      </div>
    </div>
  );
}

// on another review (or the whole month): yours that's still owed
export function TacNudge({ t, month, onOpen }: { t: Tactical; month: string; onOpen: (half: "h1" | "h2") => void }) {
  if (!t.due) return null;
  const sameMonth = t.review.startsWith(month);
  const half = t.review.endsWith("-h1") ? "h1" : "h2";
  const left = t.missedCount - t.written;
  return (
    <div className="gl-tacstrip nudge">
      <span className="gl-tacic" aria-hidden>{PEN}</span>
      <span className="gl-tactx">
        <b>Your tactical review for {reviewName(t.review)} is open till {tillWords(t)}</b>
        <span>{left} of {t.missedCount} not-achieved goal{t.missedCount === 1 ? "" : "s"} still to write.</span>
      </span>
      <span className="gl-grow" />
      {sameMonth
        ? <button type="button" className="gl-btn sm pri" onClick={() => onOpen(half)}>Write it</button>
        : <Link className="gl-btn sm pri" to={`/goals-board?review=${t.review}&fill=1`}>Write it</Link>}
    </div>
  );
}

// The Task Board's small card: only while your review is open (its last 3 days) and not all written.
// "Later" hides it until tomorrow (on this browser only).
const laterKey = (review: string) => `echo-tactical-later-${review}`;
const todayYmd = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
export function TacDueCard() {
  const { t } = useTactical("");
  const [later, setLater] = useState<string | null>(null);
  useEffect(() => {
    if (!t) return;
    try { setLater(localStorage.getItem(laterKey(t.review))); } catch { /* storage blocked: always show */ }
  }, [t]);
  if (!t?.due || later === todayYmd()) return null;
  const month = t.review.slice(0, 7), half = t.review.endsWith("-h1") ? "h1" : "h2";
  const pending = tenths(t.missed.reduce((n, l) => n + l.pending, 0));
  const hide = () => {
    const d = todayYmd();
    setLater(d);
    try { localStorage.setItem(laterKey(t.review), d); } catch { /* fine: hidden for now */ }
  };
  return (
    <section className="tac-due" aria-label="Tactical review due">
      <span className="tac-due-ic" aria-hidden>{PEN}</span>
      <span className="tac-due-tx">
        <b>Tactical review · {reviewName(t.review)} · {periodLabel(month, half)}</b>
        <span>
          {t.missedCount} goal{t.missedCount === 1 ? "" : "s"} not achieved · <em>{pending} pending</em>
          {t.written > 0 && <> · {t.written} of {t.missedCount} written</>} · open till {tillWords(t)}
        </span>
      </span>
      <span className="tac-due-acts">
        <button type="button" className="tac-due-later" onClick={hide} title="Hide this until tomorrow">Later</button>
        <Link className="tac-due-go" to={`/goals-board?review=${t.review}&fill=1`}>{t.written > 0 ? "Finish it" : "Write it"}</Link>
      </span>
    </section>
  );
}
