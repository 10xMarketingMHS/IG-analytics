import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { useEditors } from "@/lib/use-editors";
import { useIsSuper, useOrg } from "@/lib/use-org";
import { useChat } from "@/lib/chat";
import { onTasksChanged } from "@/lib/task-events";
import { monthName, periodBounds } from "@/lib/goal-periods";
import { makeReport, type PerfAll, type PodsMonth, type Report, type Review, type Suggestion } from "@/lib/tactical-report";
import { buildTacticalDeck, deckFileName, type DeckPres, type PodArt } from "@/lib/tactical-deck";
import { artFor } from "@/lib/pod-art";
import { DeckRecorder, type RecordedSlide } from "@/lib/deck-recorder";
import { effortTypes, makeMgmt, mgmtFileName, type EffortChoice, type LeadGoalsResp, type Mgmt, type ReportPlan } from "@/lib/management-report";
import { EffortChooser } from "@/pages/report-effort";
import { buildManagementDeck } from "@/lib/management-deck";
import { DeckPresenter } from "@/components/deck-present";
import { SlideView } from "@/components/deck-view";
import "./pipeline.css";
import "./knowledge.css";
import "./report.css";

// Report (Team › Report): the tactical meeting deck for each review, made from
// Echo's own numbers — Review 1 (the 1st–15th) and Review 2 (the 16th–end), as
// Goals › Team goals scores them (lib/tactical-report.ts), with each person's
// deviation form (Problem / Solution / Action plan, written on Goals). Present
// shows the deck inside Echo (components/deck-present.tsx), live: it re-reads the
// numbers when tasks change or someone saves their deviation form, and every two
// minutes. Download PPT builds the same deck as a .pptx (lib/tactical-deck.ts).
// Two decks: Tactical (the review meeting) and Management (lib/management-deck.ts:
// Media House's effort and result goals, and everyone's results).
// Neither is made until everyone who missed a goal in that review has written their
// deviation form: the card names who still owes one, and Ask them sends them to write it.
// The Super Admin alone may Proceed anyway (to see the deck now); the missing pages say so.
// ?month=YYYY-MM picks the month, &deck=mgmt the Management deck; &present=h1|h2&slide=N
// opens a deck on a slide. The Admins' page.

const thisMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};
const todayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const pct = (x: number) => `${Math.round(x * 100)}%`;
const tone = (x: number) => (x >= 0.8 ? "good" : x >= 0.5 ? "warn" : "bad");

// the month, and the months before it that had pods (for the best pod's streak), the latest first
type Past = { month: string; perf: PerfAll; pods: PodsMonth };
// a review's deviation forms (GET /strategy-suggestions): who wrote, who still owes theirs
export type Owing = { id: string; name: string; imageUrl?: string | null; missedGoals: number; written: number; pending: number; ask: { askedAt: string; endsAt: string; active: boolean } | null;
  // a Team Lead whose key results are short: the reviews they owe on Goals › Lead goals
  plans?: { needed: number; written: number; names: string[] } };
type Forms = { list: Suggestion[] | null; missing: Owing[] | null; canAsk: boolean };
type Loaded = {
  month: string; perf: PerfAll; sug: Record<Review, Forms | null>; pods: PodsMonth; past: Past[];
  leadGoals: LeadGoalsResp; plans: ReportPlan[] | null;
};
type DeckKind = "tactical" | "mgmt";

const prevMonth = (m: string) => {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(y, mo - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};
const getPods = (m: string) => api<PodsMonth>(`/pods?month=${m}`).catch(() => null);
// up to three months back, while there were pods
async function loadPast(month: string): Promise<Past[]> {
  const out: Past[] = [];
  let m = month;
  for (let i = 0; i < 3; i++) {
    m = prevMonth(m);
    const pods = await getPods(m);
    if (!pods?.structure?.pods?.length) break;
    const perf = await api<PerfAll>(`/goals/performance-all?month=${m}-01`).catch(() => null);
    if (!perf) break;
    out.push({ month: m, perf, pods });
  }
  return out;
}

// The best pod's picture: its own (Pods › Decorate), else the illustration nearest its colour (lib/pod-art.ts)
const loadImage = (src: string) => new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
// for the .pptx: a JPEG PowerPoint can always show
async function asJpeg(src: string): Promise<string> {
  const img = await loadImage(src);
  const k = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement("canvas");
  c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
  c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.88).replace(/^data:/, "");
}

