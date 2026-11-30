import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { fileToPictureDataUrl } from "@/lib/image";
import { useChat } from "@/lib/chat";
import { monthName } from "@/lib/goal-periods";
import { KIND, elapsedOf, standingOf, type PodGoalsResp } from "@/lib/pod-goals";
import { artFor } from "@/lib/pod-art";
import "./pipeline.css";
import "./knowledge.css";
import "./pods.css";

// Pods (server/src/routes/pods.js, rules in server/src/pod-model.js): Team
// Metrix's Structure inside Echo. How the team is organised, one structure per
// month: each pod (organic, ads or floater) with its channels (Echo's channels
// and Ads teams) and its people (Team › Roster). The list shows every pod as a
// card with the checks above; Edit opens one pod in five steps. Everything
// saves as it changes. Only the Admins and the Super Admin change pods.
// ?month=YYYY-MM picks the month; &pod=<id> opens one pod.

type Kind = "organic" | "ads" | "floater";
// workKinds: the kinds of work it does (null: every kind)
type WorkKind = "social" | "ad" | "service" | "project";
type Pod = { id: string; name: string; kind: Kind; color: string; description: string; sortOrder: number; workKinds?: WorkKind[] | null };
type Member = { podId: string; roles: string[] };
type Chan = { podId: string | null; ownerId: string | null; backupId: string | null; ownerPct: number; crew: string[] };
type Structure = { pods: Pod[]; members: Record<string, Member>; channels: Record<string, Chan> };
type Person = { id: string; name: string; imageUrl: string | null; designation: string; senior: boolean; oversees: boolean; capacityHours: number; goalHours: number };
type Channel = { key: string; kind: "channel" | "ads"; name: string };
type Issue = { code: string; ref: string; msg: string };
type Data = {
  ready: boolean; month: string; months?: string[]; canEdit?: boolean; version?: string; structure?: Structure;
  people?: Person[]; channels?: Channel[]; checks?: { errors: Issue[]; warnings: Issue[] }; prev?: { month: string; pods: number };
  // each pod's chat in Team Chat (pod id → channel id), and who's asking (to know the pod they lead)
  chats?: Record<string, string>; meEditorId?: string | null;
  // the most people a pod may have (Settings › Workspace)
  maxPeople?: number;
  // each pod's look, set by its people: an emoji and a cover pattern on its banner,
  // and a picture (pic: a stamp of it; the picture comes from GET /pods/:id/picture)
  looks?: Record<string, { emoji: string | null; cover: Cover | null; pic?: string | null }>;
};
type Cover = "glow" | "waves" | "dots" | "stripes" | "plain";
const COVERS: { id: Cover; label: string }[] = [{ id: "glow", label: "Glow" }, { id: "waves", label: "Waves" }, { id: "dots", label: "Dots" }, { id: "stripes", label: "Stripes" }, { id: "plain", label: "Plain" }];
const EMOJIS = ["🚀", "🔥", "⚡", "🌱", "🎯", "🦁", "🐯", "🌊", "🌟", "💎", "🎬", "📣", "🧠", "🏆", "🎨", "🛠️", "🌈", "🍀"];
const ic = (d: ReactNode) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);
const CHAT = ic(<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z" />);
const CROWN = (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 7l5 5 4-7 4 7 5-5-2 12H5Z" />
  </svg>
);
const PAINT = ic(<><path d="M18.4 2.6a2 2 0 0 1 2.9 2.9L12 14.8 9.2 12Z" /><path d="M9 12.5c-2 0-3.6 1.4-3.6 3.6 0 1.6-1 2.6-2.4 2.9 1.2 1.3 3 1.9 4.9 1.9 2.8 0 4.6-2 4.6-4.6" /></>);
const initialsOf = (n: string) => n.split(/\s+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
type Ready = Required<Data>;

const KINDS: { id: Kind; label: string }[] = [{ id: "organic", label: "Organic" }, { id: "ads", label: "Ads" }, { id: "floater", label: "Floater" }];
const ROLES = [
  { id: "lead", label: "Pod lead" }, { id: "owner", label: "Channel owner" }, { id: "editor", label: "Editor" },
  { id: "qc", label: "QC" }, { id: "floater", label: "Floater" },
];
// what a pod makes: Social, Ads or both; Service and Project work is every pod's (server/src/pod-model.js)
const MAKES: { id: WorkKind; label: string }[] = [{ id: "social", label: "Social" }, { id: "ad", label: "Ads" }];
const madeOf = (k: WorkKind[] | null | undefined): WorkKind[] => (!k ? ["social", "ad"] : MAKES.map((m) => m.id).filter((id) => k.includes(id)));
// what a pod holds that makes a kind its own: a channel makes Social, an ad brand makes Ads
// (server/src/pod-model.js madeKinds) — whatever's ticked on it
const heldBy = (s: Structure, podId: string): WorkKind[] => {
  const places = Object.keys(s.channels).filter((k) => s.channels[k].podId === podId);
  return MAKES.map((m) => m.id).filter((id) => places.some((k) => k.startsWith(id === "ad" ? "a:" : "c:")));
};
// what a pod makes, as Set goals reads it: what's ticked, and what it holds (null: every kind)
const madeKindsOf = (s: Structure, p: Pod): WorkKind[] | null => {
  if (!p.workKinds) return null;
  const held = heldBy(s, p.id), made = MAKES.map((m) => m.id).filter((id) => p.workKinds!.includes(id) || held.includes(id));
  return made.length === MAKES.length ? null : [...made, "service", "project"];
};
const workWords = (k: WorkKind[] | null | undefined) => {
  const m = madeOf(k);
  return m.length ? MAKES.filter((x) => m.includes(x.id)).map((x) => x.label).join(" · ") : "Service and Project only";
};
const COLORS = ["#2f6b4f", "#1f6f8b", "#a36a00", "#7a4fb5", "#b8520f", "#4a6b2f", "#9b2f5f", "#5d6b62"];
const DEFAULT_OWNER_PCT = 40;
const thisMonth = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7);
const shift = (m: string, k: number) => { const [y, mo] = m.split("-").map(Number); return new Date(Date.UTC(y, mo - 1 + k, 1)).toISOString().slice(0, 7); };
const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const r1 = (n: number) => Math.round(n * 10) / 10;
const kindLabel = (k: Kind) => KINDS.find((x) => x.id === k)?.label ?? k;
// a pod's goal hours in words: how far past its people's hours, or how many are still free
const hoursWords = (need: number, cap: number) => {
  const d = r1(need - cap);
  return d > 0 ? { cls: "over", text: `${d} h over` } : d < 0 ? { cls: "free", text: `${-d} h free` } : { cls: "full", text: "Just full" };
};
const roleLabel = (r: string) => ROLES.find((x) => x.id === r)?.label ?? r;
const sorted = (s: Structure) => [...s.pods].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
const isFloater = (s: Structure, podId: string | null | undefined) => !!podId && s.pods.find((p) => p.id === podId)?.kind === "floater";
// may this person own or work on a channel in that pod: its own people, and floaters
// a pod is so many people at most (Settings › Workspace › People in a pod: data.maxPeople, 2 till
// it's set); it may hold any number of channels (server/src/pod-model.js says so too)
const belongs = (s: Structure, podId: string, id: string) => { const mp = s.members[id]?.podId; return !!mp && (mp === podId || isFloater(s, mp)); };
const peopleOn = (s: Structure, key: string) => {
  const c = s.channels[key];
  if (!c) return [];
  return c.ownerId && !c.crew.includes(c.ownerId) ? [c.ownerId, ...c.crew] : [...c.crew];
};
const ownedBy = (s: Structure, id: string) => Object.keys(s.channels).filter((k) => s.channels[k].podId && s.channels[k].ownerId === id);
const workedOnBy = (s: Structure, id: string) => Object.keys(s.channels).filter((k) => s.channels[k].podId && peopleOn(s, k).includes(id));
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (+c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (+c / 4)))).toString(16)));
const clone = (s: Structure): Structure => ({
  pods: s.pods.map((p) => ({ ...p })),
  members: Object.fromEntries(Object.entries(s.members).map(([k, m]) => [k, { ...m, roles: [...m.roles] }])),
  channels: Object.fromEntries(Object.entries(s.channels).map(([k, c]) => [k, { ...c, crew: [...c.crew] }])),
});

