// Every dropdown (<select>) in the app opens this list instead of the
// browser's own: in the app's colours, with a highlight that glides from
// choice to choice. Mounted once (App.tsx); nothing else changes — the
// <select> stays where it is with its own look, value and onChange, and a
// pick is handed to it as an ordinary change. Left alone: phones and tablets
// (their own wheel pickers suit a finger better), <select multiple>, and any
// <select> inside [data-native-select].
//
// Keys, with the dropdown focused: ↓ ↑ Enter or Space open it; then ↓ ↑ Home
// End move, Enter picks, Esc or Tab closes. In a long list typing filters it;
// in a short one a letter jumps to the next choice starting with it.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./smooth-select.css";

type Item = { kind: "opt"; value: string; label: string; disabled: boolean; i: number } | { kind: "head"; label: string };
type Spot = { top: number; left: number; width: number; up: boolean; max: number };
const GAP = 6;
const MAX_H = 300;
const FILTER_FROM = 12; // this many choices or more: typing filters

const fine = () => typeof window !== "undefined" && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
const ours = (t: EventTarget | null): t is HTMLSelectElement =>
  t instanceof HTMLSelectElement && !t.multiple && t.size <= 1 && !t.disabled && !t.closest("[data-native-select]") && fine();

// The <select>'s choices as the list shows them (groups become headings).
function itemsOf(el: HTMLSelectElement): Item[] {
  const out: Item[] = [];
  let i = 0;
  const add = (o: HTMLOptionElement, groupOff = false) => {
    if (o.hidden) return;
    out.push({ kind: "opt", value: o.value, label: o.label || o.text, disabled: o.disabled || groupOff, i: i++ });
  };
  for (const c of Array.from(el.children)) {
    if (c instanceof HTMLOptGroupElement) {
      out.push({ kind: "head", label: c.label });
      for (const o of Array.from(c.children)) if (o instanceof HTMLOptionElement) add(o, c.disabled);
    } else if (c instanceof HTMLOptionElement) add(c);
  }
  return out;
}

// Hands a pick to the <select> the way the browser would, so React's onChange runs.
function choose(el: HTMLSelectElement, value: string) {
  if (el.value === value) return;
  const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  if (set) set.call(el, value); else el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

export function SmoothSelects() {
  const [el, setEl] = useState<HTMLSelectElement | null>(null);
  const [seed, setSeed] = useState(""); // a key that opened it (filters or jumps straight away)
  const [n, setN] = useState(0); // each opening is a fresh list
  const openRef = useRef<HTMLSelectElement | null>(null);
  openRef.current = el;

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (e.button !== 0 || !ours(e.target)) return;
      const sel = e.target;
      e.preventDefault(); // no browser list
      sel.focus({ preventScroll: true });
      setSeed("");
      setN((x) => x + 1);
      setEl((cur) => (cur === sel ? null : sel));
    };
    const onKey = (e: KeyboardEvent) => {
      if (openRef.current || !ours(e.target) || e.ctrlKey || e.metaKey) return;
      const k = e.key;
      if (k === "ArrowDown" || k === "ArrowUp" || k === "Enter" || k === " " || k === "F4") {
        e.preventDefault();
        setSeed("");
        setN((x) => x + 1);
        setEl(e.target);
      } else if (k.length === 1 && /\S/.test(k) && !e.altKey) {
        e.preventDefault();
        setSeed(k);
        setN((x) => x + 1);
        setEl(e.target);
      }
    };
    document.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);

  if (!el) return null;
  return <SelectList key={n} el={el} seed={seed} onClose={() => setEl(null)} />;
}

