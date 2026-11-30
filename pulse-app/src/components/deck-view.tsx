import { memo, type CSSProperties, type ReactNode } from "react";
import type { DeckItem, DeckRun, RecordedSlide } from "@/lib/deck-recorder";

// One slide of a recorded deck (lib/deck-recorder.ts), drawn as it would be in
// PowerPoint: the slide is laid out at 96 px an inch (1280 × 720) and scaled to
// the width asked for, so a thumbnail and the full-screen slide are the same.

export const SLIDE_W = 1280;
export const SLIDE_H = 720;
const PX = 96;
const pt = (n: number) => (n * PX) / 72;
const hex = (c: unknown) => (typeof c === "string" && c ? `#${c}` : undefined);
const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);

function Text({ it }: { it: Extract<DeckItem, { kind: "text" }> }) {
  const o = it.o;
  const valign = o.valign === "middle" ? "center" : o.valign === "bottom" ? "flex-end" : "flex-start";
  const style: CSSProperties = {
    position: "absolute", left: num(o.x) * PX, top: num(o.y) * PX, width: num(o.w) * PX, height: num(o.h) * PX,
    display: "flex", flexDirection: "column", justifyContent: valign,
    fontFamily: "Arial, Helvetica, sans-serif", fontSize: pt(num(o.fontSize, 12)), color: hex(o.color), fontWeight: o.bold ? 700 : 400,
    textAlign: (o.align as CSSProperties["textAlign"]) ?? "left",
    letterSpacing: o.charSpacing ? pt(num(o.charSpacing)) : undefined,
    lineHeight: 1.16 * num(o.lineSpacingMultiple, 1),
    whiteSpace: "pre-wrap", overflowWrap: "break-word",
  };
  const body: ReactNode = typeof it.text === "string" ? it.text : (it.text as DeckRun[]).map((r, j) => (
    <span key={j} style={{
      fontWeight: r.options?.bold == null ? undefined : r.options.bold ? 700 : 400,
      color: hex(r.options?.color), fontSize: r.options?.fontSize ? pt(r.options.fontSize) : undefined,
    }}>{r.text}</span>
  ));
  return <div style={style}><div>{body}</div></div>;
}

function Shape({ it }: { it: Extract<DeckItem, { kind: "shape" }> }) {
  const o = it.o;
  const x = num(o.x) * PX, y = num(o.y) * PX, w = num(o.w) * PX, h = num(o.h) * PX;
  if (it.type === "line") {
    const line = (o.line ?? {}) as { color?: string; width?: number };
    const lw = Math.max(1, pt(num(line.width, 0.75)));
    const style: CSSProperties = h === 0
      ? { position: "absolute", left: x, top: y - lw / 2, width: w, height: lw, background: hex(line.color) }
      : { position: "absolute", left: x - lw / 2, top: y, width: lw, height: h, background: hex(line.color) };
    return <div style={style} />;
  }
  const fill = (o.fill ?? {}) as { color?: string };
  if (it.type === "hexagon") {
    // PowerPoint's hexagon: flat top and bottom, its points a quarter of the height in (×1.1547)
    const line = (o.line ?? null) as { color?: string; width?: number } | null;
    const sw = line ? Math.max(1, pt(num(line.width, 0.75))) : 0;
    const dx = Math.min(w / 2, h * 0.25 * 1.1547);
    const pts = [[dx, 0], [w - dx, 0], [w, h / 2], [w - dx, h], [dx, h], [0, h / 2]].map(([a, b]) => `${a},${b}`).join(" ");
    return (
      <svg style={{ position: "absolute", left: x, top: y, width: w, height: h, overflow: "visible" }} viewBox={`0 0 ${w} ${h}`}>
        <polygon points={pts} fill={hex(fill.color) ?? "none"} stroke={line ? hex(line.color) : undefined} strokeWidth={sw || undefined} />
      </svg>
    );
  }
  const r = it.type === "roundRect" ? Math.min(num(o.rectRadius) * PX, w / 2, h / 2) : 0;
  return <div style={{ position: "absolute", left: x, top: y, width: w, height: h, background: hex(fill.color), borderRadius: r }} />;
}

function Img({ it }: { it: Extract<DeckItem, { kind: "image" }> }) {
  const o = it.o, d = String(o.data ?? "");
  const src = d.startsWith("image/") ? `data:${d}` : d;
  return <img src={src} alt="" draggable={false} style={{ position: "absolute", left: num(o.x) * PX, top: num(o.y) * PX, width: num(o.w) * PX, height: num(o.h) * PX, objectFit: "cover" }} />;
}

export const SlideView = memo(function SlideView({ slide, width, className }: { slide: RecordedSlide; width: number; className?: string }) {
  const k = width / SLIDE_W;
  return (
    <div className={"dk-slide" + (className ? ` ${className}` : "")} style={{ width, height: SLIDE_H * k }}>
      <div className="dk-canvas" style={{ width: SLIDE_W, height: SLIDE_H, transform: `scale(${k})`, background: hex(slide.background) }}>
        {slide.items.map((it, i) => (it.kind === "shape" ? <Shape key={i} it={it} /> : it.kind === "image" ? <Img key={i} it={it} /> : <Text key={i} it={it} />))}
      </div>
    </div>
  );
});