export function PodsPage() {
  const [params, setParams] = useSearchParams();
  const month = /^\d{4}-\d{2}$/.test(params.get("month") ?? "") ? params.get("month")! : thisMonth();
  const podOpen = params.get("pod");
  const [data, setShown] = useState<Ready | null>(null);
  // the latest at once (two quick changes build on each other, not on the same render)
  const current = useRef<Ready | null>(null);
  const setData = useCallback((d: Ready | null) => { current.current = d; setShown(d); }, []);
  const [notReady, setNotReady] = useState(false);
  // Map (the floating pods) or Cards, remembered in this browser; a phone-width screen gets the cards
  const [view, setViewRaw] = useState<"map" | "cards">(() => { try { return localStorage.getItem(VIEW_KEY) === "cards" ? "cards" : "map"; } catch { return "map"; } });
  const setView = (v: "map" | "cards") => { setViewRaw(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* fine */ } };
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.innerWidth < 760);
  useEffect(() => {
    const on = () => setNarrow(window.innerWidth < 760);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  const [error, setError] = useState<string | null>(null);
  const version = useRef<string | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef(0);
  const pending = useRef(0);

  const load = useCallback(async () => {
    try {
      await queue.current; // a save still on its way finishes first
      const d = await api<Data>(`/pods?month=${month}`);
      if (!d.ready) { setNotReady(true); return; }
      version.current = d.version ?? null;
      setData(d as Ready);
      setError(null);
    } catch (e) {
      setError(errText(e, "Couldn't load the pods."));
    }
  }, [month, setData]);
  useEffect(() => { setData(null); load(); }, [load, setData]);
  // someone else changed this month's pods: show it (not while ours are still saving)
  const { subscribe } = useChat();
  useEffect(() => subscribe((e) => {
    if ((e.type === "pods-update" && e.month === month) || e.type === "resync") { if (!pending.current) load(); }
  }), [subscribe, load, month]);

  // each pod's goals (Goals › Pod goals), as far as this person sees them: how many are on track
  const [goalsBy, setGoalsBy] = useState<Record<string, { total: number; good: number }>>({});
  // and the whole answer, for the map's deeper levels (each pod's goals, its people's reviews, its channels' brand jobs)
  const [podGoals, setPodGoals] = useState<PodGoalsResp | null>(null);
  const savedVersion = data?.version;
  useEffect(() => {
    let live = true;
    api<PodGoalsResp>(`/pod-goals?month=${month}-01`).then((d) => {
      if (!live || !d.ready) return;
      const el = elapsedOf(month);
      setGoalsBy(Object.fromEntries(d.pods.map((p) => [p.id, { total: p.goals.length, good: p.goals.filter((g) => standingOf(g, p, el).cls === "good").length }])));
      setPodGoals(d);
    }).catch(() => { /* the cards just go without */ });
    return () => { live = false; };
  }, [month, savedVersion]);

  const go = (next: Record<string, string | null>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) { if (v == null) p.delete(k); else p.set(k, v); }
    setParams(p, { replace: false });
  };

  // Every change: shown at once, then saved (in order; the server makes it whole and says what's wrong)
  function commit(change: (s: Structure) => void) {
    const cur = current.current;
    if (!cur) return;
    const next = clone(cur.structure);
    change(next);
    setData({ ...cur, structure: next });
    const seq = ++latest.current, m = month;
    pending.current++;
    queue.current = queue.current.then(async () => {
      try {
        if (seq !== latest.current) return; // a newer change carries this one
        const r = await api<Ready>("/pods", { method: "PUT", body: JSON.stringify({ month: m, version: version.current, structure: next }) });
        version.current = r.version;
        if (seq === latest.current) setData(r);
      } catch (e) {
        const fresh = e instanceof ApiError ? (e.body?.latest as Ready | undefined) : undefined;
        if (fresh) { version.current = fresh.version; setData(fresh); }
        toast.error(errText(e, "Couldn't save that. Reload the page and try again."));
      } finally {
        pending.current--;
      }
    });
  }

  async function copyPrev() {
    if (!data) return;
    try {
      const r = await api<Ready>("/pods/copy", { method: "POST", body: JSON.stringify({ from: data.prev.month, to: month }) });
      version.current = r.version;
      setData(r);
      toast.success(`Copied the pods from ${monthName(data.prev.month)}.`);
    } catch (e) {
      toast.error(errText(e, "Couldn't copy them."));
    }
  }
  function addPod() {
    const cur = current.current;
    if (!cur) return;
    const n = cur.structure.pods.length;
    const taken = new Set(cur.structure.pods.map((p) => p.name.toLowerCase()));
    let name = `Pod ${String.fromCharCode(65 + (n % 26))}`;
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = `Pod ${String.fromCharCode(65 + (n % 26))}${i}`;
    const id = newId();
    commit((s) => { s.pods.push({ id, name, kind: "organic", color: COLORS[n % COLORS.length], description: "", sortOrder: n + 1 }); });
    go({ pod: id });
  }

  const months = useMemo(() => {
    const now = thisMonth();
    return [...new Set([shift(now, 1), now, month, ...(data?.months ?? [])])].sort().reverse();
  }, [data?.months, month]);

  if (notReady) {
    return <section className="screen pp kh pd"><div className="pp-card kh-empty">Pods needs a database update first. Ask whoever runs the database to apply 20261124120000_pods.</div></section>;
  }
  // one pod open for changing (an Admin's); anyone else stays on the list
  const pod = data?.canEdit && podOpen ? data.structure.pods.find((p) => p.id === podOpen) ?? null : null;
  return (
    <section className="screen pp kh pd">
      <div className="pp-top">
        <div className="pp-title">
          <h1>{pod ? pod.name : "Pods"}</h1>
          <span>{pod ? `${kindLabel(pod.kind)} pod · ${monthName(month)}` : "How the team is organised, month by month: each pod's channels and people"}</span>
        </div>
        <span className="pp-grow" />
        {!pod && !narrow && (
          <div className="pp-seg pd-viewseg" role="group" aria-label="Show the pods as">
            <button type="button" className={view === "map" ? "on" : ""} aria-pressed={view === "map"} onClick={() => setView("map")}>Map</button>
            <button type="button" className={view === "cards" ? "on" : ""} aria-pressed={view === "cards"} onClick={() => setView("cards")}>Cards</button>
          </div>
        )}
        {!pod && (
          <select className="kh-in pd-month" value={month} onChange={(e) => go({ month: e.target.value, pod: null })} aria-label="Month">
            {months.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
          </select>
        )}
        {!pod && data?.canEdit && data.structure.pods.length === 0 && data.prev.pods > 0 && (
          <button type="button" className="kh-btn" onClick={copyPrev}>Copy from {monthName(data.prev.month)}</button>
        )}
        {!pod && data?.canEdit && <button type="button" className="kh-btn pri" onClick={addPod}>New pod</button>}
        {pod && <button type="button" className="kh-btn" onClick={() => go({ pod: null })}>← All pods</button>}
      </div>

      {error ? <div className="pp-card kh-empty">{error}</div>
        : !data ? <div className="pp-card kh-empty">Loading…</div>
        : pod ? <PodEditor data={data} pod={pod} commit={commit} onDone={() => go({ pod: null })} />
        : view === "map" && !narrow && data.structure.pods.length > 0 ? <PodMap data={data} goalsBy={goalsBy} podGoals={podGoals} onEdit={(id) => go({ pod: id })} />
        : <PodList data={data} goalsBy={goalsBy} commit={commit} onEdit={(id) => go({ pod: id })} onCopy={copyPrev}
            onFresh={(d) => { version.current = d.version; setData(d); }} />}
    </section>
  );
}

const VIEW_KEY = "echo-pods-view";

// The Pods map (the user's ask, 29 Nov 2026, from "ecosystem" pictures): the team in the
// middle, each pod a coloured node on an orbit round it (its ring fills green as its pod
// goals get on track), round each pod its people (photos), its Social channels (teal, #)
// and its ad brands (amber, megaphone), joined by thin lines. Everything floats gently.
// It goes deeper in one panel on the right, with a trail back (All pods › Pod A › Kamesh):
//   the middle → the team: every pod's goals and hours, and who's in no pod
//   a pod      → it glides to the front, its bubbles ring it, named; the panel: its goals,
//                hours, brand goals, channels and people
//   its goals, a person or a channel → that, in the panel; the bubble picked grows
// Escape goes up a level. Positions are in a 1000 × 640 space laid over the map, so the
// lines and the bubbles always meet. Numbers come from Goals › Pod goals (podGoals).
const MAP_W = 1000, MAP_H = 640;
// where a pod pressed comes to, left of the middle (the panel takes the right)
const FOCUS_X = 280, FOCUS_Y = 350;
const at = (x: number, y: number): CSSProperties => ({ left: `${(x / MAP_W) * 100}%`, top: `${(y / MAP_H) * 100}%` });
const clampN = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
type MapLevel =
  | { at: "team" }
  | { at: "pod"; pod: string }
  | { at: "goals"; pod: string }
  | { at: "person"; pod: string; id: string }
  | { at: "chan"; pod: string; key: string };
const mi = (d: ReactNode, size = 14) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);
const MI = {
  social: (n = 14) => mi(<path d="M5 9h15M4 15h15M10 3 8 21M16 3l-2 18" />, n),
  ads: (n = 14) => mi(<><path d="M3 10.5v3a1 1 0 0 0 1 1h2.2L12 19V5L6.2 9.5H4a1 1 0 0 0-1 1Z" /><path d="M15.5 9a4 4 0 0 1 0 6M18.5 6a8 8 0 0 1 0 12" /></>, n),
  goal: mi(<><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1.2" /></>),
  clock: mi(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>),
  jobs: mi(<><rect x="4" y="4" width="16" height="16" rx="3" /><path d="m8.5 12 2.5 2.5 4.5-5" /></>),
  people: mi(<><circle cx="9" cy="8" r="3.4" /><path d="M2.8 20a6.2 6.2 0 0 1 12.4 0M16 4.6a3.4 3.4 0 0 1 0 6.8M18.4 20a6 6 0 0 0-2.8-5" /></>),
  chev: mi(<path d="m9 6 6 6-6 6" />, 15),
  x: mi(<path d="M6 6l12 12M18 6 6 18" />, 15),
};
// a progress bar: done of a whole (pct 0…1+), its colour by how it stands
function MBar({ pct, cls = "" }: { pct: number | null; cls?: string }) {
  return <span className={"pd-mbar " + cls} aria-hidden="true"><i style={{ width: `${Math.max(0, Math.min(1, pct ?? 0)) * 100}%` }} /></span>;
}
const doneCls = (done: number, need: number) => (need <= 0 ? "" : done >= need ? "good" : done > 0 ? "warn" : "bad");

function PodMap({ data, goalsBy, podGoals, onEdit }: {
  data: Ready; goalsBy: Record<string, { total: number; good: number }>; podGoals: PodGoalsResp | null; onEdit: (id: string) => void;
}) {
  const s = data.structure;
  const pods = sorted(s);
  const me = data.meEditorId ?? null;
  const myPod = me ? s.members[me]?.podId ?? null : null;
  // someone's own pod opens first; Escape goes up a level, a press on the map closes it all
  const [level, setLevel] = useState<MapLevel | null>(!data.canEdit && myPod ? { at: "pod", pod: myPod } : null);
  const up = useCallback(() => setLevel((l) => (!l || l.at === "pod" || l.at === "team" ? null : { at: "pod", pod: l.pod })), []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") up(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [up]);
  const lookOf = (id: string) => data.looks?.[id] ?? { emoji: null, cover: null };
  const el = elapsedOf(data.month);
  const pgOf = (podId: string) => podGoals?.pods.find((x) => x.id === podId) ?? null;
  const person = (id: string) => data.people.find((x) => x.id === id) ?? null;
  const chanOf = (key: string) => data.channels.find((c) => c.key === key) ?? null;
  const cx = MAP_W / 2, cy = MAP_H / 2, rx = 318, ry = 200;
  const nodes = pods.map((p, i) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / pods.length;
    const x = cx + rx * Math.cos(a), y = cy + ry * Math.sin(a);
    const people = data.people.filter((x) => s.members[x.id]?.podId === p.id);
    const chans = data.channels.filter((c) => s.channels[c.key]?.podId === p.id);
    const items = [...people.map((x) => ({ kind: "person" as const, id: x.id, name: x.name, img: x.imageUrl })),
      ...chans.map((c) => ({ kind: c.kind === "ads" ? "ads" as const : "social" as const, id: c.key, name: c.name, img: null }))];
    // round the pod, on an arc facing away from the middle
    const k = items.length, spread = k <= 1 ? 0 : Math.min(Math.PI * 1.3, 0.62 * (k - 1));
    // pressed, an arc over the pod (its name sits under it)
    const fspan = k <= 1 ? 0 : Math.min((240 * Math.PI) / 180, Math.max((120 * Math.PI) / 180, ((55 * Math.PI) / 180) * (k - 1)));
    const sat = items.map((it, j) => {
      const t = k <= 1 ? a : a - spread / 2 + (j * spread) / (k - 1);
      const r = it.kind === "person" ? 96 : 84;
      const ft = k <= 1 ? -Math.PI / 2 : -Math.PI / 2 - fspan / 2 + (j * fspan) / (k - 1);
      return {
        ...it, x: clampN(x + r * Math.cos(t), 26, MAP_W - 26), y: clampN(y + r * 0.82 * Math.sin(t), 26, MAP_H - 26),
        fx: FOCUS_X + 172 * Math.cos(ft), fy: FOCUS_Y + 158 * Math.sin(ft),
      };
    });
    // its name under it — over it for a pod low on the map, whose bubbles hang below
    const lx = x, ly = Math.sin(a) > 0.35 ? y - 62 : y + 62;
    const cap = people.reduce((t, x) => t + x.capacityHours, 0), need = people.reduce((t, x) => t + x.goalHours, 0);
    return { p, i, a, x, y, people, chans, sat, lx, ly, cap, need };
  });
  type Node = (typeof nodes)[number];
  const placed = new Set(Object.keys(s.members).filter((id) => s.members[id]?.podId));
  const peopleIn = data.people.filter((x) => placed.has(x.id)).length;
  const chansIn = data.channels.filter((c) => s.channels[c.key]?.podId).length;
  const focusId = level && level.at !== "team" ? level.pod : null;
  const sel = nodes.find((n) => n.p.id === focusId) ?? null;
  const teamOpen = level?.at === "team";
  const picked = level?.at === "person" ? level.id : level?.at === "chan" ? level.key : null;
  const delay = (i: number) => ({ animationDelay: `${-(i * 1.37) % 6.5}s` });
  const go = (l: MapLevel | null) => (e?: { stopPropagation: () => void }) => { e?.stopPropagation(); setLevel(l); };

  // ---- the panel's levels ----
  const hoursOf = (need: number, cap: number) => ({ pct: cap > 0 ? Math.floor((need / cap) * 100) : null, hw: cap > 0 ? hoursWords(r1(need), r1(cap)) : null });
  const workChips = (p: Pod) => {
    const made = madeKindsOf(s, p), kinds = made ? MAKES.filter((m) => made.includes(m.id)) : MAKES;
    return (
      <span className="pd-mpchips">
        <i className="kind">{kindLabel(p.kind)}</i>
        {kinds.map((m) => <i key={m.id} className={m.id === "ad" ? "ads" : "social"}>{m.id === "ad" ? MI.ads(12) : MI.social(12)}{m.label}</i>)}
      </span>
    );
  };
  const podAvatar = (p: Pod, big = false) => <span className={"pd-mpava" + (big ? " big" : "")} style={{ background: p.color }} aria-hidden="true">{lookOf(p.id).emoji || initialsOf(p.name)}</span>;
  const personAva = (x: Person, big = false) => <span className={"pd-mpface" + (big ? " big" : "")} aria-hidden="true">{x.imageUrl ? <img src={x.imageUrl} alt="" /> : initialsOf(x.name)}</span>;
  const chanIcon = (c: Channel, big = false) => <span className={"pd-mpchic " + (c.kind === "ads" ? "ads" : "social") + (big ? " big" : "")} aria-hidden="true">{c.kind === "ads" ? MI.ads(big ? 22 : 15) : MI.social(big ? 22 : 15)}</span>;
  const planOf = (podId: string, key: string) => pgOf(podId)?.plan.find((x) => x.key === key) ?? null;

  function teamPanel() {
    return (
      <>
        <div className="pd-mphero">
          <span className="pd-mpava big team" aria-hidden="true">{MI.people}</span>
          <span className="pd-mpname"><b>The team</b><small>{monthName(data.month)} · {pods.length} pods</small></span>
        </div>
        <div className="pd-mptiles three">
          <div className="pd-mptile"><small>Pods</small><b>{pods.length}</b></div>
          <div className="pd-mptile"><small>People in pods</small><b>{peopleIn}<em>/{data.people.length}</em></b></div>
          <div className="pd-mptile"><small>Channels in pods</small><b>{chansIn}<em>/{data.channels.length}</em></b></div>
        </div>
        <div className="pd-mpsec">Pods</div>
        {nodes.map((n) => {
          const g = goalsBy[n.p.id], { pct, hw } = hoursOf(n.need, n.cap);
          return (
            <button key={n.p.id} type="button" className="pd-mprow" onClick={go({ at: "pod", pod: n.p.id })}>
              {podAvatar(n.p)}
              <span className="pd-mprowtx"><b>{n.p.name}{n.p.id === myPod ? <i className="you">you</i> : null}</b>
                <small>{n.people.length} {n.people.length === 1 ? "person" : "people"} · {n.chans.length} {n.chans.length === 1 ? "channel" : "channels"}</small></span>
              <span className="pd-mprowend">
                <em className={"pd-mppill " + (g?.total ? (g.good === g.total ? "good" : "warn") : "")}>{g?.total ? `${g.good}/${g.total} goals` : "no goals"}</em>
                <small className={hw?.cls === "over" ? "bad" : ""}>{pct != null ? `${pct}% hours` : "—"}</small>
              </span>
              <span className="pd-mpchev">{MI.chev}</span>
            </button>
          );
        })}
        {(() => {
          const loose = [...data.people.filter((x) => !placed.has(x.id) && !x.oversees).map((x) => x.name), ...data.channels.filter((c) => !s.channels[c.key]?.podId).map((c) => `${c.name}${c.kind === "ads" ? " (Ads)" : ""}`)];
          return loose.length ? <><div className="pd-mpsec">Not in a pod</div><p className="pd-mpnote">{loose.join(" · ")}</p></> : null;
        })()}
      </>
    );
  }

  function podPanel(n: Node) {
    const p = n.p, g = goalsBy[p.id], { pct, hw } = hoursOf(n.need, n.cap);
    const plan = pgOf(p.id)?.plan ?? [];
    const pNeed = plan.reduce((t, x) => t + x.need, 0), pDone = plan.reduce((t, x) => t + x.done, 0);
    const lead = n.people.find((x) => (s.members[x.id]?.roles ?? []).includes("lead"));
    return (
      <>
        <div className="pd-mphero">
          {podAvatar(p, true)}
          <span className="pd-mpname"><b>{p.name}</b>{workChips(p)}</span>
        </div>
        {p.description && <p className="pd-mpnote">{p.description}</p>}
        <div className="pd-mptiles three">
          <button type="button" className={"pd-mptile link " + (g?.total ? (g.good === g.total ? "good" : "warn") : "")} onClick={go({ at: "goals", pod: p.id })}>
            <small>{MI.goal}Pod goals</small>
            <b>{g?.total ? <>{g.good}<em>/{g.total}</em></> : "—"}</b>
            <span>{g?.total ? "on track" : "none set yet"} {MI.chev}</span>
          </button>
          <div className={"pd-mptile " + (hw?.cls === "over" ? "bad" : "")}>
            <small>{MI.clock}Goal hours</small>
            <b>{pct != null ? `${pct}%` : "—"}</b>
            <MBar pct={pct != null ? pct / 100 : 0} cls={hw?.cls === "over" ? "bad" : ""} />
            <span>{hw ? hw.text : "no hours set"}</span>
          </div>
          <div className={"pd-mptile " + doneCls(pDone, pNeed)}>
            <small>{MI.jobs}Brand jobs</small>
            <b>{pNeed ? <>{pDone}<em>/{pNeed}</em></> : "—"}</b>
            <MBar pct={pNeed ? pDone / pNeed : 0} cls={doneCls(pDone, pNeed)} />
            <span>{pNeed ? "done this month" : "no brand goals"}</span>
          </div>
        </div>
        <div className="pd-mpsec">Channels · {n.chans.length}</div>
        {n.chans.length ? n.chans.map((c) => {
          const owner = s.channels[c.key]?.ownerId ? person(s.channels[c.key].ownerId!) : null, pl = planOf(p.id, c.key);
          return (
            <button key={c.key} type="button" className={"pd-mprow" + (picked === c.key ? " on" : "")} onClick={go({ at: "chan", pod: p.id, key: c.key })}>
              {chanIcon(c)}
              <span className="pd-mprowtx"><b>{c.name}</b><small>{c.kind === "ads" ? "Ad brand" : "Social channel"}{owner ? ` · ${owner.name}` : ""}</small></span>
              <span className="pd-mprowend">{pl && pl.need > 0 ? <><em className={"pd-mppill " + doneCls(pl.done, pl.need)}>{pl.done}/{pl.need}</em><small>jobs</small></> : <small>—</small>}</span>
              <span className="pd-mpchev">{MI.chev}</span>
            </button>
          );
        }) : <p className="pd-mpnote">No channels yet.</p>}
        <div className="pd-mpsec">People · {n.people.length}{lead ? ` · led by ${lead.name}` : ""}</div>
        {n.people.length ? n.people.map((x) => {
          const h = hoursOf(x.goalHours, x.capacityHours), isLead = (s.members[x.id]?.roles ?? []).includes("lead");
          return (
            <button key={x.id} type="button" className={"pd-mprow" + (picked === x.id ? " on" : "")} onClick={go({ at: "person", pod: p.id, id: x.id })}>
              {personAva(x)}
              <span className="pd-mprowtx"><b>{x.name}{x.id === me ? " (you)" : ""}{isLead && <i className="pd-lead">{CROWN}Lead</i>}</b><small>{x.designation}</small></span>
              <span className="pd-mprowend"><small className={h.hw?.cls === "over" ? "bad" : ""}>{h.pct != null ? `${h.pct}% hours` : "—"}</small></span>
              <span className="pd-mpchev">{MI.chev}</span>
            </button>
          );
        }) : <p className="pd-mpnote">Nobody yet.</p>}
      </>
    );
  }

  function goalsPanel(n: Node) {
    const pg = pgOf(n.p.id);
    const list = pg ? pg.goals.map((g) => ({ g, st: standingOf(g, pg, el) })) : [];
    return (
      <>
        <div className="pd-mphero">
          <span className="pd-mpava big" style={{ background: n.p.color }} aria-hidden="true">{MI.goal}</span>
          <span className="pd-mpname"><b>Pod goals</b><small>{n.p.name} · {monthName(data.month)} · Review 1 is days 1–15</small></span>
        </div>
        {list.length ? list.map(({ g, st }) => {
          const k = KIND[g.kind];
          const value = k.rate ? `${st.month != null ? k.fmt(st.month) : "—"}` : `${k.fmt(st.month ?? 0)}`;
          return (
            <div key={g.id} className={"pd-mpgoal " + st.cls}>
              <div className="pd-mpgoalhd"><b>{g.name}</b><em className={"pd-mppill " + st.cls}>{st.text}</em></div>
              <div className="pd-mpgoalnum"><b>{value}</b><small>{k.rate ? `aim ${k.fmt(st.target)}${k.lower ? " or less" : ""}` : `of ${k.fmt(st.target)}`}</small></div>
              <MBar pct={st.pct} cls={st.cls} />
              <small className="pd-mpgoalsub">{k.short}</small>
            </div>
          );
        }) : <p className="pd-mpnote">No pod goals for {n.p.name} in {monthName(data.month)} yet.</p>}
        <Link className="pd-mplink" to={`/goals-board?tab=pod&month=${data.month}&pod=${n.p.id}`}>Open in Goals › Pod goals {MI.chev}</Link>
      </>
    );
  }

  function personPanel(n: Node, id: string) {
    const x = person(id);
    if (!x) return podPanel(n);
    const h = hoursOf(x.goalHours, x.capacityHours);
    const ef = pgOf(n.p.id)?.effort.find((e) => e.editorId === id) ?? null;
    const roles = (s.members[id]?.roles ?? []).map(roleLabel);
    const works = n.chans.filter((c) => peopleOn(s, c.key).includes(id));
    const half = (label: string, hf: { target: number; done: number; pct: number | null } | undefined) => (
      <div className={"pd-mptile " + (hf && hf.target > 0 ? doneCls(hf.done, hf.target) : "")}>
        <small>{MI.jobs}{label}</small>
        <b>{hf && hf.target > 0 ? <>{hf.done}<em>/{hf.target}</em></> : "—"}</b>
        <MBar pct={hf && hf.target > 0 ? hf.done / hf.target : 0} cls={hf && hf.target > 0 ? doneCls(hf.done, hf.target) : ""} />
        <span>{hf && hf.target > 0 ? "jobs done" : "no goals"}</span>
      </div>
    );
    return (
      <>
        <div className="pd-mphero">
          {personAva(x, true)}
          <span className="pd-mpname"><b>{x.name}{x.id === me ? " (you)" : ""}</b><small>{x.designation} · {n.p.name}</small></span>
        </div>
        {(roles.length > 0 || x.senior) && (
          <span className="pd-mpchips">{x.senior && <i className="kind">Senior</i>}{roles.map((r) => <i key={r} className={r === "Pod lead" ? "lead" : "kind"}>{r === "Pod lead" ? CROWN : null}{r}</i>)}</span>
        )}
        <div className="pd-mptiles three">
          <div className={"pd-mptile " + (h.hw?.cls === "over" ? "bad" : "")}>
            <small>{MI.clock}Goal hours</small>
            <b>{h.pct != null ? `${h.pct}%` : "—"}</b>
            <MBar pct={h.pct != null ? h.pct / 100 : 0} cls={h.hw?.cls === "over" ? "bad" : ""} />
            <span>{h.hw ? h.hw.text : "no hours set"}</span>
          </div>
          {half("Review 1", ef?.h1)}
          {half("Review 2", ef?.h2)}
        </div>
        <div className="pd-mpsec">Works on · {works.length}</div>
        {works.length ? works.map((c) => (
          <button key={c.key} type="button" className="pd-mprow" onClick={go({ at: "chan", pod: n.p.id, key: c.key })}>
            {chanIcon(c)}
            <span className="pd-mprowtx"><b>{c.name}</b><small>{c.kind === "ads" ? "Ad brand" : "Social channel"}{s.channels[c.key]?.ownerId === id ? " · owner" : ""}</small></span>
            <span className="pd-mpchev">{MI.chev}</span>
          </button>
        )) : <p className="pd-mpnote">No channel of this pod yet.</p>}
      </>
    );
  }

  function chanPanel(n: Node, key: string) {
    const c = chanOf(key);
    if (!c) return podPanel(n);
    const pl = planOf(n.p.id, key), owner = s.channels[key]?.ownerId ?? null;
    const on = peopleOn(s, key).map(person).filter((x): x is Person => !!x);
    return (
      <>
        <div className="pd-mphero">
          {chanIcon(c, true)}
          <span className="pd-mpname"><b>{c.name}</b>
            <span className="pd-mpchips"><i className={c.kind === "ads" ? "ads" : "social"}>{c.kind === "ads" ? MI.ads(12) : MI.social(12)}{c.kind === "ads" ? "Ad brand" : "Social channel"}</i><i className="kind">{n.p.name}</i></span>
          </span>
        </div>
        <div className="pd-mptiles two">
          <div className={"pd-mptile " + (pl && pl.need > 0 ? doneCls(pl.done, pl.need) : "")}>
            <small>{MI.jobs}Brand goals</small>
            <b>{pl && pl.need > 0 ? <>{pl.done}<em>/{pl.need}</em></> : "—"}</b>
            <MBar pct={pl && pl.need > 0 ? pl.done / pl.need : 0} cls={pl && pl.need > 0 ? doneCls(pl.done, pl.need) : ""} />
            <span>{pl && pl.need > 0 ? "jobs done this month" : "none this month"}</span>
          </div>
          <div className="pd-mptile">
            <small>{MI.people}People on it</small>
            <b>{on.length}</b>
            <span>{owner ? `owner · ${person(owner)?.name ?? "—"}` : "no owner yet"}</span>
          </div>
        </div>
        <div className="pd-mpsec">Who works on it</div>
        {on.length ? on.map((x) => (
          <button key={x.id} type="button" className="pd-mprow" onClick={go({ at: "person", pod: n.p.id, id: x.id })}>
            {personAva(x)}
            <span className="pd-mprowtx"><b>{x.name}</b><small>{owner === x.id ? "Owner" : "Works on it"}</small></span>
            <span className="pd-mpchev">{MI.chev}</span>
          </button>
        )) : <p className="pd-mpnote">Nobody on it yet.</p>}
      </>
    );
  }

  // the trail back, and what's open
  const crumbs: { label: string; to: MapLevel | null }[] = [{ label: "All pods", to: null }];
  if (teamOpen) crumbs.push({ label: "The team", to: { at: "team" } });
  if (sel && level && level.at !== "team") {
    crumbs.push({ label: sel.p.name, to: { at: "pod", pod: sel.p.id } });
    if (level.at === "goals") crumbs.push({ label: "Pod goals", to: level });
    if (level.at === "person") crumbs.push({ label: person(level.id)?.name.split(" ")[0] ?? "Person", to: level });
    if (level.at === "chan") crumbs.push({ label: chanOf(level.key)?.name ?? "Channel", to: level });
  }
  const levelKey = !level ? "" : level.at === "team" ? "team" : `${level.at}:${level.pod}:${level.at === "person" ? level.id : level.at === "chan" ? level.key : ""}`;

  return (
    <div className={"pd-map" + (sel ? " focusing" : "") + (teamOpen ? " teaming" : "")} onClick={() => setLevel(null)}>
      <div className="pd-mapstage">
        <svg className="pd-maplines" viewBox={`0 0 ${MAP_W} ${MAP_H}`} preserveAspectRatio="none" aria-hidden="true">
          <ellipse cx={cx} cy={cy} rx={rx} ry={ry} className={"pd-orbit" + (sel ? " gone" : "")} />
          {nodes.map((n) => (
            <g key={n.p.id} className={"pd-mapg" + (sel ? " gone" : "")} style={delay(n.i)}>
              <line x1={cx} y1={cy} x2={n.x} y2={n.y} className="pd-spoke" style={{ stroke: n.p.color }} />
              {n.sat.map((t) => <line key={t.id} x1={n.x} y1={n.y} x2={t.x} y2={t.y} className="pd-twig" style={{ stroke: n.p.color }} />)}
            </g>
          ))}
          {/* the pod pressed: its lines, drawn once it has come forward (the one picked, bolder) */}
          {sel && (
            <g key={`f-${sel.p.id}`} className="pd-mapg pd-focuslines" style={{ animationDelay: `.5s, ${-(sel.i * 1.37) % 6.5}s` }}>
              {sel.sat.map((t) => <line key={t.id} x1={FOCUS_X} y1={FOCUS_Y} x2={t.fx} y2={t.fy} className={"pd-twig" + (picked === t.id ? " hot" : "")} style={{ stroke: sel.p.color }} />)}
            </g>
          )}
        </svg>

        <button type="button" className={"pd-mapcenter" + (sel ? " gone" : "") + (teamOpen ? " on" : "")} style={at(cx, cy)}
          aria-label="The team: open the overview" onClick={go(teamOpen ? null : { at: "team" })}>
          <b>{pods.length}</b>
          <span>{pods.length === 1 ? "pod" : "pods"} · {monthName(data.month)}</span>
          <small>{peopleIn} people · {chansIn} channels</small>
        </button>

        {nodes.map((n) => {
          const lk = lookOf(n.p.id), g = goalsBy[n.p.id];
          const frac = g?.total ? g.good / g.total : 0;
          const f = focusId === n.p.id;
          return (
            <div key={n.p.id} className={"pd-mapcl" + (sel ? (f ? " focus" : " gone") : "") + (f && picked ? " picking" : "")}
              style={{ "--pd-c": n.p.color, ...delay(n.i) } as CSSProperties}>
              {n.sat.map((t) => {
                const pos = f ? at(t.fx, t.fy) : at(t.x, t.y);
                const to: MapLevel = t.kind === "person" ? { at: "person", pod: n.p.id, id: t.id } : { at: "chan", pod: n.p.id, key: t.id };
                return (
                  <Fragment key={t.id}>
                    <button type="button" className={(t.kind === "person" ? "pd-mapp" : `pd-mapch ${t.kind}`) + (picked === t.id ? " picked" : "")} style={pos}
                      title={`${t.name}${t.kind === "ads" ? " · ad brand" : t.kind === "social" ? " · Social channel" : ""}`} aria-label={`${t.name}: open`}
                      onClick={go(to)}>
                      {t.kind === "person" ? (t.img ? <img src={t.img} alt="" draggable={false} /> : initialsOf(t.name)) : t.kind === "ads" ? MI.ads(15) : MI.social(15)}
                    </button>
                    <span className={"pd-mapsl" + (picked === t.id ? " picked" : "")} style={f ? at(t.fx, t.fy + (picked === t.id ? 54 : 42)) : at(t.x, t.y)}>{t.kind === "person" ? t.name.split(" ")[0] : t.name}</span>
                  </Fragment>
                );
              })}
              <button type="button" className="pd-mapnode" style={{ ...(f ? at(FOCUS_X, FOCUS_Y) : at(n.x, n.y)), "--g": frac } as CSSProperties} aria-expanded={f}
                aria-label={`${n.p.name}: ${f ? "back to all pods" : "open"}`}
                onClick={go(f && level?.at === "pod" ? null : { at: "pod", pod: n.p.id })}>
                <span className="pd-mapring" aria-hidden="true" />
                <span className="pd-mapface" aria-hidden="true">{lk.emoji || initialsOf(n.p.name)}</span>
              </button>
              <span className="pd-maplabel" style={f ? at(FOCUS_X, FOCUS_Y + 112) : at(n.lx, n.ly)}>{n.p.name}{n.p.id === myPod ? <i>you</i> : null}</span>
            </div>
          );
        })}
      </div>

      {/* what the shapes mean */}
      <div className="pd-maplegend" aria-hidden="true">
        <span><i className="p" />Person</span>
        <span><i className="social">{MI.social(10)}</i>Social channel</span>
        <span><i className="ads">{MI.ads(10)}</i>Ad brand</span>
      </div>

      {level && (
        <aside className="pd-mappanel" onClick={(e) => e.stopPropagation()} aria-label="Details">
          <nav className="pd-mpcrumbs" aria-label="Where you are">
            {crumbs.map((c, i) => (
              <Fragment key={i}>
                {i > 0 && <span className="sep">›</span>}
                {i === crumbs.length - 1 ? <b>{c.label}</b> : <button type="button" onClick={go(c.to)}>{c.label}</button>}
              </Fragment>
            ))}
            <span className="pp-grow" />
            <button type="button" className="pd-mpclose" aria-label="Close" onClick={go(null)}>{MI.x}</button>
          </nav>
          <div className="pd-mpbody" key={levelKey} style={sel ? ({ "--pd-c": sel.p.color } as CSSProperties) : undefined}>
            {teamOpen ? teamPanel()
              : sel && level.at === "goals" ? goalsPanel(sel)
              : sel && level.at === "person" ? personPanel(sel, level.id)
              : sel && level.at === "chan" ? chanPanel(sel, level.key)
              : sel ? podPanel(sel) : null}
          </div>
          {sel && data.canEdit && level.at !== "team" && (
            <div className="pd-mpfoot">
              <Link className="kh-btn sm" to={`/goals-board?tab=pod&month=${data.month}&pod=${sel.p.id}`}>Pod goals</Link>
              <button type="button" className="kh-btn sm pri" onClick={() => onEdit(sel.p.id)}>Edit pod</button>
            </div>
          )}
        </aside>
      )}
    </div>
  );
}

// The checks: errors always listed; warnings folded into one line until opened (remembered in this browser)
const WARN_OPEN = "echo-pods-warnings-open";
const HRS_BY = "echo-pods-hours-by";
// A pod's picture, fetched once per version (its stamp) and kept for the visit.
// `preview` (a picked picture not saved yet) shows instead when it's given.
const picCache = new Map<string, Promise<string | null>>();
function loadPic(id: string, stamp: string) {
  const key = `${id}:${stamp}`;
  let p = picCache.get(key);
  if (!p) {
    p = api<{ picture: string }>(`/pods/${id}/picture?v=${stamp}`).then((r) => r.picture).catch(() => { picCache.delete(key); return null; });
    picCache.set(key, p);
  }
  return p;
}
function PodPic({ id, stamp, preview, className }: { id: string; stamp?: string | null; preview?: string | null; className: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (preview !== undefined || !stamp) return;
    let live = true;
    loadPic(id, stamp).then((x) => { if (live) setSrc(x); });
    return () => { live = false; };
  }, [id, stamp, preview]);
  const shown = preview !== undefined ? preview : stamp ? src : null;
  return <span className={className}>{shown && <img src={shown} alt="" draggable={false} />}</span>;
}