function SelectList({ el, seed, onClose }: { el: HTMLSelectElement; seed: string; onClose: () => void }) {
  const all = useRef(itemsOf(el)).current;
  const opts = all.filter((x): x is Extract<Item, { kind: "opt" }> => x.kind === "opt");
  const filtering = opts.length >= FILTER_FROM;
  const [q, setQ] = useState(filtering ? seed : "");
  const shown = q ? all.filter((x) => x.kind === "opt" && x.label.toLowerCase().includes(q.toLowerCase())) : all;
  const picks = shown.filter((x): x is Extract<Item, { kind: "opt" }> => x.kind === "opt" && !x.disabled);
  const startAt = () => {
    if (!filtering && seed) {
      const hit = picks.find((p) => p.label.toLowerCase().startsWith(seed.toLowerCase()));
      if (hit) return hit.i;
    }
    const cur = picks.find((p) => p.value === el.value);
    return (cur ?? picks[0])?.i ?? -1;
  };
  const [hi, setHi] = useState(startAt);
  const [spot, setSpot] = useState<Spot | null>(null);
  const [glide, setGlide] = useState<{ y: number; h: number } | null>(null);
  const pop = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const listId = useRef(`ss-${Math.random().toString(36).slice(2, 9)}`).current;

  const place = useCallback(() => {
    if (!el.isConnected) { onClose(); return; }
    const b = el.getBoundingClientRect();
    if (b.width === 0 && b.height === 0) { onClose(); return; }
    const below = window.innerHeight - b.bottom - GAP - 8;
    const above = b.top - GAP - 8;
    const up = below < Math.min(MAX_H, 200) && above > below;
    const width = Math.min(Math.max(b.width, 200), window.innerWidth - 16);
    setSpot({
      top: up ? b.top - GAP : b.bottom + GAP,
      left: Math.max(8, Math.min(b.left, window.innerWidth - width - 8)),
      width,
      up,
      max: Math.min(MAX_H, Math.max(140, up ? above : below)),
    });
  }, [el, onClose]);

  const close = useCallback((focusBack = true) => {
    el.removeAttribute("aria-expanded");
    onClose();
    if (focusBack && el.isConnected) el.focus({ preventScroll: true });
  }, [el, onClose]);

  const pick = useCallback((v: string) => { choose(el, v); close(); }, [el, close]);

  useLayoutEffect(() => { place(); el.setAttribute("aria-expanded", "true"); }, [el, place]);

  // follows its dropdown as the page or a panel scrolls; closes on a click elsewhere
  useEffect(() => {
    const again = () => place();
    const away = (e: MouseEvent) => {
      const t = e.target as Node;
      // another dropdown opens its own list (SmoothSelects), this one just goes
      if (pop.current?.contains(t) || t === el || ours(t)) return;
      close(false);
    };
    window.addEventListener("resize", again);
    window.addEventListener("scroll", again, true);
    document.addEventListener("mousedown", away);
    return () => {
      window.removeEventListener("resize", again);
      window.removeEventListener("scroll", again, true);
      document.removeEventListener("mousedown", away);
      el.removeAttribute("aria-expanded");
    };
  }, [el, place, close]);

  // the highlight glides to the choice under the pointer or the keys
  useLayoutEffect(() => {
    const it = list.current?.querySelector<HTMLElement>(`[data-i="${hi}"]`);
    setGlide(it ? { y: it.offsetTop, h: it.offsetHeight } : null);
  }, [hi, q, spot]);

  // opens with the current choice in view
  useEffect(() => {
    const it = list.current?.querySelector<HTMLElement>(`[data-i="${hi}"]`);
    if (it && list.current) list.current.scrollTop = Math.max(0, it.offsetTop - list.current.clientHeight / 2 + it.offsetHeight / 2);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spot != null]);

  const move = useCallback((dir: 1 | -1 | "first" | "last") => {
    if (!picks.length) return;
    const at = picks.findIndex((p) => p.i === hi);
    const n = dir === "first" ? 0 : dir === "last" ? picks.length - 1 : Math.max(0, Math.min(picks.length - 1, (at < 0 ? -1 : at) + dir));
    setHi(picks[n].i);
    list.current?.querySelector<HTMLElement>(`[data-i="${picks[n].i}"]`)?.scrollIntoView({ block: "nearest" });
  }, [picks, hi]);

  // the dropdown keeps the focus; its keys drive the list while it's open
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key;
      const stop = () => { e.preventDefault(); e.stopPropagation(); };
      if (k === "ArrowDown") { stop(); move(1); }
      else if (k === "ArrowUp") { stop(); move(-1); }
      else if (k === "Home") { stop(); move("first"); }
      else if (k === "End") { stop(); move("last"); }
      else if (k === "Enter" || (k === " " && !q)) {
        stop();
        const p = picks.find((x) => x.i === hi);
        if (p) pick(p.value); else close();
      } else if (k === "Escape") { stop(); close(); }
      else if (k === "Tab") close(false);
      else if (filtering && k === "Backspace") { stop(); setQ((s) => s.slice(0, -1)); }
      else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        stop();
        if (filtering) { setQ((s) => s + k); return; }
        if (!/\S/.test(k)) return;
        const now = Date.now();
        const t = typed.current;
        t.text = now - t.at < 700 ? t.text + k.toLowerCase() : k.toLowerCase();
        t.at = now;
        const at = picks.findIndex((p) => p.i === hi);
        const from = t.text.length > 1 ? at : at + 1;
        for (let s = 0; s < picks.length; s++) {
          const p = picks[(Math.max(0, from) + s) % picks.length];
          if (p.label.toLowerCase().startsWith(t.text)) {
            setHi(p.i);
            list.current?.querySelector<HTMLElement>(`[data-i="${p.i}"]`)?.scrollIntoView({ block: "nearest" });
            break;
          }
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [move, pick, close, picks, hi, q, filtering]);

  // a filter that leaves the highlight behind moves it to the first match
  useEffect(() => {
    if (picks.length && !picks.some((p) => p.i === hi)) setHi(picks[0].i);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  if (!spot) return null;
  const font = getComputedStyle(el).fontFamily;
  return createPortal(
    <div ref={pop} className={"ss-pop" + (spot.up ? " up" : "")} style={{ left: spot.left, width: spot.width, fontFamily: font, ...(spot.up ? { bottom: window.innerHeight - spot.top } : { top: spot.top }) }}
      onMouseDown={(e) => e.preventDefault()}>
      {filtering && (
        <div className={"ss-find" + (q ? " on" : "")}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
          <span>{q || "Type to find…"}</span>
        </div>
      )}
      <div ref={list} id={listId} className="ss-list" role="listbox" aria-label={el.getAttribute("aria-label") ?? undefined} style={{ maxHeight: spot.max }}>
        {glide && <span className="ss-glide" style={{ transform: `translateY(${glide.y}px)`, height: glide.h }} aria-hidden="true" />}
        {shown.map((x, n) => x.kind === "head" ? (
          <div key={"h" + n} className="ss-head">{x.label}</div>
        ) : (
          <div key={"o" + x.i} data-i={x.i} role="option" aria-selected={x.value === el.value} aria-disabled={x.disabled || undefined}
            className={"ss-opt" + (x.value === el.value ? " on" : "") + (x.i === hi ? " hi" : "") + (x.disabled ? " off" : "") + (x.value === "" ? " blank" : "")}
            onMouseEnter={() => { if (!x.disabled) setHi(x.i); }} onClick={() => { if (!x.disabled) pick(x.value); }}>
            <span>{x.label}</span>
            {x.value === el.value && <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10" /></svg>}
          </div>
        ))}
        {picks.length === 0 && <div className="ss-none">{q ? `Nothing matches "${q}".` : "Nothing to pick."}</div>}
      </div>
    </div>,
    document.body,
  );
}