export function ReportPage() {
  const { editors } = useEditors();
  const { org } = useOrg();
  const [params, setParams] = useSearchParams();
  const [months, setMonths] = useState<string[] | null>(null);
  const month = /^\d{4}-\d{2}$/.test(params.get("month") ?? "") ? (params.get("month") as string) : thisMonth();
  const deckKind: DeckKind = params.get("deck") === "mgmt" ? "mgmt" : "tactical";
  const asked = (["h1", "h2"] as const).find((h) => h === params.get("present")) ?? null;
  const slideAt = Math.max(0, Number(params.get("slide") ?? 1) - 1 || 0);
  const setQuery = useCallback((patch: Record<string, string | null>) => {
    setParams((p) => {
      const q = new URLSearchParams(p);
      for (const [k, v] of Object.entries(patch)) (v == null ? q.delete(k) : q.set(k, v));
      return q;
    }, { replace: true });
  }, [setParams]);
  const [data, setData] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [making, setMaking] = useState<Review | null>(null);
  const [readAt, setReadAt] = useState<Date | null>(null);
  const [reading, setReading] = useState(false);

  useEffect(() => {
    api<{ months: string[] }>("/goals/months").then((r) => setMonths(r.months)).catch(() => setMonths([]));
  }, []);
  // the Management deck's chosen effort rows (the team's; none: every type)
  const [effort, setEffort] = useState<EffortChoice>(null);
  useEffect(() => {
    api<{ effortRows: EffortChoice }>("/report/settings").then((r) => setEffort(r.effortRows)).catch(() => {});
  }, []);
  // the month's numbers; a re-read keeps what's shown until the new numbers are in
  const seq = useRef(0);
  const load = useCallback(() => {
    const n = ++seq.current;
    setReading(true);
    const sug = (h: Review) => api<{ list: Suggestion[] | null; missing: Owing[] | null; canAsk?: boolean }>(`/strategy-suggestions?review=${month}-${h}`)
      .then((r): Forms => ({ list: r.list ?? [], missing: r.missing ?? null, canAsk: !!r.canAsk })).catch(() => null);
    Promise.all([
      api<PerfAll>(`/goals/performance-all?month=${month}-01`), sug("h1"), sug("h2"), getPods(month), loadPast(month),
      api<LeadGoalsResp>(`/lead-goals?month=${month}-01`).catch(() => null),
      api<{ plans: ReportPlan[] }>(`/report/plans?month=${month}`).then((r) => r.plans ?? []).catch(() => null),
    ])
      .then(([perf, h1, h2, pods, past, leadGoals, plans]) => {
        if (n === seq.current) { setData({ month, perf, sug: { h1, h2 }, pods, past, leadGoals, plans }); setFailed(false); setReadAt(new Date()); }
      })
      .catch(() => { if (n === seq.current) setFailed(true); })
      .finally(() => { if (n === seq.current) setReading(false); });
  }, [month]);
  useEffect(() => { load(); }, [load]);
  // live: tasks approved or changed anywhere, a deviation form saved, the stream back after a drop
  // (a burst of changes reads once), and every two minutes while a deck is open
  const soon = useRef<number | null>(null);
  const later = useCallback(() => {
    if (soon.current) window.clearTimeout(soon.current);
    soon.current = window.setTimeout(() => { soon.current = null; load(); }, 1200);
  }, [load]);
  useEffect(() => () => { if (soon.current) window.clearTimeout(soon.current); }, []);
  useEffect(() => onTasksChanged(later), [later]);
  const { subscribe } = useChat();
  useEffect(() => subscribe((e) => { if (e.type === "tactical-update" || e.type === "resync") later(); }), [subscribe, later]);
  useEffect(() => {
    if (!asked) return;
    const t = window.setInterval(() => { if (document.visibilityState === "visible") load(); }, 120_000);
    return () => window.clearInterval(t);
  }, [asked, load]);

  const choices = useMemo(() => [...new Set([thisMonth(), ...(months ?? [])])].sort().reverse(), [months]);
  const ready = !!data && data.month === month && !!editors;
  const reports = useMemo(() => {
    if (!ready || !data) return null;
    const ed = editors ?? [], orgName = org?.name ?? "Echo";
    // every review from this month's second back, with its pods: the best pod of each, for the streak
    const seqs = [
      { m: month, h: "h2" as Review, perf: data.perf, pods: data.pods }, { m: month, h: "h1" as Review, perf: data.perf, pods: data.pods },
      ...data.past.flatMap((x) => [{ m: x.month, h: "h2" as Review, perf: x.perf, pods: x.pods }, { m: x.month, h: "h1" as Review, perf: x.perf, pods: x.pods }]),
    ];
    const bestOf = (i: number) => {
      const x = seqs[i];
      return makeReport({ org: orgName, month: x.m, review: x.h, perf: x.perf, editors: ed, suggestions: null, pods: x.pods }).best?.pod.name ?? null;
    };
    const one = (review: Review) => {
      const at = review === "h2" ? 0 : 1;
      const earlier = seqs.slice(at + 1).map((_, j) => bestOf(at + 1 + j));
      return makeReport({ org: orgName, month, review, perf: data.perf, editors: ed, suggestions: data.sug[review]?.list ?? null, pods: data.pods, earlier });
    };
    return { h1: one("h1"), h2: one("h2") } as Record<Review, Report>;
  }, [ready, data, editors, org?.name, month]);
  // each review's best-pod picture: where to show it from, and its shape
  const [art, setArt] = useState<Partial<Record<Review, { src: string; ratio: number } | null>>>({});
  useEffect(() => {
    if (!reports) return;
    let live = true;
    for (const h of ["h1", "h2"] as Review[]) {
      const pod = reports[h].best?.pod;
      if (!pod) { setArt((a) => ({ ...a, [h]: null })); continue; }
      const src = pod.pic
        ? api<{ picture: string }>(`/pods/${pod.id}/picture?v=${pod.pic}`).then((r) => r.picture).catch(() => artFor(pod.color))
        : Promise.resolve(artFor(pod.color));
      src.then(async (s) => {
        const img = await loadImage(s);
        if (live) setArt((a) => (a[h]?.src === s ? a : { ...a, [h]: { src: s, ratio: img.naturalWidth / img.naturalHeight } }));
      }).catch(() => { if (live) setArt((a) => ({ ...a, [h]: null })); });
    }
    return () => { live = false; };
  }, [reports]);
  // the management deck of each review
  const mgmt = useMemo(() => {
    if (!ready || !data) return null;
    const one = (review: Review) => makeMgmt({ org: org?.name ?? "Echo", month, review, perf: data.perf, editors: editors ?? [], leadGoals: data.leadGoals, plans: data.plans, forms: { h1: data.sug.h1?.list ?? null, h2: data.sug.h2?.list ?? null }, effort });
    return { h1: one("h1"), h2: one("h2") } as Record<Review, Mgmt>;
  }, [ready, data, editors, org?.name, month, effort]);
  const types = useMemo(() => (data?.month === month ? effortTypes(data.perf) : []), [data, month]);
  // each review's slides, drawn by the same code as the .pptx
  const slides = useMemo(() => {
    if (deckKind === "mgmt") {
      if (!mgmt) return null;
      const draw = (h: Review) => (buildManagementDeck(DeckRecorder, mgmt[h]) as DeckRecorder).slides;
      return { h1: draw("h1"), h2: draw("h2") };
    }
    if (!reports) return null;
    const draw = (h: Review) => (buildTacticalDeck(DeckRecorder, reports[h], art[h] ? { data: art[h]!.src, ratio: art[h]!.ratio } : null) as DeckRecorder).slides;
    return { h1: draw("h1"), h2: draw("h2") };
  }, [deckKind, reports, mgmt, art]);
  const fileName = (h: Review) => (deckKind === "mgmt" ? (mgmt ? mgmtFileName(mgmt[h]) : "") : reports ? deckFileName(reports[h]) : "");

  // who still owes their review, per review: the deck waits for them — everyone who missed a
  // goal (their deviation form), and each Team Lead with a key result short of its target
  // (an action plan for each, on Goals › Lead goals)
  // (the server's list, GET /strategy-suggestions: the same as Ideas & Strategy › Review shows)
  const owing = (h: Review): Owing[] | null => (data?.month === month ? data.sug[h]?.missing ?? null : null);
  // the Super Admin may go ahead without them, review by review (for this visit only)
  const isSuper = useIsSuper();
  const [forced, setForced] = useState<Partial<Record<Review, boolean>>>({});
  const blocked = (h: Review) => (owing(h)?.length ?? 0) > 0 && !(isSuper && forced[h]);
  const presenting = asked && !blocked(asked) ? asked : null;
  const [asking, setAsking] = useState<Review | null>(null);
  async function askThem(h: Review) {
    setAsking(h);
    try {
      const r = await api<{ asked: string[]; alreadyAsked: number }>("/strategy-review-asks", { method: "POST", body: JSON.stringify({ review: `${month}-${h}` }) });
      toast.success(r.asked.length
        ? `Asked ${r.asked.length === 1 ? r.asked[0] : `${r.asked.length} people`} to write their deviation form now. Their screen opens it, for an hour.`
        : "They've all been asked already — their hour is still running.");
      load();
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : "Couldn't ask them. Try again.");
    } finally {
      setAsking(null);
    }
  }

  async function download(review: Review) {
    if (blocked(review)) return;
    setMaking(review);
    try {
      const { default: PptxGenJS } = await import("pptxgenjs");
      const Ctor = PptxGenJS as unknown as new () => DeckPres;
      if (deckKind === "mgmt") {
        if (!mgmt) return;
        const deck = buildManagementDeck(Ctor, mgmt[review]) as unknown as InstanceType<typeof PptxGenJS>;
        await deck.writeFile({ fileName: mgmtFileName(mgmt[review]), compression: true });
      } else {
        if (!reports) return;
        const a = art[review];
        const pptArt: PodArt | null = a ? await asJpeg(a.src).then((d) => ({ data: d, ratio: a.ratio })).catch(() => null) : null;
        const deck = buildTacticalDeck(Ctor, reports[review], pptArt) as unknown as InstanceType<typeof PptxGenJS>;
        await deck.writeFile({ fileName: deckFileName(reports[review]), compression: true });
      }
    } catch {
      toast.error("Couldn't make the deck. Try again.");
    } finally {
      setMaking(null);
    }
  }

  return (
    <section className="screen pp kh rp">
      <div className="pp-top">
        <div className="pp-title">
          <h1>Tactical meeting report</h1>
          <span>The review deck for each half of the month, made from Echo’s own goals, tasks and deviation forms</span>
        </div>
        <span className="pp-grow" />
        <div className="rp-decks" role="tablist" aria-label="Deck">
          <button type="button" role="tab" aria-selected={deckKind === "tactical"} className={deckKind === "tactical" ? "on" : ""} onClick={() => setQuery({ deck: null, present: null, slide: null })}>Tactical meeting</button>
          <button type="button" role="tab" aria-selected={deckKind === "mgmt"} className={deckKind === "mgmt" ? "on" : ""} onClick={() => setQuery({ deck: "mgmt", present: null, slide: null })}>Management</button>
        </div>
        <select className="kh-in rp-month" value={month} onChange={(e) => setQuery({ month: e.target.value, present: null, slide: null })} aria-label="Month">
          {choices.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
        </select>
      </div>

      {failed ? (
        <div className="pp-card kh-empty">Couldn’t load {monthName(month)}’s goals. Try again in a moment.</div>
      ) : (
        <div className="rp-reviews">
          {(["h1", "h2"] as Review[]).map((h) => (
            <ReviewCard key={h} month={month} review={h} report={reports?.[h] ?? null} written={data?.month === month ? data.sug[h]?.list : undefined}
              owing={owing(h)} canAsk={!!data?.sug[h]?.canAsk} asking={asking === h} onAsk={() => askThem(h)}
              canForce={isSuper} forced={!!forced[h]} onForce={(on) => setForced((f) => ({ ...f, [h]: on }))}
              cover={slides?.[h]?.[0] ?? null} fileName={fileName(h)} deckKind={deckKind}
              making={making === h} busy={!!making} onDownload={() => download(h)}
              onPresent={() => setQuery({ month, present: h, slide: "1" })} />
          ))}
        </div>
      )}

      {deckKind === "mgmt" && data?.month === month && <EffortChooser types={types} saved={effort} onSaved={setEffort} />}

      {deckKind === "mgmt" ? (
      <div className="pp-card rp-inside">
        <b>What’s in the Management deck</b>
        <ol>
          <li><span>Cover</span>Tactical meeting and the review’s dates</li>
          <li><span>Effort &amp; result goals</span>Media House at a glance: effort, results and everyone’s average</li>
          <li><span>Media House effort goals</span>Each content type across the team — target, actual, efficiency, action plan and date — for the half (and the full month in Review 2)</li>
          <li><span>Media House result goals</span>The Lead goals’ key results (followers from the connected accounts), with the same columns</li>
          <li><span>Individual results</span>Each person’s goals, target, actual and efficiency with their overall — both halves in Review 2</li>
          <li><span>Thank you</span></li>
        </ol>
        <p className="pp-faint">Effort goals’ action plans are what each editor wrote in their deviation form for that content type, by name. Result goals’ action plans and dates are the Team Leads’, written for each review on <Link to="/goals-board?tab=lead">Goals › Lead goals</Link>. Actual counts the team goal credit and company task hours that filled missed goals, as the goal card does.</p>
      </div>
      ) : (
      <div className="pp-card rp-inside">
        <b>What’s in the deck</b>
        <ol>
          <li><span>Cover</span>Team achievement: the adjusted goal card, and before hours were added</li>
          <li><span>Team overview</span>Everyone’s adjusted goal card, on track, behind or critical</li>
          <li><span>Where the gaps are</span>Each goal type across the team, weakest first</li>
          <li><span>Who delivered what</span>Each type’s team target and everyone’s part of it</li>
          <li><span>How we run each review</span>Problem, solution, action plan</li>
          <li><span>Each person</span>Their goal card → adjusted goal card, team goal and company tasks, the hours check — then their deviation detail</li>
          <li><span>Best pod</span>The review’s best pod, its streak (reviews in a row as the best), its people and the other pods — with the pod’s picture</li>
        </ol>
        <p className="pp-faint">Numbers are the same as Goals › Team goals for the review. Deviation forms are what each person wrote on Goals after the review; <Link to="/strategy">Ideas &amp; Strategy</Link> shows who hasn’t yet.</p>
      </div>
      )}

      {presenting && slides && reports && (
        <DeckPresenter
          slides={slides[presenting]} title={fileName(presenting).replace(/\.pptx$/, "")}
          index={slideAt} onIndex={(i) => setQuery({ slide: String(i + 1) })}
          onClose={() => setQuery({ present: null, slide: null })}
          onDownload={() => download(presenting)} downloading={making === presenting}
          live={{ at: readAt, busy: reading, running: !!reports[presenting].through }} />
      )}
    </section>
  );
}

