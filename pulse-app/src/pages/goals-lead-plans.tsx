import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { planKey, type ReportPlan } from "@/lib/management-report";

// Goals › Lead goals: the Team Lead's review for each review half (GET/PUT /report/plans).
// A key result short of its review's target is reviewed like everyone's deviation form —
// Problem, Solution and Action plan, and by when — and the review's decks (Team › Report)
// wait until all three are written. A key result on target may carry an action plan and
// date. The Management deck shows the action plan and date. The lead writes their own;
// whoever sets the goals may write it. (Effort goals aren't the lead's: each editor's
// deviation form gives those their action plans.)

type Half = "h1" | "h2";
type Resp = { ready: boolean; error?: string; plans: ReportPlan[]; me: string | null; canEdit: boolean };
type Entry = { problem: string; solution: string; plan: string; due: string };
type Draft = Record<string, Entry>; // "kind:key" → what's written
type Field = "problem" | "solution" | "plan";
const EMPTY: Entry = { problem: "", solution: "", plan: "", due: "" };
const FIELDS: [Field, string, string][] = [
  ["problem", "Problem", "Why is it short? What held it back?"],
  ["solution", "Solution", "What will fix it?"],
  ["plan", "Action plan", "What will be done, step by step, by whom?"],
];

const n0 = (n: number) => Math.round(n).toLocaleString("en-IN");
const dayOf = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const complete = (e: Entry | undefined) => !!e && !!e.problem.trim() && !!e.solution.trim() && !!e.plan.trim();

