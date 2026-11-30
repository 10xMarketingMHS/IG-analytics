import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SlideView, SLIDE_H, SLIDE_W } from "@/components/deck-view";
import type { RecordedSlide } from "@/lib/deck-recorder";
import "./deck-present.css";

// Presenting a recorded deck inside Echo (Team › Report → Present): the slide as
// large as fits, a strip of every slide below it, ← → (or a click) to move, F for
// full screen, Esc to close. `live` says when the numbers were last read; the
// slides redraw in place when they change, staying on the same slide.

export function DeckPresenter({ slides, title, index, onIndex, onClose, onDownload, downloading, live }: {
  slides: RecordedSlide[]; title: string; index: number; onIndex: (i: number) => void;
  onClose: () => void; onDownload: () => void; downloading: boolean;
  live: { at: Date | null; busy: boolean; running: boolean };
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(960);
  const [full, setFull] = useState(false);
  const n = slides.length;
  const at = Math.min(Math.max(0, index), Math.max(0, n - 1));
  const go = useCallback((i: number) => onIndex(Math.min(Math.max(0, i), n - 1)), [onIndex, n]);

  // the slide as large as the stage allows, keeping 16:9
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const size = () => {
      // the stage's padding, and room for the ‹ › buttons where they show (not on phones)
      const cs = getComputedStyle(el);
      const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight), padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
      const navs = [...el.querySelectorAll<HTMLElement>(".dkp-nav")].reduce((t, b) => t + (b.offsetWidth ? b.offsetWidth + 16 : 0), 0);
      const w = el.clientWidth - padX - navs, h = el.clientHeight - padY;
      setFit(Math.max(240, Math.floor(Math.min(w, (h * SLIDE_W) / SLIDE_H))));
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(el);
    return () => ro.disconnect();
  }, [full]);

  // keys: ← → PageUp PageDown Space Home End, F for full screen, Esc to close
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, select, [contenteditable=true]")) return;
      if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") { e.preventDefault(); go(at + 1); }
      else if (e.key === "ArrowLeft" || e.key === "PageUp") { e.preventDefault(); go(at - 1); }
      else if (e.key === "Home") { e.preventDefault(); go(0); }
      else if (e.key === "End") { e.preventDefault(); go(n - 1); }
      else if (e.key.toLowerCase() === "f" && !e.ctrlKey && !e.metaKey) { e.preventDefault(); toggleFull(); }
      else if (e.key === "Escape" && !document.fullscreenElement) { e.preventDefault(); onClose(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  useEffect(() => {
    const on = () => setFull(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  // the page behind doesn't scroll while presenting
  useEffect(() => {
    const was = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = was; if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); };
  }, []);
  // the strip keeps the slide in view
  useEffect(() => {
    stripRef.current?.querySelector<HTMLElement>(`[data-i="${at}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [at]);

  function toggleFull() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else rootRef.current?.requestFullscreen?.().catch(() => {});
  }
  const time = live.at ? live.at.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true }) : null;

  // on the page itself, above everything (nothing in the app's layout can clip it)
  return createPortal(
    <div className={"dkp" + (full ? " full" : "")} ref={rootRef} role="dialog" aria-label={title} aria-modal="true">
      <div className="dkp-top">
        <b className="dkp-title">{title}</b>
        <span className={"dkp-live" + (live.busy ? " busy" : "")} title="The slides follow Echo: approved tasks and deviation forms show here as they change">
          <i />{live.busy ? "Updating…" : time ? `Live · updated ${time}` : "Live"}{live.running ? " · review still running" : ""}
        </span>
        <span className="dkp-grow" />
        <span className="dkp-count">{n ? at + 1 : 0} / {n}</span>
        <button type="button" className="dkp-btn" onClick={onDownload} disabled={downloading}>{downloading ? "Making…" : "Download PPT"}</button>
        <button type="button" className="dkp-btn" onClick={toggleFull} title="Full screen (F)">{full ? "Exit full screen" : "Full screen"}</button>
        <button type="button" className="dkp-btn x" onClick={onClose} aria-label="Close (Esc)" title="Close (Esc)">✕</button>
      </div>
      <div className="dkp-stage" ref={stageRef}>
        <button type="button" className="dkp-nav prev" onClick={() => go(at - 1)} disabled={at <= 0} aria-label="Previous slide">‹</button>
        {slides[at] && (
          <div className="dkp-slide" onClick={() => go(at + 1)} title="Click for the next slide">
            <SlideView slide={slides[at]} width={fit} />
          </div>
        )}
        <button type="button" className="dkp-nav next" onClick={() => go(at + 1)} disabled={at >= n - 1} aria-label="Next slide">›</button>
        {full && <span className="dkp-fscount">{at + 1} / {n}</span>}
      </div>
      <div className="dkp-strip" ref={stripRef} role="tablist" aria-label="Slides">
        {slides.map((s, i) => (
          <button key={i} type="button" role="tab" aria-selected={i === at} data-i={i} className={"dkp-thumb" + (i === at ? " on" : "")} onClick={() => go(i)} title={`Slide ${i + 1}`}>
            <SlideView slide={s} width={150} />
            <span>{i + 1}</span>
          </button>
        ))}
      </div>
    </div>,
    document.body,
  );
}