function ReviewCard({ month, review, report, written, owing, canAsk, asking, onAsk, canForce, forced, onForce, cover, fileName, deckKind, making, busy, onDownload, onPresent }: {
  month: string; review: Review; report: Report | null; written: Suggestion[] | null | undefined;
  owing: Owing[] | null; canAsk: boolean; asking: boolean; onAsk: () => void;
  canForce: boolean; forced: boolean; onForce: (on: boolean) => void;
  cover: RecordedSlide | null; fileName: string; deckKind: DeckKind;
  making: boolean; busy: boolean; onDownload: () => void; onPresent: () => void;
}) {
  const missing = (owing?.length ?? 0) > 0;
  // waiting: held for the forms — unless the Super Admin went ahead
  const waiting = missing && !(canForce && forced);
  // the cover as wide as the card allows
  const coverRef = useRef<HTMLDivElement>(null);
  const [coverW, setCoverW] = useState(260);
  useLayoutEffect(() => {
    const el = coverRef.current;
    if (!el) return;
    const fit = () => setCoverW(Math.max(160, Math.min(300, el.clientWidth - 2)));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const [start, end] = periodBounds(month, review);
  const today = todayKey();
  const notYet = today < start;
  const running = !notYet && today <= end;
  const label = review === "h1" ? "Review 1" : "Review 2";
  const range = `${Number(start.slice(8))}–${Number(end.slice(8))} ${monthName(month, "short")}`;
  const owe = report ? report.people.filter((p) => p.missed > 0) : [];
  const done = owe.filter((p) => p.deviation.filter((d) => !Number.isNaN(d.target)).every((d) => d.problem && d.solution && d.actionPlan)).length;
  return (
    <section className={"pp-card rp-review" + (notYet ? " off" : "")}>
      <div className="rp-rhead">
        <span className="rp-kicker">{label}</span>
        <b>{range}</b>
        {running && <span className="rp-tag run">Running</span>}
        {notYet && <span className="rp-tag">Starts {Number(start.slice(8))} {monthName(month, "short")}</span>}
      </div>
      {!report ? (
        <div className="rp-skel" aria-label="Loading"><i /><i /><i /></div>
      ) : notYet ? (
        <p className="pp-faint rp-note">This review hasn’t started yet. Its deck can be made from {Number(start.slice(8))} {monthName(month, "short")}.</p>
      ) : !report.people.length ? (
        <p className="pp-faint rp-note">No goals were set for {range}. <Link to="/goals-board?tab=set">Set them on Goals</Link>.</p>
      ) : (
        <>
          <div className="rp-big">
            <b className={tone(report.teamAdjusted)}>{pct(report.teamAdjusted)}</b>
            <span>Team adjusted goal card<em>before hours added: {pct(report.teamBefore)}</em></span>
          </div>
          <div className="rp-stats">
            <span><b>{report.people.length}</b>people</span>
            <span><b className={report.missed ? "bad" : "good"}>{report.missed}</b>of {report.goals} goals not achieved</span>
            <span><b className="good">{report.onTrack}</b>on track (80%+)</span>
          </div>
          <div className="rp-forms">
            {written === null
              ? <span className="pp-faint">Deviation forms couldn’t be read, so their pages show “Not written yet”.</span>
              : owe.length
                ? <><span className="rp-meter"><i style={{ width: `${(done / owe.length) * 100}%` }} /></span><span><b>{done} of {owe.length}</b> deviation forms written</span></>
                : <span className="good">Every goal achieved — no deviation pages</span>}
          </div>
          {running && <p className="pp-faint rp-note">Still running: the deck counts approved tasks up to today.</p>}
          {missing && (
            <div className={"rp-wait" + (waiting ? "" : " forced")} role="status">
              <div className="rp-waithd">
                {waiting ? (
                  <>
                    <b>The deck waits for {owing!.length === 1 ? "1 person's review" : `${owing!.length} people's reviews`}</b>
                    <span>Everyone who missed a goal writes their deviation form first (Goals › Team goals); a Team Lead writes an action plan for each key result short of target (Goals › Lead goals). Each name shows written of missed.</span>
                  </>
                ) : (
                  <>
                    <b>Super Admin preview · {owing!.length === 1 ? "1 review" : `${owing!.length} reviews`} still missing</b>
                    <span>You went ahead without them: their deviation pages say “Not written yet” and a missing action plan shows “—”. Everyone else still waits for them.</span>
                  </>
                )}
              </div>
              <ul>
                {owing!.map((p) => {
                  const until = p.ask?.active ? new Date(p.ask.endsAt).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true }) : null;
                  return (
                    <li key={p.id}>
                      <span className="rp-face">{p.imageUrl ? <img src={p.imageUrl} alt="" /> : p.name.charAt(0).toUpperCase()}</span>
                      <b>{p.name}</b>
                      {p.missedGoals > 0 && <em title="Deviation form: goals written of goals missed">{p.written}/{p.missedGoals}</em>}
                      {p.plans && <i className="lead" title={`Problem, solution and action plan for ${p.plans.names.join(", ")} — on Goals › Lead goals`}>Team Lead · {p.plans.written}/{p.plans.needed}</i>}
                      {until ? <i className="on" title={`Asked — they can write it till ${until}`}>· asked</i> : p.ask ? <i title="Asked earlier; their hour has passed">· asked before</i> : null}
                    </li>
                  );
                })}
              </ul>
              <div className="rp-waitacts">
                {canAsk && (
                  <button type="button" className="kh-btn sm" disabled={asking} onClick={onAsk} title="Opens Goals on their screen to write it, for an hour">
                    {asking ? "Asking…" : owing!.every((p) => p.ask?.active) ? "Ask again" : "Ask them to write now"}
                  </button>
                )}
                {canForce && (forced
                  ? <button type="button" className="kh-btn sm" onClick={() => onForce(false)}>Wait for them again</button>
                  : <button type="button" className="kh-btn sm rp-force" onClick={() => onForce(true)} title="Super Admin only: open the deck now, without the missing forms">Proceed anyway</button>)}
              </div>
            </div>
          )}
        </>
      )}
      <div ref={coverRef} className="rp-coverwrap">
        {report && !notYet && report.people.length > 0 && cover && !waiting && (
          <button type="button" className="rp-cover" onClick={onPresent} title="Present it in Echo">
            <SlideView slide={cover} width={coverW} />
            <span className="rp-play" aria-hidden="true">▶</span>
          </button>
        )}
      </div>
      <div className="rp-foot">
        <button type="button" className="kh-btn pri" disabled={!report || notYet || !report.people.length || waiting} onClick={onPresent}
          title={waiting ? "Waits for every deviation form" : undefined}>Present</button>
        <button type="button" className="kh-btn" disabled={!report || notYet || !report.people.length || busy || waiting} onClick={onDownload}
          title={waiting ? "Waits for every deviation form" : undefined}>
          {making ? "Making the deck…" : "Download PPT"}
        </button>
        {!waiting && report && !notYet && report.people.length > 0 && <span className="pp-faint" title={fileName}>{deckKind === "mgmt" ? "Management deck" : "Tactical deck"}</span>}
      </div>
    </section>
  );
}