function Checks({ checks }: { checks: Ready["checks"] }) {
  const { errors, warnings } = checks;
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(WARN_OPEN) === "1"; } catch { return false; } });
  const flip = () => setOpen((v) => { try { localStorage.setItem(WARN_OPEN, v ? "0" : "1"); } catch { /* fine */ } return !v; });
  if (!errors.length && !warnings.length) {
    return <div className="pp-card pd-checks ok"><b>No problems found</b><span>Every channel has an owner and everyone sits where they should.</span></div>;
  }
  return (
    <div className={"pp-card pd-checks" + (errors.length ? " bad" : " warn")}>
      <div className="pd-checkshd">
        <b>{errors.length ? "Fix these" : "Worth a look"}</b>
        <span>{errors.length ? `${errors.length} error${errors.length === 1 ? "" : "s"} · ` : ""}{warnings.length} thing{warnings.length === 1 ? "" : "s"}</span>
        <span className="pp-grow" />
        {warnings.length > 0 && <button type="button" className="kh-link" aria-expanded={open} onClick={flip}>{open ? "Hide them ▴" : "Show them ▾"}</button>}
      </div>
      {(errors.length > 0 || open) && (
        <ul>
          {errors.map((x, i) => <li key={`e${i}`}><em className="bad">Error</em>{x.msg}</li>)}
          {open && warnings.map((x, i) => <li key={`w${i}`}><em>Worth a look</em>{x.msg}</li>)}
        </ul>
      )}
    </div>
  );
}

