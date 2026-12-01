import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { useEditors } from "@/lib/use-editors";
import { gradFor } from "@/lib/editor-visuals";
import { goalPointsTotal } from "@/lib/goal-points";
import { countsInTaskScore } from "@/lib/task-points";
import { byPosition } from "@/lib/home-role";
import { useContentFormats } from "@/lib/use-content-formats";
import { groupTypes, isHeading, kindsWord, useFolds } from "@/lib/type-groups";
import { monthName } from "@/lib/goal-periods";
import { fmtHours } from "@/pages/settings-ui";
import { giveWords } from "@/pages/goals-brand";
import type { Editor } from "@/lib/types";
import { PositionMark } from "@/components/position-mark";

// Goals › Set goals (Pulse Redesign v5) — for admins and the edit_goals grant:
// each editor's monthly goals, one job count per task type, checked against the
// hours they have that month. Only the job counts are set here. Hours per job
// is each type's time from Settings › Tasks & time, and working days and hours
// come from the work calendar in Settings › General — shown here as numbers,
// changed there. The list on the left shows how much of everyone's time is
// planned, Senior before Junior; the bar at the bottom has the totals and Save,
// which stays off while the plan is more than they have time for. A month with
// no goals yet starts from last month's: "Copy October's goals" (POST /goals/copy).

// durationDays: a project's days, each one a full work day of hours (server/src/routes/goals.js)
type Row = { contentFormatId: string; name: string; icon: string; category: string | null; jc: number | null; jph: number; points: number; budget?: number | null; durationDays?: number | null };
type Cap = { workingDays: number; hoursPerDay: number };
type GoalsResp = {
  month: string;
  capacity: Cap & { hours: number; source: string };
  orgDefault: Cap | null;
  editorOverride: Cap | null;
  rows: Row[];
};
// Job counts typed but not saved, per person.
type Draft = Record<string, string>;

