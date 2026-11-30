import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { useChat } from "@/lib/chat";
import { whileVisible } from "@/lib/visible-poll";
import { periodLabel } from "@/lib/goal-periods";
import "./tactical-ask.css";

// An admin asked you to fill your tactical review (Ideas & Strategy → Review →
// Ask): your screen opens the Goals page on that review with the first goal's
// form open, and a bar on every page counts down the hour you have. It goes once
// every goal is written, or when the hour is up (then an admin can ask again).
// The ask reaches open tabs at once over the chat stream; the app also checks
// every minute, so a tab that missed it still opens.

// forms: they owe their deviation form; plans: a Team Lead's reviews (problem, solution, action plan) of key results short of target
type Ask = {
  id: string; review: string; askedAt: string; endsAt: string; askedByName: string | null; written: number; missedCount: number;
  forms?: boolean; plans?: { needed: number; written: number } | null;
};
// where an ask sends you: your deviation form, or — a Team Lead with only plans to write — Lead goals
const whereFor = (a: Ask) => (a.forms === false && a.plans ? `/goals-board?tab=lead&ask=${a.id}` : `/goals-board?review=${a.review}&fill=1&ask=${a.id}`);

const OPENED = "echo-tactical-ask-opened";
const time12 = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });
export const SAVED_EVENT = "echo-tactical-saved";
// an ask arrived or ended: what's on screen (Goals, the Task Board card) asks again
export const ASK_EVENT = "echo-tactical-ask";

export function TacticalAsk() {
  const { user } = useAuth();
  const { subscribe } = useChat();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const mine = !!user?.editorId;

  const load = useCallback(() => {
    if (!mine) return;
    api<{ ask: Ask | null }>("/strategy-review-asks/mine").then((d) => setAsk(d.ask)).catch(() => {});
  }, [mine]);
  useEffect(() => {
    if (!mine) { setAsk(null); return; }
    load();
    return whileVisible(load, 60_000);
  }, [mine, load]);
  // at once: an admin's ask, the stream coming back, or a goal saved
  // (and a review saved anywhere — a Team Lead's plans — may end it)
  useEffect(() => subscribe((e) => { if (e.type === "tactical-ask" || e.type === "tactical-update" || e.type === "resync") load(); }), [subscribe, load]);
  useEffect(() => {
    window.addEventListener(SAVED_EVENT, load);
    return () => window.removeEventListener(SAVED_EVENT, load);
  }, [load]);

  // the countdown, and a last look when the hour is up
  const endsAt = ask ? Date.parse(ask.endsAt) : 0;
  useEffect(() => {
    if (!endsAt) return;
    const id = window.setInterval(() => setNow(Date.now()), 15_000);
    const end = window.setTimeout(load, Math.max(0, endsAt - Date.now()) + 1000);
    return () => { window.clearInterval(id); window.clearTimeout(end); };
  }, [endsAt, load]);

  const askId = ask?.id ?? null, askReview = ask?.review ?? null, askWhere = ask ? whereFor(ask) : null;
  // an ask arrived or ended: the Goals page and Task Board card re-read whether it's open
  const lastId = useRef<string | null>(null);
  useEffect(() => {
    if (askId === lastId.current) return;
    lastId.current = askId;
    window.dispatchEvent(new Event(ASK_EVENT));
  }, [askId]);
  // the first time an ask reaches this browser: open Goals on it (its own address,
  // so it opens fresh even if that review is already on screen)
  const opened = useRef(new Set<string>());
  useEffect(() => {
    if (!askId || !askReview || !askWhere || opened.current.has(askId)) return;
    opened.current.add(askId);
    let seen: string[] = [];
    try { seen = JSON.parse(localStorage.getItem(OPENED) ?? "[]"); } catch { /* storage blocked: this tab's memory only */ }
    if (seen.includes(askId)) return;
    try { localStorage.setItem(OPENED, JSON.stringify([...seen.slice(-20), askId])); } catch { /* fine */ }
    navigate(askWhere);
  }, [askId, askReview, askWhere, navigate]);

  const left = ask ? Math.min(60, Math.ceil((endsAt - now) / 60_000)) : 0;
  const showing = !!ask && left > 0;
  useEffect(() => {
    document.documentElement.classList.toggle("tac-asking", showing);
    return () => document.documentElement.classList.remove("tac-asking");
  }, [showing]);
  if (!ask || !showing) return null;
  const month = ask.review.slice(0, 7), half = ask.review.endsWith("-h1") ? "h1" : "h2";
  const name = `${half === "h1" ? "Review 1" : "Review 2"} (${periodLabel(month, half)})`;
  const planOnly = ask.forms === false && !!ask.plans;
  const q = new URLSearchParams(search);
  const onIt = pathname === "/goals-board" && (planOnly ? q.get("tab") === "lead" : q.get("review") === ask.review);
  return (
    <div className={"tac-ask" + (left <= 10 ? " late" : "")} role="status" aria-live="polite">
      <span className="tac-ask-ic" aria-hidden>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>
      </span>
      <span className="tac-ask-tx">
        <b>{ask.askedByName ?? "An admin"} asked you to {planOnly ? "review your key results" : "fill your tactical review"} for {name}</b>
        <span>
          {planOnly
            ? <>{ask.plans!.written} of {ask.plans!.needed} key results reviewed (Lead goals)</>
            : <>{ask.written} of {ask.missedCount} goals written{ask.plans ? ` · ${ask.plans.written} of ${ask.plans.needed} key results reviewed` : ""}</>}
          {" · "}<em>{left} min left</em> (till {time12(ask.endsAt)})
        </span>
      </span>
      {!onIt && <button type="button" className="tac-ask-go" onClick={() => navigate(whereFor(ask))}>{planOnly ? "Review them now" : "Fill it now"}</button>}
    </div>
  );
}