export function LeadPlans({ month, lead, results, half, setHalf, halfLabel }: {
  month: string; lead: { id: string; name: string };
  // the lead's key results this review: how far along each is
  results: { name: string; done: number | null; target: number }[];
  half: Half; setHalf: (h: Half) => void; halfLabel: (h: Half) => string;
}) {
  const [data, setData] = useState<Resp | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setData(null); setFailed(null);
    api<Resp>(`/report/plans?month=${month}`)
      .then((d) => { if (live) setData(d); })
      .catch((e) => { if (live) setFailed(e instanceof ApiError ? e.message : "Couldn't load the review."); });
    return () => { live = false; };
  }, [month]);

  // what's saved for this lead and review
  const saved = useMemo((): Draft => {
    const out: Draft = {};
    for (const p of data?.plans ?? []) {
      if (p.editorId === lead.id && p.half === half) out[`${p.kind}:${p.key}`] = { problem: p.problem ?? "", solution: p.solution ?? "", plan: p.plan, due: p.due ?? "" };
    }
    return out;
  }, [data, lead.id, half]);
  useEffect(() => { setDraft(null); }, [lead.id, half, month]);
  const cur = draft ?? saved;
  const canWrite = !!data && (data.canEdit || data.me === lead.id);
  const first = lead.name.split(" ")[0];
  const you = data?.me === lead.id;

  if (failed) return <section className="gl-card lgp"><div className="gl-empty">{failed}</div></section>;
  if (!data) return <section className="gl-card lgp"><div className="gl-empty">Loading the review…</div></section>;
  if (!data.ready) return <section className="gl-card lgp"><div className="gl-empty">{data.error}</div></section>;

  const krs = results.map((r) => ({ key: planKey(r.name), label: r.name, done: r.done, target: r.target, short: r.target > 0 && (r.done ?? 0) < r.target }));
  const short = krs.filter((r) => r.short), met = krs.filter((r) => !r.short);
  const keys = krs.map((r) => `result:${r.key}`);
  const same = (a: Entry | undefined, b: Entry | undefined) => (["problem", "solution", "plan", "due"] as const).every((f) => (a?.[f] ?? "") === (b?.[f] ?? ""));
  const dirty = keys.some((k) => !same(cur[k], saved[k]));
  const set = (k: string, p: Partial<Entry>) => setDraft({ ...cur, [k]: { ...EMPTY, ...cur[k], ...p } });
  const needed = short.filter((r) => !complete(saved[`result:${r.key}`])).length;
  const progress = (r: { done: number | null; target: number }) => (r.target <= 0 ? `${n0(r.done ?? 0)} done · no target`
    : r.done == null ? `target ${n0(r.target)}` : `${n0(r.done)} of ${n0(r.target)}`);

  async function save() {
    if (!dirty || busy) return;
    setBusy(true);
    try {
      const plans = keys.map((k) => {
        const at = k.indexOf(":");
        const v = cur[k] ?? EMPTY;
        return { kind: k.slice(0, at) as ReportPlan["kind"], key: k.slice(at + 1), problem: v.problem.trim(), solution: v.solution.trim(), plan: v.plan.trim(), due: v.due || null };
      });
      const r = await api<{ plans: ReportPlan[] }>("/report/plans", { method: "PUT", body: JSON.stringify({ month, half, editorId: lead.id, plans }) });
      setData((d) => (d ? { ...d, plans: r.plans } : d));
      setDraft(null);
      toast.success(`${first}'s review saved for ${halfLabel(half)}.`);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't save the review.");
    } finally {
      setBusy(false);
    }
  }

  const due = (k: string, label: string, caption = true) => (
    <label className={"lgp-due" + (caption ? "" : " bare")}>
      {caption && <span>By when</span>}
      {canWrite
        ? <input className="lg-in" type="date" value={cur[k]?.due ?? ""} aria-label={`By when, for ${label}`} onChange={(e) => set(k, { due: e.target.value })} />
        : <b>{cur[k]?.due ? dayOf(cur[k].due) : "—"}</b>}
    </label>
  );
  // a one-line action plan and date: a key result on target
  const line = (k: string, label: string, sub: string | null, hint: string) => (
    <div key={k} className="lgp-line">
      <span className="lgp-name"><b>{label}</b>{sub && <small>{sub}</small>}</span>
      {canWrite
        ? <input className="lg-in lgp-in" value={cur[k]?.plan ?? ""} maxLength={1500} placeholder={hint} aria-label={`Action plan for ${label}`} onChange={(e) => set(k, { plan: e.target.value })} />
        : <span className={"lgp-read" + (cur[k]?.plan ? "" : " none")}>{cur[k]?.plan || "—"}</span>}
      {due(k, label, false)}
    </div>
  );

  return (
    <section className="gl-card lgp">
      <header className="lgp-head">
        <div className="lgp-htx">
          <b>{first}'s review</b>
          <span>
            {you ? "Your" : "Their"} key results short of target need a problem, solution and action plan — the review's decks wait for them.
            The action plans and dates go into the Management deck.
          </span>
        </div>
        <div className="lgp-hside">
          {short.length > 0 && (needed > 0
            ? <em className="lgp-pill bad" title="Key results short of this review's target, not yet reviewed">{needed === 1 ? "1 review needed" : `${needed} reviews needed`}</em>
            : <em className="lgp-pill good">All {short.length} reviewed</em>)}
          <div className="gl-seg" role="group" aria-label="Review">
            {(["h1", "h2"] as const).map((h) => <button key={h} type="button" className={half === h ? "on" : ""} aria-pressed={half === h} onClick={() => setHalf(h)}>{halfLabel(h)}</button>)}
          </div>
        </div>
      </header>

      <div className="lgp-body">
        <div className="lgp-sec">Key results short of target{short.length > 0 && <i>{short.length}</i>}</div>
        {!short.length && <div className="lgp-none">{krs.length ? "None — every key result is on target this review." : `No key results for ${first} this month yet.`}</div>}
        {short.map((r) => {
          const k = `result:${r.key}`, ok = complete(saved[k]);
          return (
            <div key={k} className={"lgp-kr" + (ok ? " ok" : "")} role="group" aria-label={`Review: ${r.label}`}>
              <div className="lgp-krhead">
                <span className="lgp-name">
                  <b>{r.label}</b>
                  <small>{progress(r)} · <em>{n0(Math.max(0, r.target - (r.done ?? 0)))} short</em></small>
                </span>
                <em className={"lgp-tag " + (ok ? "good" : "bad")}>{ok ? "Reviewed" : "Review needed"}</em>
              </div>
              {due(k, r.label)}
              <div className="lgp-three">
                {FIELDS.map(([f, name, hint]) => (
                  <label key={f} className="gl-tacf">
                    <span>{name}</span>
                    {canWrite
                      ? <textarea rows={3} maxLength={1500} value={cur[k]?.[f] ?? ""} placeholder={hint} onChange={(e) => set(k, { [f]: e.target.value })} />
                      : <p className={"lgp-read" + (cur[k]?.[f] ? "" : " none")}>{cur[k]?.[f] || "Not written yet"}</p>}
                  </label>
                ))}
              </div>
            </div>
          );
        })}

        {met.length > 0 && (
          <>
            <div className="lgp-sec">On target<span>an action plan is optional</span></div>
            <div className="lgp-lines">{met.map((r) => line(`result:${r.key}`, r.label, r.target > 0 ? `${progress(r)} · on target` : progress(r), "Action plan (optional)"))}</div>
          </>
        )}

      </div>

      {canWrite && (
        <footer className="lgp-foot">
          <span className="gl-muted sm">{dirty ? "Not saved yet." : `Each review has its own. A row left empty shows “—” in the deck.`}</span>
          <span className="gl-grow" />
          {dirty && <button type="button" className="gl-btn" disabled={busy} onClick={() => setDraft(null)}>Discard</button>}
          <button type="button" className="gl-btn pri" disabled={!dirty || busy} onClick={save}>{busy ? "Saving…" : "Save the review"}</button>
        </footer>
      )}
    </section>
  );
}