// someone's channels this month (their pod's, and any they work on elsewhere, in Pods) and what
// they ask for in Brand goals: social, the Social and schedule types their channels ask for; ads,
// the Ads types their ad brands ask for. bare: none of those has brand goals yet
// need: the most of each type they should be given, and which of their places ask for it
type Need = Record<string, { n: number; from: string[] }>;
type ChanPart = { names: string[]; need: Need; bare: boolean };
type PodOf = { id?: string; name: string; kinds: string[] | null };
type Chan = { names: string[]; social: ChanPart; ads: ChanPart };
const CAT: Record<string, string> = { social: "Social", ad: "Ads", service: "Service", project: "Project" };
// does a type fit these kinds of work (null: every kind; a type with no kind always fits)
const fitsKinds = (kinds: string[] | null, r: Row) => !kinds || !r.category || kinds.includes(r.category);
const andList = (w: string[]) => (w.length < 2 ? w.join("") : `${w.slice(0, -1).join(", ")} and ${w[w.length - 1]}`);
const ymOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
const initials = (n: string) => n.split(/\s+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
const sv = (d: ReactNode, size = 16) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);
const IC = {
  cal: sv(<><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></>, 15),
  lock: sv(<><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>, 14),
  check: sv(<path d="M20 6 9 17l-5-5" />),
  ok: sv(<><circle cx="12" cy="12" r="9" /><path d="m8 12 3 3 5-5" /></>, 15),
  err: sv(<><circle cx="12" cy="12" r="9" /><path d="M12 7v6M12 16.5v.5" /></>, 15),
  info: sv(<><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7.5v.5" /></>, 15),
  copy: sv(<><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" /></>, 15),
};

const draftOf = (d: GoalsResp): Draft => Object.fromEntries(d.rows.map((r) => [r.contentFormatId, r.jc == null ? "" : String(r.jc)]));
// Hours per job: the type's current time (Settings › Tasks & time); a type
// with no time keeps what the goal was saved with.
const jphOf = (r: Row) => r.budget ?? r.jph;
const capOf = (d: GoalsResp): Cap => d.editorOverride ?? { workingDays: d.capacity.workingDays, hoursPerDay: d.capacity.hoursPerDay };
function calc(d: GoalsResp, dr: Draft) {
  const cap = capOf(d);
  const capH = cap.workingDays * cap.hoursPerDay;
  const rows = d.rows.map((r) => {
    const jobs = Number(dr[r.contentFormatId] || 0), jph = jphOf(r);
    return { r, jobs, jph, hrs: jobs * jph };
  });
  const plan = rows.reduce((s, x) => s + x.hrs, 0);
  return { cap, capH, rows, plan, over: plan > capH + 1e-9, util: capH > 0 ? plan / capH : plan > 0 ? 1.5 : 0 };
}
const bandOf = (c: ReturnType<typeof calc>) =>
  c.over ? { cls: "bad", icon: IC.err, l: `Over capacity by ${fmtHours(c.plan - c.capH)} — remove some jobs to save` }
    : c.util >= 0.85 ? { cls: "good", icon: IC.ok, l: "Good fit" }
    : { cls: "warn", icon: IC.info, l: `Room for ${fmtHours(c.capH - c.plan)} more` };
const isDirty = (d: GoalsResp, dr: Draft) => JSON.stringify(dr) !== JSON.stringify(draftOf(d));

function Face({ editor, size = "md" }: { editor: Pick<Editor, "name" | "image_url">; size?: "sm" | "md" }) {
  return editor.image_url
    ? <img className={"gl-ava " + size} src={editor.image_url} alt="" />
    : <span className={"gl-ava " + size} style={{ background: gradFor(editor.name) }}>{initials(editor.name)}</span>;
}

export function SetGoals() {
  const { editors } = useEditors();
  const months = useMemo(() => {
    const d = new Date();
    return [-1, 0, 1].map((k) => ymOf(new Date(d.getFullYear(), d.getMonth() + k, 1)));
  }, []);
  const [month, setMonthRaw] = useState(months[1]);
  const people = useMemo(() => (editors ?? []).filter((e) => e.active).sort(byPosition), [editors]);
  const ids = people.map((e) => e.id).join(",");
  const [data, setData] = useState<Record<string, GoalsResp> | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [selId, setSelId] = useState<string | null>(null);
  // what the brands need of each type this month (Goals › Brand goals)
  const [need, setNeed] = useState<Record<string, number>>({});
  // and which brands and ad teams ask for it, by name
  const [needNames, setNeedNames] = useState<Record<string, string[]>>({});
  // who had goals last month, to start this one from
  const [copyFrom, setCopyFrom] = useState<string[]>([]);
  // each person's pod this month and its kinds of work (Pods)
  const [podOf, setPodOf] = useState<Record<string, PodOf>>({});
  // each person's channels this month (Pods) and the types those channels ask for (Brand goals),
  // and which types are schedules (their need comes from the brands' other types)
  const [chanOf, setChanOf] = useState<Record<string, Chan>>({});
  // what each pod's own channels need together, so its people together aren't given past it
  const [podNeed, setPodNeed] = useState<Record<string, Need>>({});
  const [scheduleTypes, setScheduleTypes] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [copying, setCopying] = useState(false);
  // a main type's sub-types fold under its row (Settings › Tasks & time)
  const { contentFormats } = useContentFormats();
  const folds = useFolds();
  // whose other kinds of work are showing (Settings › Tasks & time › Who does what)
  const [showAllFor, setShowAllFor] = useState<string | null>(null);

  // Everyone's goals and capacity for the month, in one request.
  const [loadError, setLoadError] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (editors === null) return;
    if (!ids) { setData({}); return; }
    let live = true;
    setData(null);
    setDrafts({});
    setLoadError(false);
    const want = new Set(ids.split(","));
    api<{
      people: Record<string, GoalsResp>; brandNeed?: Record<string, number>; brandNames?: Record<string, string[]>; copyFrom?: string[]; podOf?: Record<string, PodOf>;
      chanOf?: Record<string, Chan>; podNeed?: Record<string, Need>; scheduleTypes?: string[];
    }>(`/goals/set-all?month=${month}-01`)
      .then((d) => {
        if (!live) return;
        setData(Object.fromEntries(Object.entries(d.people).filter(([id]) => want.has(id))));
        setNeed(d.brandNeed ?? {});
        setNeedNames(d.brandNames ?? {});
        setCopyFrom(d.copyFrom ?? []);
        setPodOf(d.podOf ?? {});
        setChanOf(d.chanOf ?? {});
        setPodNeed(d.podNeed ?? {});
        setScheduleTypes(d.scheduleTypes ?? []);
      })
      .catch(() => { if (live) setLoadError(true); });
    return () => { live = false; };
  }, [editors, ids, month, reload]);

  const unsaved = Object.keys(drafts).filter((id) => data?.[id] && isDirty(data[id], drafts[id]));
  function setMonth(m: string) {
    if (m === month) return;
    if (unsaved.length && !window.confirm(`You have goals that aren't saved for ${unsaved.length === 1 ? "1 person" : `${unsaved.length} people`}. Leave them?`)) return;
    setMonthRaw(m);
  }

  // The team's days and hours — every editor's capacity unless they have their own.
  const team = useMemo((): Cap => {
    const all = Object.values(data ?? {});
    const org = all.find((d) => d.orgDefault)?.orgDefault;
    if (org) return org;
    const plain = all.find((d) => d.capacity.source !== "editor");
    return plain ? { workingDays: plain.capacity.workingDays, hoursPerDay: plain.capacity.hoursPerDay } : { workingDays: 22, hoursPerDay: 8 };
  }, [data]);

  if (loadError) {
    return (
      <div className="gl-card gl-empty">
        Couldn't load the goals. Check your connection and try again.{" "}
        <button type="button" className="gl-btn" onClick={() => setReload((n) => n + 1)}>Try again</button>
      </div>
    );
  }
  if (editors === null || data === null) return <div className="gl-card gl-empty">Loading goals…</div>;
  // Someone exempt from task scoring (Team › Roster › Task score) isn't given goals: left out,
  // unless they still have some this month — then listed, tagged, so they can be cleared.
  const hasGoals = (id: string) => data[id].rows.some((r) => r.jc != null);
  const loaded = people.filter((p) => data[p.id] && (countsInTaskScore(p) || hasGoals(p.id)));
  const leftOut = people.filter((p) => data[p.id] && !countsInTaskScore(p) && !hasGoals(p.id));
  if (!loaded.length) return <div className="gl-card gl-empty">No team members to set goals for yet.</div>;

  // the kinds of work someone does: their pod's (Pods), narrowed by their own (Who does what)
  const kindsFor = (p: Editor) => {
    const own = p.work_kinds ?? null, pod = podOf[p.id], podKinds = pod?.kinds ?? null;
    return { kinds: own && podKinds ? own.filter((k) => podKinds.includes(k)) : own ?? podKinds, podName: pod?.name ?? null, podKinds };
  };
  // the Social, Ads and schedule types are per brand: someone in a pod gets only the ones their
  // channels and ad brands ask for in Brand goals (other Service and Project work is everyone's)
  const schedules = new Set(scheduleTypes);
  const perBrand = (r: Row) => r.category === "social" || r.category === "ad" || schedules.has(r.contentFormatId);
  const partOf = (ch: Chan, r: Row) => (r.category === "ad" ? ch.ads : ch.social);
  const fitsFor = (p: Editor) => {
    const k = kindsFor(p).kinds, ch = chanOf[p.id];
    return (r: Row) => {
      if (!fitsKinds(k, r)) return false;
      if (!perBrand(r) || !ch) return true;
      return r.contentFormatId in partOf(ch, r).need;
    };
  };
  const jobsOf = (p: Editor, cf: string) => Number((drafts[p.id] ?? draftOf(data[p.id]))[cf] || 0);
  // a goal on one of their channels' types, but past what those channels need: theirs alone,
  // or their pod's people together past what the pod's channels need (null: within it)
  const overOf = (p: Editor, r: Row): string | null => {
    const ch = chanOf[p.id], cf = r.contentFormatId, mine = jobsOf(p, cf);
    if (!ch || !perBrand(r) || mine <= 0) return null;
    const need = partOf(ch, r).need[cf];
    if (!need) return null; // not one of their channels' types: the other note says so
    if (mine > need.n) return `${mine - need.n} more than ${andList(need.from)} ${need.from.length === 1 ? "needs" : "need"} · lower it`;
    const pod = podOf[p.id], pn = pod?.id ? podNeed[pod.id]?.[cf] : undefined;
    if (pod?.id && pn) {
      const all = loaded.filter((x) => countsInTaskScore(x) && podOf[x.id]?.id === pod.id).reduce((t, x) => t + jobsOf(x, cf), 0);
      if (all > pn.n) return `${pod.name}'s people together have ${all - pn.n} more than it needs · lower someone's`;
    }
    return null;
  };
  // how many of someone's goals (as typed) need fixing: outside their work, or past what's needed
  const outsideOf = (p: Editor) => {
    const f = fitsFor(p);
    return data[p.id].rows.filter((r) => jobsOf(p, r.contentFormatId) > 0 && (!f(r) || overOf(p, r))).length;
  };
  const sel = loaded.find((p) => p.id === selId) ?? loaded[0];
  const sd = data[sel.id];
  const dr = drafts[sel.id] ?? draftOf(sd);
  const c = calc(sd, dr);
  const b = bandOf(c);
  const dirty = isDirty(sd, dr);
  const ownHours = c.cap.workingDays !== team.workingDays || c.cap.hoursPerDay !== team.hoursPerDay;
  const first = sel.name.split(" ")[0];
  const goalPoints = goalPointsTotal(c.rows.map((x) => ({ jc: x.jobs || null, points: x.r.points })));
  const balance = c.capH - c.plan;
  const setJobs = (id: string, v: string) => setDrafts((s) => ({ ...s, [sel.id]: { ...(s[sel.id] ?? draftOf(sd)), [id]: v } }));
  // how many of a type the whole team's goals give out, as typed (unsaved too)
  const givenOf = (cf: string) => loaded.filter(countsInTaskScore).reduce((n, p) => n + Number((drafts[p.id] ?? draftOf(data[p.id]))[cf] || 0), 0);
  // For someone on channels: what their own channels need of these types (Brand goals), and what
  // the people on those same channels are given (as typed) — not every brand's and everyone's
  const ownNeed = (ids: string[], r: Row) => {
    const ch = chanOf[sel.id];
    if (!ch) return null;
    let n = 0, given = 0;
    const from: string[] = [];
    for (const i of ids) {
      const nd = partOf(ch, r).need[i];
      if (!nd) continue;
      n += nd.n;
      for (const f of nd.from) if (!from.includes(f)) from.push(f);
      given += loaded.filter(countsInTaskScore).reduce((t, x) => {
        const nx = chanOf[x.id] ? partOf(chanOf[x.id], r).need[i] : undefined;
        return t + (nx && nx.from.some((f) => nd.from.includes(f)) ? jobsOf(x, i) : 0);
      }, 0);
    }
    const order = partOf(ch, r).names; // their channels in one order, whichever type named them first
    from.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    return { n, given, from };
  };
  // Settings › Tasks & time › Who does what: only the types of the kinds of work they do,
  // and any type they already have jobs on (saved or typed; a 0 isn't a goal). "Show them" brings the rest.
  const { kinds, podName, podKinds } = kindsFor(sel);
  // their channels and ad brands (Pods); none when they're in no pod
  const chan = chanOf[sel.id] ?? null;
  const fits = fitsFor(sel);
  // goals to fix, shown in red: outside their work (their pod's kinds, their own, or what their
  // channels ask for), or past what their channels need
  const outIds = new Set(c.rows.filter((x) => Number(dr[x.r.contentFormatId] || 0) > 0 && (!fits(x.r) || overOf(sel, x.r))).map((x) => x.r.contentFormatId));
  const outWhy = (r: Row) => {
    if (fits(r)) return overOf(sel, r) ?? "";
    if (!fitsKinds(kinds, r)) return podKinds && r.category && !podKinds.includes(r.category) ? `Not ${podName}'s work · clear it or move it` : `Not ${first}'s kind of work · clear it or move it`;
    const part = chan && partOf(chan, r), whose = podName ?? `${first}'s pod`;
    if (!part || !part.names.length) return r.category === "ad" ? `${whose} has no ad brand · clear it or move it` : `${whose} has no channel · clear it or move it`;
    if (part.bare) return `${andList(part.names)} ${part.names.length === 1 ? "has" : "have"} no brand goals yet · set them in Brand goals, or clear it`;
    return `${andList(part.names)} ${part.names.length === 1 ? "doesn't" : "don't"} ask for it · clear it or move it`;
  };
  const parentOf = (id: string) => contentFormats?.find((f) => f.id === id)?.parent_id ?? null;
  const keep = new Set(c.rows.filter((x) => fits(x.r) || (x.r.jc ?? 0) > 0 || Number(dr[x.r.contentFormatId] || 0) > 0).map((x) => x.r.contentFormatId));
  for (const x of c.rows) { const p = parentOf(x.r.contentFormatId); if (p && keep.has(x.r.contentFormatId)) keep.add(p); } // a sub-type keeps its main type
  const showAll = showAllFor === sel.id;
  const hiddenN = c.rows.filter((x) => !keep.has(x.r.contentFormatId)).length;
  const shownRows = showAll ? c.rows : c.rows.filter((x) => keep.has(x.r.contentFormatId));
  const kindWords = (kinds && kinds.length ? andList(kinds.map((k) => CAT[k] ?? k)) : "no goal work") + (podKinds ? ` (${podName})` : "");
  // "does Social, Service and Project (Pod A) and works on Doctor Farmer"
  const doesWords = [kinds ? `does ${kindWords}` : "", chan ? `works on ${andList(chan.names)}` : ""].filter(Boolean).join(" and ");

  async function save() {
    if (!dirty) return;
    if (c.over) { toast.error(`${first} is ${fmtHours(c.plan - c.capH)} over capacity — reduce the jobs first.`); return; }
    const bad = sd.rows.find((r) => {
      const v = dr[r.contentFormatId]?.trim();
      return v && (!Number.isInteger(Number(v)) || Number(v) < 0);
    });
    if (bad) { toast.error(`Jobs for ${bad.name} must be a whole number.`); return; }
    setSaving(true);
    try {
      const goals = sd.rows.map((r) => {
        const v = dr[r.contentFormatId]?.trim();
        return { contentFormatId: r.contentFormatId, jc: v ? Number(v) : null, jph: jphOf(r) };
      });
      await api("/goals", { method: "PUT", body: JSON.stringify({ editorId: sel.id, month: `${month}-01`, goals }) });
      const fresh = await api<GoalsResp>(`/goals?editorId=${sel.id}&month=${month}-01`);
      setData((s) => ({ ...(s ?? {}), [sel.id]: fresh }));
      setDrafts((s) => { const n = { ...s }; delete n[sel.id]; return n; });
      toast.success(`Goals saved for ${sel.name} · Team goals updated.`);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't save the goals.");
    } finally {
      setSaving(false);
    }
  }
  const discard = () => setDrafts((s) => { const n = { ...s }; delete n[sel.id]; return n; });

  // Last month's goals, for everyone with none this month yet (a month that's over stays locked)
  const [py, pm] = month.split("-").map(Number);
  const prev = ymOf(new Date(py, pm - 2, 1));
  const prevName = monthName(prev).split(" ")[0];
  const toCopy = month >= months[1] ? loaded.filter((p) => countsInTaskScore(p) && !hasGoals(p.id) && copyFrom.includes(p.id)) : [];
  async function copyLast() {
    if (unsaved.length) { toast.error("Save or discard the goals you've typed first."); return; }
    setCopying(true);
    try {
      const r = await api<{ copied: number }>("/goals/copy", { method: "POST", body: JSON.stringify({ month: `${month}-01` }) });
      if (r.copied) toast.success(`${prevName}'s goals copied for ${r.copied} ${r.copied === 1 ? "person" : "people"} — change anyone's here and save.`);
      else toast.message("Nothing to copy — everyone already has goals this month.");
      setReload((n) => n + 1);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't copy the goals.");
    } finally {
      setCopying(false);
    }
  }

  return (
    <div className="gl-stack">
      <div className="gl-bar">
        <div className="gl-seg gs-months" role="group" aria-label="Month">
          {months.map((m) => <button key={m} type="button" className={month === m ? "on" : ""} aria-pressed={month === m} onClick={() => setMonth(m)}><span className="gs-ml">{monthName(m)}</span><span className="gs-ms">{monthName(m, "short")}</span></button>)}
        </div>
        {toCopy.length > 0 && (
          <button type="button" className="gl-btn gs-copy" disabled={copying} onClick={copyLast}
            title={`Gives ${toCopy.map((p) => p.name.split(" ")[0]).join(", ")} the same goals as in ${prevName} — then change anyone's and save. Whoever already has goals this month is left as they are.`}>
            {IC.copy}{copying ? "Copying…" : `Copy ${prevName}'s goals · ${toCopy.length} ${toCopy.length === 1 ? "person" : "people"}`}
          </button>
        )}
        <span className="gl-grow" />
        <span className="gs-who">{IC.lock}Admins and goal editors · editable any time</span>
      </div>

      <div className="gs-wrap">
        <section className="gl-card gs-list" aria-label="Editors">
          <div className="gs-listhead"><b>Editors</b><span>% planned</span></div>
          <div className="gs-people">
            {loaded.map((p) => {
              const pc = calc(data[p.id], drafts[p.id] ?? draftOf(data[p.id]));
              const pb = bandOf(pc);
              const on = p.id === sel.id;
              return (
                <button key={p.id} type="button" className={"gs-person" + (on ? " on" : "")} aria-pressed={on} onClick={() => setSelId(p.id)}>
                  <Face editor={p} size="sm" />
                  <span>
                    <b>{p.name}<PositionMark designation={p.designation} /></b>
                    <small>{unsaved.includes(p.id) ? "Unsaved · " : ""}{!countsInTaskScore(p) ? "Exempt · clear their goals · " : ""}{fmtHours(pc.plan)} of {fmtHours(pc.capH)}</small>
                    {outsideOf(p) > 0 && <small className="gs-outtag">{outsideOf(p)} goal{outsideOf(p) === 1 ? "" : "s"} to fix</small>}
                  </span>
                  <em className={"gs-u " + pb.cls}>{Math.floor(pc.util * 100)}%</em>
                </button>
              );
            })}
          </div>
          {leftOut.length > 0 && (
            <p className="gs-leftout">Not listed, exempt from task score: {leftOut.map((p) => p.name).join(", ")}. Change it on Team › Roster.</p>
          )}
        </section>

        <div className="gs-main">
          <section className="gl-card">
            <div className="gs-phead">
              <Face editor={sel} />
              <span>
                <b>{sel.name}<PositionMark designation={sel.designation} size={15} /></b>
                <small>{sel.designation || "Team member"} · {monthName(month)} capacity</small>
              </span>
              <Link to="/settings" className="gs-cal">{IC.cal}Work calendar</Link>
            </div>
            <div className="gs-tiles">
              <div><b>{c.cap.workingDays}</b><span>working days</span></div>
              <div><b>{fmtHours(c.cap.hoursPerDay)}</b><span>a day</span></div>
              <div className="ac"><b>{fmtHours(c.capH)}</b><span>capacity</span></div>
            </div>
            <div className="gs-capline">
              <span className="gs-formula">
                {c.cap.workingDays} working days × {fmtHours(c.cap.hoursPerDay)} = {fmtHours(c.capH)}
                <small>{ownHours
                  ? `${first} has their own hours · the team has ${team.workingDays} days × ${fmtHours(team.hoursPerDay)}`
                  : "From the team's work calendar — change it in Settings › General"}</small>
              </span>
            </div>
          </section>

          <section className="gl-card">
            <div className="gs-tscroll">
              <div className="gs-table">
                <div className="gs-row gs-th"><span>Task type</span><span className="c">Jobs</span><span className="c">Hrs / job</span><span className="r">Hours</span><span className="r">R1 · R2</span></div>
                {c.rows.length === 0 ? (
                  <div className="gl-empty">No task types yet — add them in Settings · Tasks & time.</div>
                ) : groupTypes(shownRows, (x) => x.r.contentFormatId, (id) => contentFormats?.find((f) => f.id === id)?.parent_id).flatMap((grp) => {
                  const id = grp.main.r.contentFormatId, open = folds.isOpen(id);
                  // A main type with sub-types is only a heading: its row adds them up, and they take
                  // the jobs. A goal saved on it from before keeps its box until it's cleared, so it
                  // can't count unseen.
                  const hasOld = isHeading(id, contentFormats) && grp.main.r.jc != null;
                  const heading = isHeading(id, contentFormats) && !hasOld;
                  if (heading && !grp.subs.length) return [];
                  return [grp.main, ...(open ? grp.subs : [])].map((x) => {
                  const isMain = x === grp.main, sum = isMain && heading;
                  const subs = isMain ? grp.subs : [];
                  const subJobs = subs.reduce((n, s) => n + s.jobs, 0), subHrs = subs.reduce((n, s) => n + s.hrs, 0);
                  const subR1 = subs.reduce((n, s) => n + Math.ceil(s.jobs / 2), 0);
                  // what the brands need of it; on a main type's row, of its sub-types too
                  const needIds = [x.r.contentFormatId, ...subs.map((s) => s.r.contentFormatId)];
                  const needAll = needIds.reduce((n, i) => n + Math.max(0, need[i] ?? 0), 0);
                  const out = outIds.has(x.r.contentFormatId) || (isMain && subs.some((s) => outIds.has(s.r.contentFormatId)));
                  return (
                  <div className={"gs-row" + (x.jobs || subJobs ? "" : " none") + (isMain ? "" : " sub") + (out ? " out" : "")} key={x.r.contentFormatId}>
                    <span className="gs-typecell">
                      <span className="gs-type"><b>{x.r.icon} {x.r.name}</b><small>{x.r.category ? CAT[x.r.category] ?? x.r.category : ""}</small></span>
                      {subs.length > 0 && (
                        <button type="button" className="gs-fold" aria-expanded={open} onClick={() => folds.toggle(id)} title={open ? "Hide its sub-types" : "Show its sub-types — each has its own jobs"}>
                          {kindsWord(subs.length)}{!sum && subJobs ? ` · ${subJobs} job${subJobs === 1 ? "" : "s"}${subHrs ? ` · ${fmtHours(subHrs)}` : ""}` : ""} {open ? "▴" : "▾"}
                        </button>
                      )}
                      {(() => {
                        // on channels: their own channels' need (all given is green; past it is red)
                        if (chan && perBrand(x.r)) {
                          const own = ownNeed(needIds, x.r);
                          if (!own || own.n <= 0) return null;
                          const g = giveWords(own.n, own.given);
                          return (
                            <small className={"gs-need " + (g.cls === "over" ? "bad" : g.cls)} title={`From Goals › Brand goals: what ${andList(own.from)} ${own.from.length === 1 ? "needs" : "need"} of it this month, and what the goals of the people on ${own.from.length === 1 ? "it" : "them"} give out`}>
                              {andList(own.from)} {own.from.length === 1 ? "needs" : "need"} {own.n} · {g.text}
                            </small>
                          );
                        }
                        if (needAll <= 0) return null;
                        const g = giveWords(needAll, needIds.reduce((n, i) => n + givenOf(i), 0));
                        // every brand that asks for it, by name ("Brands need" when one part has no brand)
                        const asking = needIds.filter((i) => (need[i] ?? 0) > 0);
                        const names = asking.every((i) => needNames[i]?.length) ? [...new Set(asking.flatMap((i) => needNames[i]))] : [];
                        const who = names.length ? `${andList(names)} ${names.length === 1 ? "needs" : "need"}` : "Brands need";
                        return <small className={"gs-need " + g.cls} title={`From Goals › Brand goals: what ${names.length ? andList(names) : "the brands"} ${names.length === 1 ? "needs" : "need"} of it this month, and how much the whole team's goals give out`}>{who} {needAll} · {g.text}</small>;
                      })()}
                      {out && <small className="gs-outnote">{outIds.has(x.r.contentFormatId) ? outWhy(x.r) : `${subs.filter((s) => outIds.has(s.r.contentFormatId)).length} sub-type goal${subs.filter((s) => outIds.has(s.r.contentFormatId)).length === 1 ? "" : "s"} to fix`}</small>}
                      {isMain && hasOld && <small className="gs-need warn" title="It has sub-types now, so it's only a heading. Clear this goal and give the jobs to its sub-types.">Goal from before its sub-types · clear it and use them</small>}
                    </span>
                    {sum ? <b className="c gb-done" title="Added up from its sub-types">{subJobs || "—"}</b> : (
                      <input type="number" min={0} step={1} placeholder="—" aria-label={`Jobs of ${x.r.name}`}
                        value={dr[x.r.contentFormatId] ?? ""} onChange={(e) => setJobs(x.r.contentFormatId, e.target.value)} />
                    )}
                    {sum ? <span /> : x.r.durationDays ? (
                      <span className="c gs-jph" title={`A project's days count as full work days: ${x.r.durationDays} × ${fmtHours(c.cap.hoursPerDay)} = ${fmtHours(x.jph)}. Change the days in Settings › Tasks & time.`}>
                        {x.r.durationDays} day{x.r.durationDays === 1 ? "" : "s"}
                      </span>
                    ) : (
                      <span className="c gs-jph" title="The task type's time — change it in Settings › Tasks & time">{x.jph ? fmtHours(x.jph) : "—"}</span>
                    )}
                    {sum ? (
                      <>
                        <b className="r">{subJobs ? fmtHours(subHrs) : "—"}</b>
                        <span className="r gs-split">{subJobs ? `${subR1} · ${subJobs - subR1}` : "—"}</span>
                      </>
                    ) : (
                      <>
                        <b className="r">{x.jobs ? fmtHours(x.hrs) : "—"}</b>
                        <span className="r gs-split">{x.jobs ? `${Math.ceil(x.jobs / 2)} · ${x.jobs - Math.ceil(x.jobs / 2)}` : "—"}</span>
                      </>
                    )}
                  </div>
                  );
                  });
                })}
              </div>
            </div>
            {(kinds || chan) && (hiddenN > 0 || showAll) && (
              <div className="gs-kinds">
                <span>{showAll
                  ? `Showing every type. ${first} ${doesWords}.`
                  : `${hiddenN} type${hiddenN === 1 ? "" : "s"} hidden: ${first} ${doesWords}.`}</span>
                <button type="button" className="gl-btn sm" onClick={() => setShowAllFor(showAll ? null : sel.id)}>{showAll ? "Show only theirs" : "Show them"}</button>
                {kinds && <Link to="/settings?s=tasks&t=people">Change in Settings › Tasks &amp; time</Link>}
                {chan && <Link to={`/pods?month=${month}`}>Channels in Pods</Link>}
              </div>
            )}
            <p className="gs-hint">
              Leave Jobs blank when there's no goal for that type. Hrs / job is each type's time from Settings › Tasks &amp; time. R1 · R2 splits
              the target across the two reviews. The green and orange line comes from Brand goals: for someone in a pod, what their own
              channels need of it and what the people on those channels are given; for someone in no pod, every brand that needs it and what the whole team is given.
              A type with sub-types is only a heading: open it and give the jobs to its sub-types.
            </p>
          </section>

          <section className="gl-card gs-sum">
            <span className="gs-num"><b className="ac">{Math.round(goalPoints * 10) / 10}</b><span>Goal points</span></span>
            <span className="gs-num"><b>{fmtHours(c.capH)}</b><span>Capacity</span></span>
            <span className="gs-num"><b className={c.over ? "bad" : ""}>{fmtHours(c.plan)}</b><span>Planned</span></span>
            <span className="gs-num"><b className={balance < 0 ? "bad" : ""}>{balance >= 0 ? "+" : ""}{fmtHours(balance)}</b><span>Balance</span></span>
            <span className={"gs-band " + b.cls}>
              <span>{b.icon}<span>{b.l}</span><em>{Math.floor(c.util * 100)}%</em></span>
              <i><i style={{ width: `${Math.min(100, c.util * 100)}%` }} /><s aria-hidden="true" /></i>
            </span>
            <span className="gs-acts">
              {dirty && <button type="button" className="gl-btn" onClick={discard}>Discard</button>}
              <button type="button" className="gl-btn pri" disabled={!dirty || c.over || saving} onClick={save}
                title={c.over ? "Planned hours are more than the capacity" : !dirty ? "No changes" : undefined}>
                {IC.check}{saving ? "Saving…" : `Save ${first}'s goals`}
              </button>
            </span>
          </section>
        </div>
      </div>
    </div>
  );
}
