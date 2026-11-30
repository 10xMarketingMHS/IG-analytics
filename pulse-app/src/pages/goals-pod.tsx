import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { gradFor } from "@/lib/editor-visuals";
import { PositionMark } from "@/components/position-mark";
import { monthName } from "@/lib/goal-periods";
import { KIND, KIND_ORDER, elapsedOf, inr, n0, standingOf, type PodGoal, type PodGoalKind, type PodGoalsResp } from "@/lib/pod-goals";

// Goals › Pod goals (server/src/routes/pod-goals.js): each pod's results for the
// month beside the effort that makes them — Pods joined to Goals. A pod goal is
// Followers (the new followers of the pod's own channels), an ad number from the
// pod's Ads teams (Leads, Conversions, cost per lead, ROAS, hook or hold rate,
// as Ads performance counts them), or a count typed in at the Tactical meetings
// (Review 1: 1–15, Review 2: 16–end), which can carry a value in ₹ for revenue.
// Below: each person in the pod and how their own goals stand in each review
// (Team goals' rule), and how far the pod's channels are on their brand goals.
// Nothing here changes anyone's score. The goal editors set the pod goals; a
// pod's lead types in its numbers; the rest of the pod sees them.

type Row = { id: string | null; name: string; kind: PodGoalKind; target: string; value: string; r1: string; r2: string };

const ymOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
const initials = (n: string) => n.split(/\s+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
const plus = (n: number) => (n > 0 ? `+${n0(n)}` : n < 0 ? `−${n0(-n)}` : "0");
const PLATFORM: Record<string, string> = { instagram: "Instagram", facebook: "Facebook", youtube: "YouTube" };
const sv = (d: ReactNode, size = 16) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);
const IC = {
  check: sv(<path d="M20 6 9 17l-5-5" />),
  copy: sv(<><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" /></>, 15),
  lock: sv(<><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>, 14),
  plus: sv(<path d="M12 5v14M5 12h14" />, 15),
  x: sv(<path d="M18 6 6 18M6 6l12 12" />, 14),
};
// one tap each: the usual pod goals
// one tap each: the usual pod goals, by what the pod makes. A Social pod: Followers, and Leads and
// Conversions from its channels (organic, typed in at the reviews). An Ads pod: its ads' numbers —
// hook and hold rate, impressions, ad leads, cost per lead, ROAS — read from its ad brands.
const SOCIAL_SUGGEST: [string, PodGoalKind][] = [["Followers", "followers"], ["Leads", "count"], ["Conversions", "count"], ["L1 Conversions", "count"]];
const ADS_SUGGEST: [string, PodGoalKind][] = [["Hook rate", "hook"], ["Hold rate", "hold"], ["Impressions", "impressions"], ["Ad leads", "leads"], ["Cost per lead", "cpl"], ["ROAS", "roas"]];
const rowsOf = (goals: PodGoal[], podId: string): Row[] => goals.filter((g) => g.podId === podId).map((g) => ({
  id: g.id, name: g.name, kind: g.kind, target: String(g.target), value: g.value == null ? "" : String(g.value), r1: g.r1Actual == null ? "" : String(g.r1Actual), r2: g.r2Actual == null ? "" : String(g.r2Actual),
}));
const num = (v: string) => (v.trim() === "" ? null : Number(v));
const badNum = (v: string) => v.trim() !== "" && (!Number.isFinite(Number(v)) || Number(v) < 0);
const bandOf = (x: number | null) => (x == null ? "" : x >= 0.8 ? "good" : x >= 0.5 ? "warn" : "bad");
const asGoal = (r: Row) => ({ kind: r.kind, target: Number(r.target) || 0, value: num(r.value), r1Actual: num(r.r1), r2Actual: num(r.r2) });

export function PodGoals() {
  const months = useMemo(() => {
    const d = new Date();
    return [-1, 0, 1].map((k) => ymOf(new Date(d.getFullYear(), d.getMonth() + k, 1)));
  }, []);
  const thisMonth = months[1];
  // opened from a pod's card on Pods: that month and pod (?month=&pod=)
  const [params] = useSearchParams();
  const askedMonth = params.get("month");
  const [month, setMonthRaw] = useState(askedMonth && months.includes(askedMonth) ? askedMonth : thisMonth);
  const [data, setData] = useState<PodGoalsResp | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, Row[]>>({});
  const [selId, setSelId] = useState<string | null>(params.get("pod"));
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState("");
  const [newKind, setNewKind] = useState<PodGoalKind>("count");
  const [newTarget, setNewTarget] = useState("");
  const [newValue, setNewValue] = useState("");
  const [half, setHalf] = useState<"h1" | "h2">(new Date().getDate() <= 15 ? "h1" : "h2");
  const [byChannel, setByChannel] = useState(false);

  useEffect(() => {
    let live = true;
    setData(null);
    setDrafts({});
    setFailed(null);
    api<PodGoalsResp>(`/pod-goals?month=${month}-01`)
      .then((d) => { if (live) setData(d); })
      .catch((e) => { if (live) setFailed(e instanceof ApiError ? e.message : "Couldn't load the pod goals. Check your connection and try again."); });
    return () => { live = false; };
  }, [month, reload]);

  const dirtyPods = data ? Object.keys(drafts).filter((id) => JSON.stringify(drafts[id]) !== JSON.stringify(rowsOf(data.pods.flatMap((p) => p.goals), id))) : [];
  function setMonth(m: string) {
    if (m === month) return;
    if (dirtyPods.length && !window.confirm("You have pod goals that aren't saved. Leave them?")) return;
    setMonthRaw(m);
  }
  const monthBar = (
    <div className="gl-seg gs-months" role="group" aria-label="Month">
      {months.map((m) => <button key={m} type="button" className={month === m ? "on" : ""} aria-pressed={month === m} onClick={() => setMonth(m)}><span className="gs-ml">{monthName(m)}</span><span className="gs-ms">{monthName(m, "short")}</span></button>)}
    </div>
  );

  if (failed) {
    return <div className="gl-card gl-empty">{failed}{" "}<button type="button" className="gl-btn" onClick={() => setReload((n) => n + 1)}>Try again</button></div>;
  }
  if (!data) return <div className="gl-card gl-empty">Loading pod goals…</div>;
  if (!data.ready) return <div className="gl-card gl-empty">{data.error}</div>;
  if (!data.pods.length) {
    return (
      <div className="gl-stack">
        <div className="gl-bar">{monthBar}</div>
        <div className="gl-card gl-empty">
          {data.canEdit || !data.inPods
            ? <>No pods for {monthName(month)} yet. <Link to={`/pods?month=${month}`}>Build them on the Pods page</Link>, then set each pod's goals here.</>
            : <>You're not in a pod in {monthName(month)}. Each pod's goals show to its people and to whoever sets the goals.</>}
        </div>
      </div>
    );
  }

  const pod = data.pods.find((p) => p.id === selId) ?? data.pods[0];
  const allGoals = data.pods.flatMap((p) => p.goals);
  const saved = rowsOf(allGoals, pod.id);
  const rows = drafts[pod.id] ?? saved;
  const dirty = JSON.stringify(rows) !== JSON.stringify(saved);
  const canEdit = data.canEdit, canType = pod.canType;
  const setRows = (next: Row[]) => setDrafts((d) => ({ ...d, [pod.id]: next }));
  const patch = (i: number, p: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const today = new Date();
  const lastDay = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
  const day = month === thisMonth ? today.getDate() : month < thisMonth ? 99 : 0;
  const r1Over = day > 15, r2Over = day > lastDay;
  const elapsed = elapsedOf(month);
  const st = rows.map((r) => standingOf(asGoal(r), pod, elapsed));
  const onTrack = st.filter((s) => s.cls === "good").length;
  const f = pod.followers;
  const adsTeams = pod.channels.filter((c) => c.kind === "ads");
  const organic = pod.channels.filter((c) => c.kind === "channel");
  const leads = pod.leadIds.map((id) => pod.effort.find((m) => m.editorId === id)?.name).filter(Boolean) as string[];
  // Revenue: every typed-in count with a value, count × value
  const valued = rows.map((r, i) => ({ r, s: st[i] })).filter((x) => x.r.kind === "count" && x.s.value > 0);
  const rev = valued.length ? (() => {
    const add = (k: (x: (typeof valued)[number]) => number) => valued.reduce((n, x) => n + k(x) * x.s.value, 0);
    const target = add((x) => x.s.target), sum = add((x) => x.s.month ?? 0);
    return { target, month: sum, a1: add((x) => x.s.a1 ?? 0), a2: add((x) => x.s.a2 ?? 0), r1t: add((x) => x.s.r1t), r2t: add((x) => x.s.r2t), names: valued.map((x) => x.r.name.trim() || "—").join(" + "), pct: target ? sum / target : null };
  })() : null;
  const hasAds = adsTeams.length > 0;
  // a pod makes Social unless it's set to Ads only (Pods); its ad goals need an ad brand to read from
  const makesSocial = !pod.workKinds || pod.workKinds.includes("social");
  const missing = [...(makesSocial ? SOCIAL_SUGGEST : []), ...(hasAds ? ADS_SUGGEST : [])]
    .filter(([n, k]) => !rows.some((r) => (k !== "count" ? r.kind === k : r.name.trim().toLowerCase() === n.toLowerCase())));

  async function save() {
    if (!dirty || busy) return;
    if (rows.some((r) => !r.name.trim())) { toast.error("Each pod goal needs a name."); return; }
    if (rows.some((r) => r.target.trim() === "" || badNum(r.target) || badNum(r.value) || badNum(r.r1) || badNum(r.r2))) { toast.error("Targets, values and numbers are whole or decimal numbers, 0 or more."); return; }
    setBusy(true);
    try {
      await api("/pod-goals", { method: "PUT", body: JSON.stringify({
        month: `${month}-01`, podId: pod.id,
        goals: rows.map((r) => ({
          id: r.id, name: r.name.trim(), kind: r.kind, target: Number(r.target),
          value: r.kind === "count" ? num(r.value) : null,
          r1Actual: r.kind === "count" ? num(r.r1) : null, r2Actual: r.kind === "count" ? num(r.r2) : null,
        })),
      }) });
      const fresh = await api<PodGoalsResp>(`/pod-goals?month=${month}-01`);
      setData(fresh);
      setDrafts((d) => { const n = { ...d }; delete n[pod.id]; return n; });
      toast.success(`Pod goals saved for ${pod.name} · ${monthName(month)}.`);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't save the pod goals.");
    } finally {
      setBusy(false);
    }
  }
  async function copyLast() {
    if (!data?.prevMonth || busy) return;
    setBusy(true);
    try {
      const r = await api<{ copied: number }>("/pod-goals/copy", { method: "POST", body: JSON.stringify({ month: `${month}-01`, podId: pod.id }) });
      const prev = monthName(data.prevMonth.slice(0, 7));
      toast.success(r.copied ? `Copied ${r.copied} pod goal${r.copied === 1 ? "" : "s"} from ${pod.name} in ${prev}.` : `${pod.name} had no goals in ${prev}.`);
      setReload((n) => n + 1);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't copy them.");
    } finally {
      setBusy(false);
    }
  }
  function add(name = newName, kind = newKind, target = newTarget, value = newValue) {
    if (!name.trim()) return;
    if (kind !== "count" && rows.some((r) => r.kind === kind)) { toast.error(`${KIND[kind].label.replace(" (ads)", "")} is already one of ${pod.name}'s goals.`); return; }
    setRows([...rows, { id: null, name: name.trim(), kind, target: target.trim(), value: kind === "count" ? value.trim() : "", r1: "", r2: "" }]);
    setNewName(""); setNewTarget(""); setNewValue(""); setNewKind("count");
  }
  // where an auto goal's numbers come from, in a few words
  const source = (r: Row) => {
    if (r.kind === "followers") return null;
    if (KIND[r.kind].ads) {
      // short: the brands are listed above, and on hover
      const ads = pod.ads?.month.ads;
      const brands = adsTeams.length === 1 ? adsTeams[0].name : `${adsTeams.length} ad brands`;
      return adsTeams.length ? `${brands}${ads != null ? ` · ${ads} ad${ads === 1 ? "" : "s"} this month` : ""}` : "No ad brand in this pod yet";
    }
    return "From the pod's channels · typed in at the meetings";
  };
  const fmtA = (r: Row, v: number | null) => (v == null ? "—" : r.kind === "followers" ? plus(v) : KIND[r.kind].fmt(v));
  const team = [...pod.effort].sort((a, b) => (a[half].pct ?? 2) - (b[half].pct ?? 2) || a.name.localeCompare(b.name));
  const halfLabel = (h: "h1" | "h2") => (h === "h1" ? "Review 1 · 1–15" : `Review 2 · 16–${lastDay}`);
  const planned = pod.plan.filter((c) => c.need > 0);

  return (
    <div className="gl-stack">
      <div className="gl-bar">
        {monthBar}
        <span className="gl-grow" />
        {canEdit && data.prevMonth && !saved.length && !dirty && (
          <button type="button" className="gl-btn" disabled={busy} onClick={copyLast}>{IC.copy}Copy {monthName(data.prevMonth.slice(0, 7))}</button>
        )}
        <span className="gs-who">{IC.lock}{canEdit ? "Goal editors set them · the pod lead types in the numbers" : canType ? "Set by your admin · you type in the numbers" : "Set by your admin · your pod lead types in the numbers"}</span>
      </div>

      <div className="gs-wrap">
        <section className="gl-card gs-list" aria-label="Pods">
          <div className="gs-listhead"><b>Pods</b><span>on track</span></div>
          <div className="gs-people">
            {data.pods.map((p) => {
              const pr = drafts[p.id] ?? rowsOf(allGoals, p.id);
              const ps = pr.map((r) => standingOf(asGoal(r), p, elapsed));
              const on = p.id === pod.id;
              return (
                <button key={p.id} type="button" className={"gs-person" + (on ? " on" : "")} aria-pressed={on} onClick={() => setSelId(p.id)}>
                  <span className="gl-ava sm pg-sq" style={{ background: p.color }}>{initials(p.name)}</span>
                  <span>
                    <b>{p.name}</b>
                    <small>{dirtyPods.includes(p.id) ? "Unsaved · " : ""}{pr.length ? `${pr.length} pod goal${pr.length === 1 ? "" : "s"}` : "No pod goals yet"}</small>
                  </span>
                  {pr.length > 0 && <em className={"gs-u " + (ps.every((s) => s.cls === "good") ? "good" : "warn")}>{ps.filter((s) => s.cls === "good").length}/{pr.length}</em>}
                </button>
              );
            })}
          </div>
        </section>

        <div className="gs-main">
          <section className="gl-card">
            <div className="gs-phead">
              <span className="gl-ava md pg-sq" style={{ background: pod.color }}>{initials(pod.name)}</span>
              <span>
                <b>{pod.name}</b>
                <small>
                  {pod.kind === "floater" ? "Floater" : pod.kind === "ads" ? "Ads" : "Organic"} pod · {leads.length ? `led by ${leads.join(", ")}` : "no pod lead"} · {monthName(month)} · not part of the task score
                </small>
              </span>
              <Link to={`/pods?month=${month}`} className="gs-cal">Open in Pods</Link>
            </div>
            <div className="gs-tiles">
              <div><b>{rows.length}</b><span>pod goals</span></div>
              <div><b>{onTrack}</b><span>on track</span></div>
              <div className="ac"><b>{pod.memberIds.length}</b><span>people</span></div>
              {rev ? <div><b>{inr(rev.month)}</b><span>revenue · of {inr(rev.target)}</span></div> : <div><b>{pod.channels.length}</b><span>channels</span></div>}
            </div>
            <div className="gs-capline">
              <span className="gs-formula">
                Tactical meetings: Review 1 (1–15) · Review 2 (16–{lastDay})
                <small>
                  {organic.length ? `Channels: ${organic.map((c) => c.name).join(", ")}` : "No channels"}{" · "}
                  {adsTeams.length ? `Ad brands: ${adsTeams.map((c) => c.name).join(", ")}` : "no ad brands"}
                </small>
              </span>
            </div>
          </section>

          <section className="gl-card">
            <div className="gs-tscroll">
              <div className="gs-table lg-table lg-v">
                <div className="gs-row lg-r gs-th">
                  <span>Pod goal</span><span className="c">Target</span><span className="c" title="What one is worth, in ₹ (a typed-in count)">Value each</span><span className="c">Review 1</span><span className="c">Review 2</span><span className="c">Month</span><span className="r">Standing</span>
                </div>
                {rows.length === 0 && <div className="gl-empty lg-empty">No pod goals for {pod.name} in {monthName(month)} yet{canEdit ? " — add them below." : "."}</div>}
                {rows.map((r, i) => {
                  const s = st[i], k = KIND[r.kind], typed = r.kind === "count", fol = r.kind === "followers";
                  return (
                    <Fragment key={r.id ?? `new-${i}`}>
                      <div className="gs-row lg-r">
                        <span className="lg-name">
                          {canEdit ? <input className="lg-in name" value={r.name} aria-label="Pod goal" onChange={(e) => patch(i, { name: e.target.value })} /> : <b>{r.name}</b>}
                          {fol ? (
                            <button type="button" className="lg-chan" aria-expanded={byChannel} onClick={() => setByChannel((v) => !v)}>
                              {k.short} · {f?.accounts ?? 0} account{f?.accounts === 1 ? "" : "s"} {byChannel ? "▴" : "▾"}
                            </button>
                          ) : KIND[r.kind].ads && !hasAds ? (
                            <small className="pg-warn">
                              Counted from ads, but {pod.name} has no ad brand: its leads come from its channels.
                              {canEdit && <> <button type="button" className="pg-fix" onClick={() => patch(i, { kind: "count" })}>Type them in instead</button></>}
                            </small>
                          ) : (
                            <small title={KIND[r.kind].ads && adsTeams.length ? `${k.short}: ${adsTeams.map((c) => c.name).join(", ")}` : undefined}>
                              {/* the kind, when the goal's own name doesn't already say it */}
                              {!typed && r.name.trim().toLowerCase() !== k.label.replace(" (ads)", "").toLowerCase() ? `${k.label.replace(" (ads)", "")} · ` : ""}{source(r)}
                            </small>
                          )}
                        </span>
                        <span className="c lg-cell">
                          {canEdit
                            ? <input className="lg-in" type="number" min={0} step="any" value={r.target} placeholder="—" aria-label={`${r.name} target`} onChange={(e) => patch(i, { target: e.target.value })} />
                            : <b className="lg-num">{r.target ? k.fmt(Number(r.target)) : "—"}</b>}
                          <small>{k.rate ? (k.lower ? "or less, each review" : "or more, each review") : s.value > 0 && s.target > 0 ? `worth ${inr(s.target * s.value)}` : "this month"}</small>
                        </span>
                        {typed ? (
                          <span className="c lg-cell">
                            {canEdit
                              ? <span className="lg-money"><i aria-hidden="true">₹</i><input className="lg-in" type="number" min={0} value={r.value} placeholder="—" aria-label={`What one ${r.name} is worth, in ₹`} onChange={(e) => patch(i, { value: e.target.value })} /></span>
                              : <b className="lg-num">{s.value > 0 ? inr(s.value) : "—"}</b>}
                            <small className={s.value > 0 && (s.month ?? 0) > 0 ? "met" : ""}>{s.value > 0 ? `${inr((s.month ?? 0) * s.value)} made` : "₹ for one"}</small>
                          </span>
                        ) : <span />}
                        {typed ? (
                          <>
                            <span className="c lg-cell">
                              {canType
                                ? <input className="lg-in" type="number" min={0} step="any" value={r.r1} placeholder="—" aria-label={`${r.name} at Review 1`} onChange={(e) => patch(i, { r1: e.target.value })} />
                                : <b className="lg-num">{num(r.r1) != null ? n0(num(r.r1)!) : "—"}</b>}
                              <small className={num(r.r1) != null && (num(r.r1) ?? 0) >= s.r1t && s.r1t > 0 ? "met" : ""}>of {n0(s.r1t)}</small>
                            </span>
                            <span className="c lg-cell">
                              {canType
                                ? <input className="lg-in" type="number" min={0} step="any" value={r.r2} placeholder="—" aria-label={`${r.name} at Review 2`} onChange={(e) => patch(i, { r2: e.target.value })} />
                                : <b className="lg-num">{num(r.r2) != null ? n0(num(r.r2)!) : "—"}</b>}
                              <small className={num(r.r2) != null && (num(r.r2) ?? 0) >= s.r2t && s.r2t > 0 ? "met" : ""}>of {n0(s.r2t)}</small>
                            </span>
                          </>
                        ) : (
                          <>
                            <span className="c lg-auto"><b>{elapsed === 0 ? "—" : fmtA(r, s.a1)}</b><small>{k.rate ? (k.lower ? `aim ${k.fmt(s.r1t)} or less` : `aim ${k.fmt(s.r1t)}`) : `of ${k.fmt(s.r1t)}`}{!r1Over && elapsed > 0 ? " · so far" : ""}</small></span>
                            <span className="c lg-auto"><b>{r1Over ? fmtA(r, s.a2) : "—"}</b><small>{k.rate ? (k.lower ? `aim ${k.fmt(s.r2t)} or less` : `aim ${k.fmt(s.r2t)}`) : `of ${k.fmt(s.r2t)}`}{r1Over && !r2Over ? " · so far" : ""}</small></span>
                          </>
                        )}
                        <span className="c lg-auto">
                          <b>{elapsed === 0 ? "—" : fmtA(r, s.month)}</b>
                          <small>{s.pct != null ? `${Math.floor(Math.max(0, s.pct) * 100)}%` : "—"}{fol && f ? ` · ${n0(f.now)} in all` : ""}</small>
                        </span>
                        <span className="r lg-st">
                          <em className={"gs-need " + s.cls}>{s.text}</em>
                          {canEdit && <button type="button" className="lg-x" aria-label={`Remove ${r.name}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}>{IC.x}</button>}
                        </span>
                      </div>
                      {fol && byChannel && (
                        <div className="lg-chans">
                          {!f || f.list.length === 0
                            ? <span className="lg-chans-none">{organic.length ? "None of this pod's channels has a connected account yet — connect them under Settings › Connected apps." : "This pod has no channels — add them on the Pods page."}</span>
                            : f.list.map((c) => (
                              <div key={c.id} className="gs-row lg-r lg-chanrow">
                                <span className="lg-name"><b>{c.brand ?? "—"}</b><small>{PLATFORM[c.provider] ?? c.provider} · {c.name}</small></span>
                                <span className="c lg-auto"><b>{n0(c.now)}</b><small>in all</small></span>
                                <span />
                                <span className="c lg-auto"><b>{elapsed === 0 ? "—" : plus(c.r1)}</b><small>Review 1</small></span>
                                <span className="c lg-auto"><b>{r1Over ? plus(c.r2) : "—"}</b><small>Review 2</small></span>
                                <span className="c lg-auto"><b>{elapsed === 0 ? "—" : plus(c.month)}</b><small>this month</small></span>
                                <span className="r lg-st"><em className="gs-need">{f.month > 0 && c.month > 0 ? `${Math.round((c.month / f.month) * 100)}% of the new` : ""}</em></span>
                              </div>
                            ))}
                        </div>
                      )}
                    </Fragment>
                  );
                })}
                {rev && (
                  <div className="gs-row lg-r lg-rev">
                    <span className="lg-name"><b>Revenue</b><small title={rev.names}>{rev.names} · count × value</small></span>
                    <span className="c lg-auto"><b>{inr(rev.target)}</b><small>this month</small></span>
                    <span />
                    <span className="c lg-auto"><b>{inr(rev.a1)}</b><small>of {inr(rev.r1t)}</small></span>
                    <span className="c lg-auto"><b>{inr(rev.a2)}</b><small>of {inr(rev.r2t)}</small></span>
                    <span className="c lg-auto"><b>{inr(rev.month)}</b><small>{rev.pct != null ? `${Math.floor(rev.pct * 100)}%` : "—"}</small></span>
                    <span className="r lg-st">{canEdit && <i className="lg-xgap" />}</span>
                  </div>
                )}
                {canEdit && (
                  <div className="gs-row lg-r lg-add">
                    <span className="lg-name"><input className="lg-in name" value={newName} placeholder="Add a pod goal" aria-label="New pod goal" onChange={(e) => setNewName(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Enter") add(); }} /></span>
                    <input className="lg-in" type="number" min={0} step="any" value={newTarget} placeholder="Target" aria-label="New pod goal target" onChange={(e) => setNewTarget(e.target.value)} />
                    {newKind === "count"
                      ? <span className="lg-money"><i aria-hidden="true">₹</i><input className="lg-in" type="number" min={0} value={newValue} placeholder="Value" aria-label="What one is worth, in ₹" onChange={(e) => setNewValue(e.target.value)} /></span>
                      : <span />}
                    {/* how it's counted: across Review 1, Review 2 and Month, so its words fit */}
                    <select className="lg-in lg-kind" value={newKind} aria-label="Counted how" onChange={(e) => setNewKind(e.target.value as PodGoalKind)}>
                      {KIND_ORDER.map((k) => <option key={k} value={k} disabled={!!KIND[k].ads && !hasAds}>{KIND[k].label}{KIND[k].ads && !hasAds ? " · needs an ad brand" : ""}</option>)}
                    </select>
                    <span className="r"><button type="button" className="gl-btn sm" disabled={!newName.trim()} onClick={() => add()}>{IC.plus}Add</button></span>
                  </div>
                )}
                {canEdit && missing.length > 0 && (
                  <div className="lg-sugg"><small>Quick add</small>{missing.map(([n, k]) => (
                    <button key={n} type="button" className="gl-btn sm" onClick={() => add(n, k, "", "")}>{IC.plus}{n}</button>
                  ))}</div>
                )}
              </div>
            </div>
            <p className="gs-hint">
              Followers fills itself from the pod's own channels. Leads and Conversions from the pod's channels (organic) are typed in: the pod
              lead types in what the pod reached at each Tactical meeting (Review 1's target is half the month's, Review 2 the rest), and Value
              each adds up its revenue. An Ads pod's goals — hook and hold rate, impressions, ad leads, cost per lead, ROAS — come from its ad
              brands, counted as Ads performance counts them for the same days. A rate (cost per lead, ROAS,
              hook, hold) is a level to reach each review. These are the pod's results; they don't change anyone's task score.
            </p>
          </section>

          <section className="gl-card">
            <div className="lg-teamhead">
              <b>{pod.name}'s people</b><span>their own goals, as Team goals counts them</span>
              <span className="gl-grow" />
              <div className="gl-seg" role="group" aria-label="Review">
                {(["h1", "h2"] as const).map((h) => <button key={h} type="button" className={half === h ? "on" : ""} aria-pressed={half === h} onClick={() => setHalf(h)}>{halfLabel(h)}</button>)}
              </div>
            </div>
            {team.length === 0 ? <div className="gl-empty">No one in {pod.name} has goals for {monthName(month)} yet — set them in Set goals.</div> : (
              <div className="lg-team">
                {team.map((m) => {
                  const h = m[half];
                  const cls = bandOf(h.pct);
                  return (
                    <div key={m.editorId} className="lg-member">
                      {m.imageUrl ? <img className="gl-ava sm" src={m.imageUrl} alt="" /> : <span className="gl-ava sm" style={{ background: gradFor(m.name) }}>{initials(m.name)}</span>}
                      <span className="lg-mname"><b>{m.name}<PositionMark designation={m.designation} />{pod.leadIds.includes(m.editorId) && <i className="pg-lead">Pod lead</i>}</b><small>{h.target ? `${n0(h.done)} of ${n0(h.target)} jobs · ${h.missed ? `${h.missed} to discuss` : "all met"}` : "No goals this review"}</small></span>
                      <span className="lg-bar"><i className={cls} style={{ width: `${Math.min(100, (h.pct ?? 0) * 100)}%` }} /></span>
                      <b className={"lg-pct " + cls}>{h.pct != null ? `${Math.round(h.pct * 100)}%` : "—"}</b>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="gl-card">
            <div className="lg-teamhead"><b>Its channels' brand goals</b><span>jobs done of what each channel needs this month (Brand goals)</span></div>
            {planned.length === 0 ? <div className="gl-empty">None of {pod.name}'s channels has brand goals for {monthName(month)}.</div> : (
              <div className="lg-team">
                {planned.map((c) => {
                  const pct = c.need ? c.done / c.need : null;
                  const cls = bandOf(pct);
                  return (
                    <div key={c.key} className="lg-member">
                      <span className="gl-ava sm pg-sq" style={{ background: pod.color }}>{initials(c.name)}</span>
                      <span className="lg-mname"><b>{c.name}{c.kind === "ads" && <i className="pg-lead">Ads</i>}</b><small>{n0(c.done)} of {n0(c.need)} jobs done</small></span>
                      <span className="lg-bar"><i className={cls} style={{ width: `${Math.min(100, (pct ?? 0) * 100)}%` }} /></span>
                      <b className={"lg-pct " + cls}>{pct != null ? `${Math.floor(pct * 100)}%` : "—"}</b>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {(canEdit || canType) && (
            <section className="gl-card gs-sum">
              <span className="gs-num"><b className="ac">{rows.length}</b><span>Pod goals</span></span>
              <span className="gs-num"><b>{onTrack}</b><span>On track</span></span>
              <span className="gs-num"><b>{team.filter((m) => (m[half].pct ?? 1) < 0.8).length}</b><span>To discuss</span></span>
              <span className="gb-say">{halfLabel(half)}: {team.filter((m) => (m[half].pct ?? 1) < 0.8).length ? "people under 80% are listed first, to talk through at the meeting." : "everyone is at 80% or more."}</span>
              <span className="gs-acts">
                {dirty && <button type="button" className="gl-btn" disabled={busy} onClick={() => setDrafts((d) => { const n = { ...d }; delete n[pod.id]; return n; })}>Discard</button>}
                <button type="button" className="gl-btn pri" disabled={!dirty || busy} onClick={save} title={!dirty ? "No changes" : undefined}>
                  {IC.check}{busy ? "Saving…" : canEdit ? `Save ${pod.name}'s goals` : "Save the numbers"}
                </button>
              </span>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