function PodList({ data, goalsBy, commit, onEdit, onCopy, onFresh }: {
  data: Ready; goalsBy: Record<string, { total: number; good: number }>; commit: (c: (s: Structure) => void) => void;
  onEdit: (id: string) => void; onCopy: () => void; onFresh: (d: Ready) => void;
}) {
  const s = data.structure;
  const navigate = useNavigate();
  // a pod's lead renames their pod here (the admins do it in Edit); the name is the pod's, so it shows everywhere
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  // someone in the pod decorating it: what's picked so far (shown on the banner as they go).
  // picture: undefined leaves it as it is, null takes it off, a data URL is a new one
  const [decor, setDecor] = useState<{ id: string; emoji: string | null; cover: Cover; color: string; tagline: string; picture?: string | null } | null>(null);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  // the goal hours card: by pod or by person (remembered in this browser)
  const [hrsBy, setHrsBy] = useState<"pod" | "person">(() => { try { return localStorage.getItem(HRS_BY) === "person" ? "person" : "pod"; } catch { return "pod"; } });
  const pickHrs = (v: "pod" | "person") => { setHrsBy(v); try { localStorage.setItem(HRS_BY, v); } catch { /* fine */ } };
  const me = data.meEditorId ?? null;
  const inPod = (podId: string) => !!me && s.members[me]?.podId === podId;
  const leads = (podId: string) => inPod(podId) && (s.members[me!]?.roles ?? []).includes("lead");
  async function rename(podId: string) {
    if (!renaming?.name.trim()) return;
    setBusy(podId);
    try {
      onFresh(await api<Ready>(`/pods/${podId}/name`, { method: "PATCH", body: JSON.stringify({ month: data.month, name: renaming.name.trim() }) }));
      setRenaming(null);
      toast.success("Renamed. The new name shows everywhere: Pods, Goals and the pod's chat.");
    } catch (e) {
      toast.error(errText(e, "Couldn't rename it."));
    } finally {
      setBusy(null);
    }
  }
  async function openChat(podId: string) {
    setBusy(podId);
    try {
      const r = await api<{ channelId: string }>(`/pods/${podId}/chat`, { method: "POST", body: JSON.stringify({ month: data.month }) });
      navigate(`/chat?c=${r.channelId}`);
    } catch (e) {
      toast.error(errText(e, "Couldn't open the pod's chat."));
      setBusy(null);
    }
  }
  const pods = sorted(s);
  const person = new Map(data.people.map((p) => [p.id, p]));
  const looseChannels = data.channels.filter((c) => !s.channels[c.key]?.podId);
  const loosePeople = data.people.filter((p) => !s.members[p.id]);
  async function saveLook() {
    if (!decor) return;
    setBusy(decor.id);
    try {
      onFresh(await api<Ready>(`/pods/${decor.id}/look`, { method: "PATCH", body: JSON.stringify({
        month: data.month, emoji: decor.emoji, cover: decor.cover, color: decor.color, description: decor.tagline.trim(),
        ...(decor.picture !== undefined ? { picture: decor.picture } : {}),
      }) }));
      setDecor(null);
      toast.success("Your pod's look is saved.");
    } catch (e) {
      toast.error(errText(e, "Couldn't save the look."));
    } finally {
      setBusy(null);
    }
  }
  async function pickPicture(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith("image/")) { toast.error("Pick a picture (a photo or a drawing)."); return; }
    setPicking(true);
    try {
      const url = await fileToPictureDataUrl(file);
      if (url.length > 600000) toast.error("That picture is too big, even shrunk. Try a smaller one.");
      else setDecor((x) => x && { ...x, picture: url });
    } catch {
      toast.error("Couldn't read that picture.");
    } finally {
      setPicking(false);
    }
  }
  function move(id: string, dir: -1 | 1) {
    commit((x) => {
      const list = sorted(x), i = list.findIndex((p) => p.id === id), j = i + dir;
      if (i < 0 || j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
      list.forEach((p, ix) => { x.pods.find((q) => q.id === p.id)!.sortOrder = ix + 1; });
    });
  }
  // Someone who isn't an admin: their own pod, large and decorated; the other pods small.
  // The checks and "Not in any pod" are the admins'.
  const chanName = (key: string) => { const c = data.channels.find((x) => x.key === key); return c ? `${c.name}${c.kind === "ads" && !/\bads$/i.test(c.name.trim()) ? " (Ads)" : ""}` : "a channel"; };
  // someone in a pod: the pod lead gets a crown; the rest of their roles go on one quiet line, with the channels they own
  const roleBits = (x: Person) => {
    const roles = s.members[x.id]?.roles ?? [];
    const owns = ownedBy(s, x.id).map(chanName);
    return {
      lead: roles.includes("lead"),
      bits: [
        ...(x.senior ? ["Senior"] : []),
        ...roles.filter((r) => r !== "lead" && r !== "owner").map(roleLabel),
        ...(owns.length ? [`owns ${owns.join(", ")}`] : roles.includes("owner") ? ["Channel owner"] : []),
      ],
    };
  };
  const personRow = (x: Person, you = false) => {
    const { lead, bits } = roleBits(x);
    return (
      <div key={x.id} className="pd-person">
        <span className="pd-pava" aria-hidden="true">{x.imageUrl ? <img src={x.imageUrl} alt="" /> : initialsOf(x.name)}</span>
        <span className="pd-pname">
          <span className="pd-pnm"><b>{x.name}{you ? " (you)" : ""}</b>{lead && <i className="pd-lead">{CROWN}Pod lead</i>}</span>
          {bits.length > 0 && <small>{bits.join(" · ")}</small>}
        </span>
      </div>
    );
  };

  if (!data.canEdit) {
    if (!pods.length) return <div className="pp-card kh-empty">No pods for {monthName(data.month)} yet.</div>;
    const mineId = me ? s.members[me]?.podId ?? null : null;
    const mine = pods.find((p) => p.id === mineId) ?? null;
    const others = pods.filter((p) => p.id !== mineId);
    const lookOf = (id: string) => data.looks?.[id] ?? { emoji: null, cover: null };
    const leadOf = (podId: string) => data.people.find((x) => s.members[x.id]?.podId === podId && (s.members[x.id]?.roles ?? []).includes("lead"));
    return (
      <>
        {mine ? (() => {
          const p = mine, lk = lookOf(p.id), d = decor?.id === p.id ? decor : null;
          const keys = data.channels.filter((c) => s.channels[c.key]?.podId === p.id);
          const ids = data.people.filter((x) => s.members[x.id]?.podId === p.id);
          const lead = leadOf(p.id);
          const color = d?.color ?? p.color, cover = d?.cover ?? lk.cover ?? "glow", emoji = d ? d.emoji : lk.emoji, tagline = d ? d.tagline : p.description;
          const picPreview = d && d.picture !== undefined ? d.picture : undefined;
          const hasPic = picPreview !== undefined ? !!picPreview : !!lk.pic;
          const g = goalsBy[p.id];
          const startDecor = () => setDecor({ id: p.id, emoji: lk.emoji, cover: (lk.cover ?? "glow") as Cover, color: p.color, tagline: p.description ?? "" });
          const chatOn = !!data.chats[p.id] || leads(p.id);
          const goalsWord = g?.total ? `${g.good === g.total ? "All" : g.good} of ${g.total} on track` : "None set yet";
          // one header — a cover band in the pod's colour and pattern, its picture, its name and
          // line, and its chat and goals — then two cards: the team and the channels.
          // Decorate changes the colour, cover, picture, emoji and line.
          return (
            <>
              <div className="pd-home" style={{ "--pd-c": color } as CSSProperties}>
                <section className="pd-hero">
                  <div className={`pd-herocover cover-${cover}`}>
                    {!d && <button type="button" className="pd-glass" onClick={startDecor}>{PAINT}Decorate</button>}
                    {leads(p.id) && renaming?.id !== p.id && <button type="button" className="pd-glass" onClick={() => setRenaming({ id: p.id, name: p.name })}>Rename</button>}
                  </div>
                  <div className="pd-herobody">
                    {hasPic ? <PodPic id={p.id} stamp={lk.pic} preview={picPreview} className="pd-heropic" />
                      : <span className="pd-heropic"><img src={artFor(color)} alt="" draggable={false} /></span>}
                    <div className="pd-herotx">
                      <small><i aria-hidden="true" />Your pod · {kindLabel(p.kind)} · {workWords(madeKindsOf(s, p))}</small>
                      <h2>{emoji && <span className="pd-heroemo" aria-hidden="true">{emoji}</span>}{p.name}</h2>
                      {tagline && <p>{tagline}</p>}
                      <span className="pd-herometa">{ids.length} {ids.length === 1 ? "person" : "people"} · {keys.length} {keys.length === 1 ? "channel" : "channels"}{lead ? ` · led by ${lead.name}` : ""}</span>
                    </div>
                    <div className="pd-heroacts">
                      {chatOn
                        ? <button type="button" className="kh-btn pd-chatbtn" disabled={busy === p.id} onClick={() => openChat(p.id)}>{CHAT}{data.chats[p.id] ? "Pod chat" : busy === p.id ? "Making…" : "Create pod chat"}</button>
                        : <span className="pd-chatoff">{CHAT}Pod chat: {lead ? lead.name : "your pod's lead"} can start it</span>}
                      <Link className={"kh-btn pd-goalsbtn" + (g?.total && g.good === g.total ? " good" : g?.total ? " some" : "")} to={`/goals-board?tab=pod&month=${data.month}&pod=${p.id}`}>
                        Pod goals<em>{goalsWord}</em>
                      </Link>
                    </div>
                  </div>
                </section>

                <div className="pd-homegrid">
                  <section className="pp-card pd-hcard">
                    <div className="pd-hcardhd"><b>The team</b><span>{ids.length} {ids.length === 1 ? "person" : "people"}</span></div>
                    {ids.length ? ids.map((x) => personRow(x, x.id === me)) : <p className="pp-faint pd-none">Nobody yet.</p>}
                  </section>
                  <section className="pp-card pd-hcard">
                    <div className="pd-hcardhd"><b>Channels</b><span>{keys.length}</span></div>
                    {keys.length ? keys.map((c) => {
                      const owner = s.channels[c.key].ownerId ? data.people.find((x) => x.id === s.channels[c.key].ownerId) : null;
                      return (
                        <div key={c.key} className="pd-crow">
                          <span className="pd-cric" aria-hidden="true">{initialsOf(c.name)}</span>
                          <span className="pd-crname"><b>{c.name}</b>{c.kind === "ads" && <i>Ads</i>}</span>
                          {owner && <small>owner · {owner.name}</small>}
                        </div>
                      );
                    }) : <p className="pp-faint pd-none">None yet.</p>}
                  </section>
                </div>
              </div>

              {renaming?.id === p.id && (
                <div className="pp-card pd-bextra">
                  <div className="pd-rename">
                    <input className="kh-in" value={renaming.name} maxLength={40} autoFocus aria-label={`New name for ${p.name}`}
                      onChange={(e) => setRenaming({ id: p.id, name: e.target.value })}
                      onKeyDown={(e) => { if (e.key === "Enter") rename(p.id); if (e.key === "Escape") setRenaming(null); }} />
                    <button type="button" className="kh-btn sm" onClick={() => setRenaming(null)}>Cancel</button>
                    <button type="button" className="kh-btn sm pri" disabled={busy === p.id || !renaming.name.trim()} onClick={() => rename(p.id)}>Save</button>
                  </div>
                </div>
              )}
              {d && (
                <div className="pd-decor pd-bextra" style={{ "--pd-c": color } as CSSProperties}>
                  <div className="pd-sub">Picture</div>
                  <div className="pd-picrow">
                    <label className={"kh-btn sm" + (picking ? " dis" : "")}>
                      {picking ? "Reading…" : hasPic ? "Change the picture" : "Upload a picture"}
                      <input type="file" accept="image/*" hidden disabled={picking} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; pickPicture(f); }} />
                    </label>
                    {hasPic && <button type="button" className="kh-btn sm" onClick={() => setDecor({ ...d, picture: null })}>Remove it</button>}
                    <span className="pp-faint">A team photo or drawing. It fills the picture tile, and shows small on your pod's card for everyone else.</span>
                  </div>
                  <div className="pd-sub">Emoji</div>
                  <div className="pd-emojis" role="radiogroup" aria-label="Emoji">
                    <button type="button" role="radio" aria-checked={!d.emoji} className={!d.emoji ? "on" : ""} onClick={() => setDecor({ ...d, emoji: null })} title="The pod's letters">{initialsOf(p.name)}</button>
                    {EMOJIS.map((e) => <button key={e} type="button" role="radio" aria-checked={d.emoji === e} className={d.emoji === e ? "on" : ""} onClick={() => setDecor({ ...d, emoji: e })}>{e}</button>)}
                  </div>
                  <div className="pd-sub">Colour</div>
                  <div className="pd-colors" role="radiogroup" aria-label="Colour">
                    {COLORS.map((c) => <button key={c} type="button" role="radio" aria-checked={d.color === c} aria-label={`Colour ${c}`} className={d.color === c ? "on" : ""} style={{ background: c }} onClick={() => setDecor({ ...d, color: c })} />)}
                  </div>
                  <div className="pd-sub">Cover</div>
                  <div className="pd-covers" role="radiogroup" aria-label="Cover">
                    {COVERS.map((c) => <button key={c.id} type="button" role="radio" aria-checked={d.cover === c.id} className={`cover-${c.id}` + (d.cover === c.id ? " on" : "")} onClick={() => setDecor({ ...d, cover: c.id })}>{c.label}</button>)}
                  </div>
                  <div className="pd-sub">Tagline</div>
                  <input className="kh-in" value={d.tagline} maxLength={120} placeholder="What your pod is about, in a line" onChange={(e) => setDecor({ ...d, tagline: e.target.value })} />
                  <div className="pd-decorfoot">
                    <button type="button" className="kh-btn sm" onClick={() => setDecor(null)}>Cancel</button>
                    <button type="button" className="kh-btn sm pri" disabled={busy === p.id} onClick={saveLook}>{busy === p.id ? "Saving…" : "Save the look"}</button>
                  </div>
                </div>
              )}
            </>
          );
        })() : <p className="pp-faint pd-intro">You're not in a pod in {monthName(data.month)}. These are the team's pods.</p>}
        {others.length > 0 && (
          <>
            <div className="pd-othershd">{mine ? "The other pods" : "The team's pods"}</div>
            <div className="pd-minigrid">
              {others.map((p) => {
                const lk = lookOf(p.id), lead = leadOf(p.id);
                const n = data.people.filter((x) => s.members[x.id]?.podId === p.id).length;
                const ch = data.channels.filter((c) => s.channels[c.key]?.podId === p.id).length;
                return (
                  <div key={p.id} className="pp-card pd-mini" style={{ "--pd-c": p.color } as CSSProperties}>
                    {lk.pic ? <PodPic id={p.id} stamp={lk.pic} className="pd-minipic" />
                      : <span className="pd-miniemoji" aria-hidden="true">{lk.emoji || initialsOf(p.name)}</span>}
                    <span className="pd-minitx">
                      <b>{p.name}</b>
                      <small>{lead ? `Led by ${lead.name} · ` : ""}{n} {n === 1 ? "person" : "people"} · {ch} channel{ch === 1 ? "" : "s"}</small>
                    </span>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </>
    );
  }

  // each pod's goal hours against its people's capacity (its card, the strip and the bars). Full
  // capacity, as Set goals has it: owning a channel's work is already in their goals as Service jobs
  const loads = pods.map((p) => {
    const ids = data.people.filter((x) => s.members[x.id]?.podId === p.id);
    const capX = ids.reduce((t, x) => t + x.capacityHours, 0), needX = ids.reduce((t, x) => t + x.goalHours, 0);
    // the % from the exact hours, rounded down, as Set goals shows it; the hours rounded for showing
    return { pod: p, ids, cap: r1(capX), need: r1(needX), pct: capX > 0 ? Math.floor((needX / capX) * 100) : null, over: capX > 0 && needX > capX + 1e-9 };
  });
  const loadOf = new Map(loads.map((l) => [l.pod.id, l]));
  const over = loads.filter((l) => l.over);
  // each person's goal hours against their own capacity, pod by pod
  // (and the people in no pod who have hours, or goals; Managers look after every pod, so only with goals)
  const personLoad = (x: Person) => {
    const c = x.capacityHours, n = x.goalHours;
    return { x, cap: r1(c), need: r1(n), pct: c > 0 ? Math.floor((n / c) * 100) : null, over: c > 0 && n > c + 1e-9 };
  };
  const byPerson = [
    ...loads.map((l) => ({ id: l.pod.id, name: l.pod.name, color: l.pod.color, rows: l.ids.map(personLoad) })),
    { id: "none", name: "Not in a pod", color: "var(--pp-text3)", rows: loosePeople.filter((x) => x.goalHours > 0 || (!x.oversees && x.capacityHours > 0)).map(personLoad) },
  ].filter((g) => g.rows.length);
  const peopleOver = byPerson.reduce((t, g) => t + g.rows.filter((r) => r.over).length, 0);
  // one line of the goal hours card: the name, its % and hours in words, and a thin bar under (full: all their hours;
  // Set goals won't save past that, so nothing goes over)
  const hoursLine = (key: string, name: ReactNode, need: number, cap: number, pct: number | null, title?: string) => {
    const hw = cap > 0 ? hoursWords(need, cap) : null;
    return (
      <div key={key} className={"pd-hl " + (hw?.cls ?? "none")} title={title}>
        <span className="pd-hname">{name}</span>
        <span className="pd-hnum">
          <b>{pct != null ? `${pct}%` : "—"}</b>
          <small>{hw ? hw.text : need > 0 ? `Needs ${need} h, no hours set` : "No hours set"}</small>
        </span>
        <span className="pd-hbar" aria-hidden="true">
          <em style={{ width: `${Math.min(pct ?? 0, 100)}%` }} />
        </span>
      </div>
    );
  };
  // not in a pod: Managers look after every pod, so they don't count here (the checks don't ask for them either)
  const unplaced = loosePeople.filter((x) => !x.oversees);
  const placedPeople = data.people.filter((x) => s.members[x.id]).length;
  // a count for the strip: the number big, its word small
  const count = (n: number, one: string, many: string) => <>{n} <em>{n === 1 ? one : many}</em></>;
  const looseCounts = [
    ...(unplaced.length ? [count(unplaced.length, "person", "people")] : []),
    ...(looseChannels.length ? [count(looseChannels.length, "channel", "channels")] : []),
  ];
  const looseNames = [...unplaced.map((x) => x.name), ...looseChannels.map((c) => chanName(c.key))].join(", ");

  return (
    <>
      <p className="pp-faint pd-intro">The channels are Echo's channels and ad brands; the people are the Team › Roster, with their capacity and goals from Goals. Each month has its own pods{data.canEdit ? ", so press Edit on a pod to decide what goes in it" : ""}.</p>
      {pods.length > 0 && (
        <>
          <div className="pd-sum">
            <div className="pp-card pd-sumt"><span>Pods</span><b>{pods.length}</b><small>{monthName(data.month)}</small></div>
            <div className="pp-card pd-sumt"><span>People in pods</span><b>{placedPeople}</b><small>of {data.people.length} on the team</small></div>
            <div className="pp-card pd-sumt"><span>Channels in pods</span><b>{data.channels.length - looseChannels.length}</b><small>of {data.channels.length}, ad brands too</small></div>
            <div className={"pp-card pd-sumt " + (over.length ? "bad" : "good")}>
              <span>Over their hours</span>
              <b>{over.length ? count(over.length, "pod", "pods") : "None"}</b>
              <small>{over.length ? over.map((l) => `${l.pod.name} ${l.pct}%`).join(" · ") : "Every pod's goals fit its hours"}</small>
            </div>
            <div className={"pp-card pd-sumt " + (looseCounts.length ? "warn" : "good")} title={looseNames || undefined}>
              <span>Not in a pod</span>
              <b>{looseCounts.length ? looseCounts.map((c, i) => <span key={i}>{i > 0 && " · "}{c}</span>) : "Nobody"}</b>
              <small>{looseNames || "Everyone and every channel is placed"}</small>
            </div>
          </div>

          {loads.some((l) => l.cap > 0) && (
            <div className="pp-card pd-hrs">
              <div className="pd-hrshd">
                <b>Goal hours</b>
                <div className="pp-seg pd-hseg" role="group" aria-label="Show goal hours">
                  <button type="button" className={hrsBy === "pod" ? "on" : ""} aria-pressed={hrsBy === "pod"} onClick={() => pickHrs("pod")}>By pod</button>
                  <button type="button" className={hrsBy === "person" ? "on" : ""} aria-pressed={hrsBy === "person"} onClick={() => pickHrs("person")}>
                    By person{peopleOver > 0 && <em>{peopleOver} over</em>}
                  </button>
                </div>
                <span>
                  {hrsBy === "pod" ? "Each pod's goals against its people's capacity." : "Each person's goals against their capacity, as in Set goals."}
                  {" "}A full bar is all their hours.
                </span>
              </div>
              {/* small tiles side by side: a pod each, or a pod's people each */}
              <div className={"pd-hgrid " + hrsBy}>
                {hrsBy === "pod"
                  ? loads.map((l) => (
                      <div key={l.pod.id} className="pd-htile" style={{ "--pd-c": l.pod.color } as CSSProperties}>
                        {hoursLine(l.pod.id, <><i aria-hidden="true" />{l.pod.name}</>, l.need, l.cap, l.pct,
                          l.cap > 0 ? `${l.pod.name}: goals need ${l.need} h of its people's ${l.cap} h capacity` : undefined)}
                      </div>
                    ))
                  : byPerson.map((g) => (
                      <div key={g.id} className="pd-htile" style={{ "--pd-c": g.color } as CSSProperties}>
                        <div className="pd-hgrphd"><i aria-hidden="true" />{g.name}</div>
                        {g.rows.map((r) => hoursLine(r.x.id,
                          <><span className="pd-hava" aria-hidden="true">{r.x.imageUrl ? <img src={r.x.imageUrl} alt="" /> : initialsOf(r.x.name)}</span>{r.x.name}</>,
                          r.need, r.cap, r.pct,
                          `${r.x.name}: goals need ${r.need} h of their ${r.cap} h capacity`))}
                      </div>
                    ))}
              </div>
            </div>
          )}

          <Checks checks={data.checks} />
        </>
      )}
      {pods.length === 0 ? (
        <div className="pp-card kh-empty">
          No pods for {monthName(data.month)} yet.
          {data.canEdit && (data.prev.pods > 0
            ? <> <button type="button" className="kh-link" onClick={onCopy}>Copy {monthName(data.prev.month)}'s pods</button>, or press New pod.</>
            : " Press New pod, give it a name, then pick its channels and people.")}
        </div>
      ) : (
        <div className="pd-grid">
          {pods.map((p, ix) => {
            const keys = data.channels.filter((c) => s.channels[c.key]?.podId === p.id);
            const { ids, cap, need, pct, over: isOver } = loadOf.get(p.id)!;
            const hw = hoursWords(need, cap);
            return (
              <div key={p.id} className="pp-card pd-pod" style={{ "--pd-c": p.color } as CSSProperties}>
                <div className="pd-podhd" style={{ background: p.color }}>
                  <span>{data.looks?.[p.id]?.pic && <PodPic id={p.id} stamp={data.looks[p.id].pic} className="pd-podpic" />}<b>{p.name}</b><small>{kindLabel(p.kind)}</small></span>
                  {pct != null && <span className={"pd-load" + (isOver ? " over" : "")} title={`Goals need ${need} h of its people's ${cap} h capacity`}>{pct}%</span>}
                </div>
                <div className={"pd-work" + (madeKindsOf(s, p) ? "" : " all")}><span>Work</span>{workWords(madeKindsOf(s, p))}</div>
                {p.description && <p className="pd-desc">{p.description}</p>}
                <div className="pd-sub">Channels · {keys.length}</div>
                {keys.length ? (
                  <div className="pd-chips">
                    {keys.map((c) => {
                      const ch = s.channels[c.key], owner = ch.ownerId ? person.get(ch.ownerId)?.name : null, n = peopleOn(s, c.key).length;
                      return (
                        <span key={c.key} className="pd-chip" title={`${c.name} · ${n} ${n === 1 ? "person" : "people"}`}>
                          {c.name}{c.kind === "ads" && <i>Ads</i>}
                          <small className={owner ? "" : "bad"}>{owner ? `${owner}${n > 1 ? ` +${n - 1}` : ""}` : "no owner"}</small>
                        </span>
                      );
                    })}
                  </div>
                ) : <p className="pp-faint pd-none">None yet.</p>}
                <div className="pd-sub">People · {ids.length}</div>
                {ids.length ? ids.map((x) => personRow(x)) : <p className="pp-faint pd-none">Nobody yet.</p>}
                {goalsBy[p.id] && (
                  <Link className={"pd-goals" + (goalsBy[p.id].total && goalsBy[p.id].good === goalsBy[p.id].total ? " good" : "")} to={`/goals-board?tab=pod&month=${data.month}&pod=${p.id}`}>
                    <span>Pod goals</span>
                    <b>{goalsBy[p.id].total ? `${goalsBy[p.id].good} of ${goalsBy[p.id].total} on track` : "None set yet"}</b>
                    <i aria-hidden="true">→</i>
                  </Link>
                )}
                {renaming?.id === p.id && (
                  <div className="pd-rename">
                    <input className="kh-in" value={renaming.name} maxLength={40} autoFocus aria-label={`New name for ${p.name}`}
                      onChange={(e) => setRenaming({ id: p.id, name: e.target.value })}
                      onKeyDown={(e) => { if (e.key === "Enter") rename(p.id); if (e.key === "Escape") setRenaming(null); }} />
                    <button type="button" className="kh-btn sm" onClick={() => setRenaming(null)}>Cancel</button>
                    <button type="button" className="kh-btn sm pri" disabled={busy === p.id || !renaming.name.trim()} onClick={() => rename(p.id)}>Save</button>
                  </div>
                )}
                <div className="pd-cardfoot">
                  {cap > 0 ? (
                    <div className={"pd-hours " + hw.cls} title={`Goals need ${need} h of its people's ${cap} h capacity`}>
                      <span>Goal hours</span>
                      <b>{hw.text}</b>
                      <i aria-hidden="true"><em style={{ width: `${Math.min(100, pct ?? 0)}%` }} /></i>
                      <small>Needs {need} h · has {cap} h</small>
                    </div>
                  ) : <div className="pd-hours"><span>Goal hours</span><b className="none">No capacity set</b></div>}
                  <div className="pd-acts">
                    {/* its chat: open it if you're in the pod; its lead or an admin makes it */}
                    {data.chats[p.id] ? (inPod(p.id) && <button type="button" className="kh-btn sm" disabled={busy === p.id} onClick={() => openChat(p.id)}>Pod chat</button>)
                      : (leads(p.id) || data.canEdit) && <button type="button" className="kh-btn sm" disabled={busy === p.id} onClick={() => openChat(p.id)}>{busy === p.id ? "Making…" : "Create pod chat"}</button>}
                    {leads(p.id) && !data.canEdit && renaming?.id !== p.id && <button type="button" className="kh-btn sm" onClick={() => setRenaming({ id: p.id, name: p.name })}>Rename</button>}
                    {data.canEdit && (
                      <span className="pd-actsend">
                        <button type="button" className="kh-btn sm" disabled={ix === 0} onClick={() => move(p.id, -1)} aria-label={`Move ${p.name} left`} title="Move left">←</button>
                        <button type="button" className="kh-btn sm" disabled={ix === pods.length - 1} onClick={() => move(p.id, 1)} aria-label={`Move ${p.name} right`} title="Move right">→</button>
                        <button type="button" className="kh-btn sm pri" onClick={() => onEdit(p.id)}>Edit</button>
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
          {(looseChannels.length > 0 || loosePeople.length > 0) && (
            <div className="pp-card pd-pod pd-loose">
              <div className="pd-podhd"><span><b>Not in any pod</b></span></div>
              {looseChannels.length > 0 && <><div className="pd-sub">Channels · {looseChannels.length}</div>
                <div className="pd-chips">{looseChannels.map((c) => <span key={c.key} className="pd-chip">{c.name}{c.kind === "ads" && <i>Ads</i>}</span>)}</div></>}
              {loosePeople.length > 0 && <><div className="pd-sub">People · {loosePeople.length}</div>
                <div className="pd-chips">{loosePeople.map((x) => <span key={x.id} className="pd-chip">{x.name}{x.oversees && <small>oversees</small>}</span>)}</div></>}
              {data.canEdit && <p className="pp-faint pd-none">Open a pod and tick them to place them.</p>}
            </div>
          )}
        </div>
      )}
    </>
  );
}

function PodEditor({ data, pod, commit, onDone }: { data: Ready; pod: Pod; commit: (c: (s: Structure) => void) => void; onDone: () => void }) {
  const s = data.structure;
  const maxPeople = data.maxPeople ?? 2;
  const [sure, setSure] = useState(false);
  const podName = (id: string | null | undefined) => s.pods.find((p) => p.id === id)?.name ?? "";
  const keys = data.channels.filter((c) => s.channels[c.key]?.podId === pod.id);
  const members = data.people.filter((x) => s.members[x.id]?.podId === pod.id);
  // who may own or work on this pod's channels: its people, and floaters from any pod
  const choices = data.people.filter((x) => belongs(s, pod.id, x.id));
  const setPod = (f: Partial<Pod>) => commit((x) => { Object.assign(x.pods.find((p) => p.id === pod.id)!, f); });
  const tickChannel = (key: string, on: boolean) => commit((x) => {
    const c = x.channels[key] ?? { podId: null, ownerId: null, backupId: null, ownerPct: DEFAULT_OWNER_PCT, crew: [] };
    x.channels[key] = { ...c, podId: on ? pod.id : null };
  });
  const tickPerson = (id: string, on: boolean) => commit((x) => {
    if (on) x.members[id] = { podId: pod.id, roles: x.members[id]?.roles ?? [] };
    else delete x.members[id];
  });
  const tickRole = (id: string, role: string, on: boolean) => commit((x) => {
    const m = x.members[id];
    if (m) m.roles = on ? [...new Set([...m.roles, role])] : m.roles.filter((r) => r !== role);
  });
  const setChan = (key: string, f: Partial<Chan>) => commit((x) => {
    const c = x.channels[key];
    if (!c) return;
    Object.assign(c, f);
    if (c.ownerId && !c.crew.includes(c.ownerId)) c.crew = [c.ownerId, ...c.crew]; // the owner works on it too
  });
  function remove() {
    commit((x) => {
      x.pods = x.pods.filter((p) => p.id !== pod.id);
      for (const k of Object.keys(x.members)) if (x.members[k].podId === pod.id) delete x.members[k];
      for (const c of Object.values(x.channels)) if (c.podId === pod.id) c.podId = null;
    });
    toast.success(`${pod.name} deleted. Its channels and people are back under "Not in any pod".`);
    onDone();
  }
  const groups: { label: string; list: Channel[] }[] = [
    { label: "Channels", list: data.channels.filter((c) => c.kind === "channel") },
    { label: "Ad brands", list: data.channels.filter((c) => c.kind === "ads") },
  ].filter((g) => g.list.length);

  return (
    <div className="pd-edit">
      <div className="pp-card pd-step">
        <h2>1 · This pod</h2>
        <div className="pd-fields">
          <label>Name
            <input key={`n${pod.name}`} className="kh-in" defaultValue={pod.name} maxLength={40}
              onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== pod.name) setPod({ name: v }); else e.target.value = pod.name; }}
              onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
          </label>
          <label>Type
            <select className="kh-in" value={pod.kind} onChange={(e) => setPod({ kind: e.target.value as Kind })}>
              {KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
            </select>
          </label>
          <label className="wide">Description
            <input key={`d${pod.description}`} className="kh-in" defaultValue={pod.description} maxLength={300} placeholder="What this pod covers"
              onBlur={(e) => { if (e.target.value !== pod.description) setPod({ description: e.target.value }); }}
              onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
          </label>
        </div>
        <div className="pd-colors" role="radiogroup" aria-label="Colour">
          {COLORS.map((c) => (
            <button key={c} type="button" role="radio" aria-checked={pod.color === c} aria-label={`Colour ${c}`} className={pod.color === c ? "on" : ""} style={{ background: c }} onClick={() => setPod({ color: c })} />
          ))}
        </div>
        {pod.kind === "floater" && <p className="pp-faint pd-hint">A floater pod supports the others: its people can own and work on channels in any pod.</p>}
        <div className="pd-sub">What does this pod make?</div>
        <div className="pd-ticks">
          {MAKES.map((w) => {
            // holding a channel makes Social, holding an ad brand makes Ads: ticked and kept on while it does
            const made = madeOf(pod.workKinds), held = heldBy(s, pod.id).includes(w.id), on = made.includes(w.id) || held;
            return (
              <label key={w.id} className={on ? "on" : ""} title={held ? `It holds ${w.id === "ad" ? "an ad brand" : "a channel"}, so it makes ${w.label}` : undefined}>
                <input type="checkbox" checked={on} disabled={held} onChange={(e) => {
                  const next = e.target.checked ? MAKES.map((m) => m.id).filter((id) => id === w.id || made.includes(id)) : made.filter((id) => id !== w.id);
                  setPod({ workKinds: next.length === MAKES.length ? null : [...next, "service", "project"] });
                }} />{w.label}{held && <small>{w.id === "ad" ? "has an ad brand" : "has a channel"}</small>}
              </label>
            );
          })}
        </div>
        <p className="pp-faint pd-hint">
          Service and Project work (AI jobs, shoots, script prep, scheduling, reports, projects) is every pod's. A pod that holds a channel
          makes Social, and one that holds an ad brand makes Ads. Set goals offers this pod's people Social or Ads types only if the pod
          makes them, and marks red a goal outside them.
        </p>
      </div>

      <div className="pp-card pd-step">
        <div className="pd-stephd">
          <h2>2 · Which channels are in this pod?</h2>
          <span className="pp-faint">{keys.length} picked</span>
        </div>
        {groups.map((g) => (
          <div key={g.label}>
            <div className="pd-sub">{g.label}</div>
            <div className="pd-ticks">
              {g.list.map((c) => {
                const where = s.channels[c.key]?.podId ?? null, here = where === pod.id;
                return (
                  <label key={c.key} className={here ? "on" : ""}>
                    <input type="checkbox" checked={here} onChange={(e) => tickChannel(c.key, e.target.checked)} />
                    {c.name}{where && !here && <small>{podName(where)}</small>}
                  </label>
                );
              })}
            </div>
          </div>
        ))}
        <p className="pp-faint pd-hint">Ticking one that sits in another pod moves it here.</p>
      </div>

      <div className="pp-card pd-step">
        <div className="pd-stephd">
          <h2>3 · Who is in this pod?</h2>
          <span className={members.length > maxPeople ? "pd-over" : "pp-faint"} title="Change it in Settings › Workspace › People in a pod">{members.length} picked · {maxPeople} at most</span>
        </div>
        <div className="pd-ticks">
          {data.people.map((x) => {
            const where = s.members[x.id]?.podId ?? null, here = where === pod.id;
            return (
              <label key={x.id} className={here ? "on" : ""}>
                <input type="checkbox" checked={here} onChange={(e) => tickPerson(x.id, e.target.checked)} />
                {x.name}<small>{x.designation}{where && !here ? ` · ${podName(where)}` : ""}</small>
              </label>
            );
          })}
        </div>
        <p className="pp-faint pd-hint">Ticking someone who's in another pod moves them here, and takes them off that pod's channels.</p>
      </div>

      <div className="pp-card pd-step">
        <h2>4 · What does each person do here?</h2>
        {members.length ? members.map((x) => (
          <div key={x.id} className="pd-line">
            <div className="pd-linehd">
              <b>{x.name}</b>
              <span className="pp-faint">{x.designation} · {r1(x.capacityHours)} h this month{x.goalHours ? ` · goals need ${r1(x.goalHours)} h` : ""} · owns {ownedBy(s, x.id).length} · works on {workedOnBy(s, x.id).length}</span>
            </div>
            <div className="pd-ticks">
              {ROLES.map((r) => {
                const on = (s.members[x.id]?.roles ?? []).includes(r.id);
                return (
                  <label key={r.id} className={on ? "on" : ""}>
                    <input type="checkbox" checked={on} onChange={(e) => tickRole(x.id, r.id, e.target.checked)} />{r.label}
                  </label>
                );
              })}
            </div>
          </div>
        )) : <p className="pp-faint">Pick some people in step 3 first.</p>}
        <p className="pp-faint pd-hint">Position and hours come from Team › Roster and Goals, so they're set there.</p>
      </div>

      <div className="pp-card pd-step">
        <h2>5 · Who runs each channel?</h2>
        {keys.length ? keys.map((c) => {
          const ch = s.channels[c.key], crew = peopleOn(s, c.key);
          return (
            <div key={c.key} className="pd-line">
              <div className="pd-linehd"><b>{c.name}</b><span className="pp-faint">{crew.length} {crew.length === 1 ? "person" : "people"} on it</span></div>
              {choices.length ? (
                <>
                  <div className="pd-fields">
                    <label>Owner
                      <select className={"kh-in" + (ch.ownerId ? "" : " missing")} value={ch.ownerId ?? ""} onChange={(e) => setChan(c.key, { ownerId: e.target.value || null })}>
                        <option value="">Nobody yet</option>
                        {choices.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                      </select>
                    </label>
                    <label>Backup
                      <select className="kh-in" value={ch.backupId ?? ""} onChange={(e) => setChan(c.key, { backupId: e.target.value || null })}>
                        <option value="">Nobody</option>
                        {choices.filter((x) => x.id !== ch.ownerId).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                      </select>
                    </label>
                  </div>
                  <div className="pd-sub">Who works on it</div>
                  <div className="pd-ticks">
                    {choices.map((x) => {
                      const isOwner = ch.ownerId === x.id, on = crew.includes(x.id);
                      return (
                        <label key={x.id} className={on ? "on" : ""}>
                          <input type="checkbox" checked={on} disabled={isOwner}
                            onChange={(e) => setChan(c.key, { crew: e.target.checked ? [...new Set([...ch.crew, x.id])] : ch.crew.filter((y) => y !== x.id) })} />
                          {x.name}{isOwner && <small>owner</small>}{s.members[x.id]?.podId !== pod.id && <small>floater</small>}
                        </label>
                      );
                    })}
                  </div>
                </>
              ) : <p className="pp-faint">Pick some people in step 3 before setting an owner.</p>}
            </div>
          );
        }) : <p className="pp-faint">Pick some channels in step 2 first.</p>}
      </div>

      <div className="pd-endbar">
        <span className="pp-faint">Everything saves as you change it.</span>
        <span className="pp-grow" />
        {sure ? (
          <span className="pd-sure">
            <span>{keys.length || members.length ? `Delete ${pod.name}? Its ${keys.length} channel${keys.length === 1 ? "" : "s"} and ${members.length} ${members.length === 1 ? "person" : "people"} go back to "Not in any pod".` : `Delete ${pod.name}?`}</span>
            <button type="button" className="kh-btn" onClick={() => setSure(false)}>Cancel</button>
            <button type="button" className="kh-btn danger" onClick={remove}>Delete pod</button>
          </span>
        ) : <button type="button" className="kh-btn danger" onClick={() => setSure(true)}>Delete pod</button>}
        <button type="button" className="kh-btn pri" onClick={onDone}>Done</button>
      </div>
    </div>
  );
}
