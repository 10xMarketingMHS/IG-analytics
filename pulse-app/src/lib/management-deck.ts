// The management review deck (Team › Report › Management), after the team's "MHT"
// template — warm browns, hexagons — tidied: the cover, Media House's effort and
// result goals (each with a summary band), each person's results, and Thank you.
// Numbers from lib/management-report.ts; drawn like lib/tactical-deck.ts, onto
// pptxgenjs for the .pptx or lib/deck-recorder.ts for Echo.

import type { DeckPres, DeckSlide } from "@/lib/tactical-deck";
import type { Mgmt, MgmtPeriod, MgmtPerson, MgmtRow } from "@/lib/management-report";

type Run = { text: string; options?: Record<string, unknown> };
const M = {
  bg: "EFE7DD", brown: "5C3420", rust: "7E310B", tan: "93654B", peach: "F5C2AB", gold: "D29A4C", card: "FBF7F1", row2: "F6EEE4",
  line: "E2D3C3", muted: "8A6E5C", ink: "3B2417", cream: "FBF4EA",
  green: "2E7D32", greenBg: "DCEFD9", amber: "A86A12", amberBg: "F8E6C4", red: "B3261E", redBg: "F6D9D4",
};
const FONT = "Arial";
const W = 13.333;
const pct = (x: number | null) => (x == null ? "—" : `${Math.round(x * 100)}%`);
const num = (n: number | null) => (n == null ? "—" : Number.isInteger(n) ? n.toLocaleString("en-IN") : String(Math.round(n * 10) / 10));
const band = (x: number | null): [string, string] => (x == null ? [M.row2, M.muted] : x >= 0.8 ? [M.greenBg, M.green] : x >= 0.5 ? [M.amberBg, M.amber] : [M.redBg, M.red]);
const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);

type T = { x: number; y: number; w: number; h: number; size: number; color: string; bold?: boolean; align?: "left" | "center" | "right"; valign?: "top" | "middle" | "bottom"; sp?: number };
function text(s: DeckSlide, t: string | Run[], o: T) {
  s.addText(t, {
    x: o.x, y: o.y, w: o.w, h: o.h, fontFace: FONT, fontSize: o.size, color: o.color, bold: !!o.bold,
    align: o.align ?? "left", valign: o.valign ?? "top", margin: 0, isTextBox: true, ...(o.sp ? { charSpacing: o.sp } : {}),
  });
}

export function buildManagementDeck(Ctor: new () => DeckPres, g: Mgmt): DeckPres {
  const p = new Ctor();
  p.layout = "LAYOUT_WIDE";
  p.title = `Tactical Meeting — ${g.title} (Management)`;
  p.author = g.org;
  const ORG = g.org.toUpperCase();
  let page = 0;
  const rect = (s: DeckSlide, x: number, y: number, w: number, h: number, color: string, r = 0) =>
    s.addShape(r ? p.ShapeType.roundRect : p.ShapeType.rect, { x, y, w, h, fill: { color }, ...(r ? { rectRadius: r } : {}) });
  const hline = (s: DeckSlide, x: number, y: number, w: number, color = M.line) => s.addShape(p.ShapeType.line, { x, y, w, h: 0, line: { color, width: 0.75 } });
  // a flat-topped hexagon, filled or drawn as an outline
  const hex = (s: DeckSlide, x: number, y: number, h: number, fill: string | null, line: string | null = null) =>
    s.addShape(p.ShapeType.hexagon, { x, y, w: h * 1.1547, h, ...(fill ? { fill: { color: fill } } : {}), ...(line ? { line: { color: line, width: 1.75 } } : {}) });
  const slide = () => {
    page++;
    const s = p.addSlide();
    s.background = { color: M.bg };
    return s;
  };
  const footer = (s: DeckSlide, label: string) => {
    text(s, `${ORG} · MANAGEMENT REVIEW · ${label.toUpperCase()}`, { x: 0.6, y: 7.05, w: 9, h: 0.24, size: 10, color: M.muted, sp: 1 });
    text(s, String(page).padStart(2, "0"), { x: 11.8, y: 7.05, w: 0.93, h: 0.24, size: 10, color: M.muted, bold: true, align: "right" });
  };
  // the band across the top of a table slide
  const head = (s: DeckSlide, title: string, period: string) => {
    rect(s, 0, 0.35, W, 0.78, M.brown);
    rect(s, 0, 0.35, 0.16, 0.78, M.gold);
    text(s, title, { x: 0.6, y: 0.35, w: 8.4, h: 0.78, size: 22, color: M.cream, bold: true, valign: "middle", sp: 0.5 });
    text(s, period, { x: 8.6, y: 0.35, w: 4.13, h: 0.78, size: 15, color: M.peach, bold: true, valign: "middle", align: "right" });
  };
  const cluster = (s: DeckSlide, flip = false) => {
    // the hexagons of the template's cover, on the right (or left, mirrored)
    const X = (x: number, h: number) => (flip ? W - x - h * 1.1547 : x);
    const filled: [number, number, number, string][] = [
      [10.8, -0.4, 1.65, M.tan], [9.3, 1.12, 1.6, M.peach], [12.15, 0.75, 2.05, M.peach], [10.8, 2.42, 1.6, M.brown],
      [12.2, 3.75, 1.6, M.tan], [11.2, 4.55, 0.78, M.rust], [9.35, 5.35, 2.7, M.rust], [12.35, 5.4, 1.35, M.brown], [11.95, 5.25, 0.42, M.peach],
    ];
    for (const [x, y, h, c] of filled) hex(s, X(x, h), y, h, c);
    if (flip) return;
    const outline: [number, number, number, string][] = [
      [-0.35, -0.45, 1.45, M.gold], [0.5, 0.35, 1.5, M.tan], [1.15, -0.55, 1.4, M.gold], [2.55, -0.25, 1.15, M.tan],
      [3.4, -0.2, 1.55, M.gold], [3.95, 0.05, 1.5, M.peach], [1.7, 1.45, 1.0, M.tan], [2.25, 1.15, 1.05, M.gold], [-0.45, 1.05, 1.15, M.peach],
    ];
    for (const [x, y, h, c] of outline) hex(s, X(x, h), y, h, null, c);
  };

  // ---- 1. Cover
  {
    const s = slide();
    page = 1;
    cluster(s);
    text(s, `${ORG} · MANAGEMENT REVIEW`, { x: 0.9, y: 2.62, w: 8.3, h: 0.32, size: 14, color: M.rust, bold: true, sp: 3 });
    text(s, "TACTICAL MEETING", { x: 0.9, y: 3.0, w: 8.6, h: 1.0, size: 58, color: M.brown, bold: true });
    text(s, g.title, { x: 0.9, y: 4.02, w: 8.6, h: 0.85, size: 42, color: M.brown });
    text(s, "Effort goals · Result goals · Individual results", { x: 0.9, y: 5.05, w: 8.3, h: 0.34, size: 15, color: M.muted });
  }

  // ---- 2. Media House: effort & result goals, at a glance
  {
    const s = slide();
    cluster(s, true);
    text(s, ORG, { x: 5.3, y: 1.55, w: 7.4, h: 0.4, size: 20, color: M.rust, bold: true, sp: 4, align: "right" });
    text(s, "EFFORT & RESULT GOALS", { x: 4.3, y: 1.98, w: 8.4, h: 0.95, size: 44, color: M.brown, bold: true, align: "right" });
    text(s, g.periods.map((x) => x.label).join("   ·   "), { x: 5.3, y: 2.95, w: 7.4, h: 0.34, size: 15, color: M.muted, align: "right" });
    const stats: [string, number | null, string][] = [
      ["Effort goals", g.effortEff, g.periods[0].label], ["Result goals", g.resultEff, g.periods[0].label], ["Individual results", g.peopleEff, "Average of everyone"],
    ];
    stats.forEach(([l, v, sub], i) => {
      const x = 5.3 + i * 2.52, [bg, fg] = band(v);
      rect(s, x, 3.85, 2.36, 1.95, M.card, 0.12);
      rect(s, x, 3.85, 2.36, 0.08, fg);
      text(s, l.toUpperCase(), { x: x + 0.22, y: 4.08, w: 1.95, h: 0.26, size: 11, color: M.muted, bold: true, sp: 1 });
      text(s, pct(v), { x: x + 0.22, y: 4.38, w: 1.95, h: 0.8, size: 40, color: fg, bold: true });
      // how far along: the track, and the part done
      rect(s, x + 0.22, 5.28, 1.92, 0.1, M.line, 0.05);
      if ((v ?? 0) > 0.01) rect(s, x + 0.22, 5.28, Math.max(0.1, 1.92 * Math.min(1, v ?? 0)), 0.1, fg, 0.05);
      text(s, sub, { x: x + 0.22, y: 5.44, w: 1.95, h: 0.26, size: 10.5, color: M.muted });
      void bg;
    });
  }

  // ---- 3. Effort and result goals, each period
  const COLS = [
    { k: "S.NO", x: 0.6, w: 0.7, a: "center" as const }, { k: "GOAL", x: 1.3, w: 2.85, a: "left" as const },
    { k: "TARGET", x: 4.15, w: 1.15, a: "center" as const }, { k: "ACTUAL", x: 5.3, w: 1.15, a: "center" as const },
    { k: "EFFICIENCY", x: 6.45, w: 1.45, a: "center" as const }, { k: "ACTION PLAN", x: 7.9, w: 3.65, a: "left" as const },
    { k: "DATE", x: 11.55, w: 1.18, a: "center" as const },
  ];
  const planLines = (t: string | null) => (t ? t.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 46)), 0) : 1);
  function goalTable(kind: "EFFORT" | "RESULT", per: MgmtPeriod) {
    const rows = kind === "EFFORT" ? per.effort : per.result;
    const title = `${ORG} ${kind} GOALS`;
    const label = per.key === "m" ? `${per.label} · full month` : per.label;
    // as many pages as the rows need; the last keeps room for the summary band
    const heights = rows.map((r) => Math.max(0.5, Math.min(1.6, planLines(r.plan) * 0.19 + 0.2)));
    const ROOM = 6.85 - 1.95, BAND = 0.95;
    const pages: number[][] = [[]];
    let used = 0;
    rows.forEach((_, i) => {
      if (used + heights[i] > ROOM && pages[pages.length - 1].length) { pages.push([]); used = 0; }
      pages[pages.length - 1].push(i);
      used += heights[i];
    });
    // the last page needs room for the band: move its last rows over to a page of their own
    const usedOn = (idx: number[]) => idx.reduce((t, i) => t + heights[i], 0);
    while (rows.length && usedOn(pages[pages.length - 1]) + BAND > ROOM) {
      const last = pages[pages.length - 1];
      const moved: number[] = [];
      while (last.length > 1 && usedOn(last) + BAND > ROOM) moved.unshift(last.pop()!);
      if (!moved.length) break;
      pages.push(moved);
    }
    // then spread the rows evenly over that many pages (no last page of two rows)
    if (pages.length > 1) {
      const n = pages.length, total = usedOn(rows.map((_, i) => i));
      const pack = (cap: number) => {
        const out: number[][] = [[]];
        let u = 0;
        rows.forEach((_, i) => {
          if (u + heights[i] > cap && out[out.length - 1].length) { out.push([]); u = 0; }
          out[out.length - 1].push(i);
          u += heights[i];
        });
        return out;
      };
      for (let cap = Math.max(...heights, (total + BAND) / n); cap <= ROOM + 1e-9; cap += 0.05) {
        const even = pack(cap);
        if (even.length <= n && usedOn(even[even.length - 1]) + BAND <= ROOM) { pages.splice(0, pages.length, ...even); break; }
      }
    }
    pages.forEach((idx, pi) => {
      const s = slide();
      head(s, pages.length > 1 ? `${title} (${pi + 1}/${pages.length})` : title, label);
      rect(s, 0.6, 1.4, 12.13, 0.55, M.peach, 0.06);
      for (const c of COLS) text(s, c.k, { x: c.x + 0.08, y: 1.4, w: c.w - 0.16, h: 0.55, size: 11.5, color: M.rust, bold: true, align: c.a, valign: "middle", sp: 0.5 });
      if (!rows.length) {
        text(s, kind === "RESULT" ? "No result goals for this month yet — set them in Goals › Lead goals." : "No goals were set for this period.",
          { x: 0.85, y: 2.25, w: 11.5, h: 0.4, size: 15, color: M.muted });
      }
      let y = 1.95;
      idx.forEach((i, n) => {
        const r = rows[i], h = heights[i];
        rect(s, 0.6, y, 12.13, h, n % 2 ? M.row2 : M.card);
        const mid = y + h / 2;
        const cell = (t: string, c: (typeof COLS)[number], size: number, color: string, bold = false) =>
          text(s, t, { x: c.x + 0.08, y: mid - 0.16, w: c.w - 0.16, h: 0.32, size, color, bold, align: c.a, valign: "middle" });
        cell(String(i + 1), COLS[0], 13, M.muted);
        text(s, r.name, { x: COLS[1].x + 0.08, y: y + 0.05, w: COLS[1].w - 0.16, h: h - 0.1, size: r.name.length > 24 ? 12 : 14, color: M.ink, bold: true, valign: "middle" });
        // a key result with no target that was still done: "No target", and achieved
        cell(r.extra ? "No target" : num(r.target), COLS[2], r.extra ? 12 : 14, r.extra ? M.muted : M.ink);
        cell(num(r.actual), COLS[3], 14, M.ink, true);
        const [bg, fg] = r.extra ? [M.greenBg, M.green] : band(r.eff);
        rect(s, COLS[4].x + 0.2, mid - 0.17, COLS[4].w - 0.4, 0.34, bg, 0.17);
        text(s, r.extra ? "Achieved" : pct(r.eff), { x: COLS[4].x + 0.2, y: mid - 0.17, w: COLS[4].w - 0.4, h: 0.34, size: 13, color: fg, bold: true, align: "center", valign: "middle" });
        text(s, r.plan ? cut(r.plan, 330) : "—", { x: COLS[5].x + 0.08, y: y + 0.08, w: COLS[5].w - 0.16, h: h - 0.16, size: r.plan ? 11 : 13, color: r.plan ? M.ink : M.muted, valign: "middle" });
        cell(r.date ?? "—", COLS[6], 12, r.date ? M.ink : M.muted, !!r.date);
        if (n) hline(s, 0.6, y, 12.13);
        y += h;
      });
      // the summary band, on the last page
      if (pi === pages.length - 1 && rows.length) {
        const ok = rows.filter((x) => x.actual != null);
        const t = ok.reduce((a, x) => a + x.target, 0);
        const eff = t ? ok.reduce((a, x) => a + Math.min(x.actual as number, x.target), 0) / t : null;
        // the no-target ones don't count in the efficiency or the "at 100%"; they're named beside it
        const scored = rows.filter((x) => !x.extra), extra = rows.length - scored.length;
        const met = scored.filter((x) => x.eff != null && x.eff >= 1).length;
        const by = Math.min(Math.max(y + 0.3, 6.0), 6.9 - 0.72);
        rect(s, 0.6, by, 12.13, 0.72, M.brown, 0.12);
        text(s, `${per.key === "m" ? "MONTHLY" : "PERIOD"} ${kind} EFFICIENCY — ${per.key === "m" ? g.monthShort.toUpperCase() : per.label.toUpperCase()}`,
          { x: 0.9, y: by, w: 7.4, h: 0.72, size: 16, color: M.cream, bold: true, valign: "middle", sp: 0.5 });
        text(s, `${met} of ${scored.length} at 100%${extra ? ` · ${extra} achieved with no target` : ""}`,
          { x: extra ? 6.6 : 8.2, y: by, w: extra ? 4.2 : 2.6, h: 0.72, size: extra ? 12 : 13, color: M.peach, valign: "middle", align: "right" });
        text(s, pct(eff), { x: 10.9, y: by, w: 1.6, h: 0.72, size: 30, color: M.peach, bold: true, valign: "middle", align: "right" });
      }
      footer(s, g.title);
    });
  }
  for (const per of g.periods) goalTable("EFFORT", per);
  for (const per of g.periods) goalTable("RESULT", per);

  // ---- 4. Each person's results, each half
  const IC = [
    { k: "S.NO", x: 0.6, w: 0.75, a: "center" as const }, { k: "GOALS", x: 1.35, w: 3.25, a: "left" as const },
    { k: "TARGET", x: 4.6, w: 1.35, a: "center" as const }, { k: "ACTUAL", x: 5.95, w: 1.35, a: "center" as const },
    { k: "EFFICIENCY", x: 7.3, w: 1.6, a: "center" as const },
  ];
  function person(q: MgmtPerson, label: string) {
    const s = slide();
    head(s, "INDIVIDUAL METRIX RESULT GOALS", label);
    rect(s, 0.6, 1.4, 8.3, 0.55, M.peach, 0.06);
    for (const c of IC) text(s, c.k, { x: c.x + 0.08, y: 1.4, w: c.w - 0.16, h: 0.55, size: 11.5, color: M.rust, bold: true, align: c.a, valign: "middle", sp: 0.5 });
    const n = q.rows.length + 1;
    const h = n > 9 ? Math.max(0.34, 4.6 / n) : 0.5;
    let y = 1.95;
    const line = (no: string, name: string, t: number, a: number, e: number, total = false, i = 0) => {
      rect(s, 0.6, y, 8.3, h, total ? "F3DCCB" : i % 2 ? M.row2 : M.card);
      const mid = y + h / 2;
      const cell = (txt: string, c: (typeof IC)[number], size: number, color: string, bold = false) =>
        text(s, txt, { x: c.x + 0.08, y: mid - 0.16, w: c.w - 0.16, h: 0.32, size, color, bold, align: c.a, valign: "middle" });
      cell(no, IC[0], 13, M.muted);
      cell(name, IC[1], total ? 14 : name.length > 22 ? 12 : 13.5, total ? M.brown : M.ink, true);
      cell(num(t), IC[2], 13.5, M.ink, total);
      cell(num(a), IC[3], 13.5, M.ink, true);
      const [bg, fg] = band(e);
      rect(s, IC[4].x + 0.22, mid - Math.min(0.17, h / 2 - 0.04), IC[4].w - 0.44, Math.min(0.34, h - 0.08), total ? fg : bg, 0.17);
      text(s, pct(e), { x: IC[4].x + 0.22, y: mid - 0.17, w: IC[4].w - 0.44, h: 0.34, size: 13, color: total ? "FFFFFF" : fg, bold: true, align: "center", valign: "middle" });
      if (i) hline(s, 0.6, y, 8.3);
      y += h;
    };
    q.rows.forEach((r, i) => line(String(i + 1), r.name, r.target, r.actual, r.eff, false, i));
    line("", "OVERALL", q.target, q.actual, q.eff, true, 1);
    // who, and how they did overall
    const [, fg] = band(q.eff);
    rect(s, 9.2, 1.4, 3.53, 4.25, M.card, 0.14);
    rect(s, 9.2, 1.4, 3.53, 0.1, M.rust);
    text(s, q.name, { x: 9.45, y: 1.68, w: 3.05, h: 0.85, size: q.name.length > 16 ? 20 : 26, color: M.rust, bold: true, valign: "middle" });
    text(s, q.designation, { x: 9.45, y: 2.55, w: 3.05, h: 0.3, size: 13, color: M.muted });
    hline(s, 9.45, 3.0, 3.05);
    text(s, "OVERALL EFFICIENCY", { x: 9.45, y: 3.2, w: 3.05, h: 0.26, size: 11, color: M.muted, bold: true, sp: 1 });
    text(s, pct(q.eff), { x: 9.45, y: 3.5, w: 3.05, h: 1.0, size: 54, color: fg, bold: true });
    s.addShape(p.ShapeType.roundRect, { x: 9.45, y: 4.62, w: 3.05, h: 0.12, fill: { color: M.line }, rectRadius: 0.06 });
    if (q.eff > 0.01) s.addShape(p.ShapeType.roundRect, { x: 9.45, y: 4.62, w: Math.max(0.12, 3.05 * Math.min(1, q.eff)), h: 0.12, fill: { color: fg }, rectRadius: 0.06 });
    const full = q.rows.filter((r) => r.eff >= 0.999).length;
    text(s, `${full} of ${q.rows.length} goals at 100% · ${num(q.actual)} of ${num(q.target)} done`, { x: 9.45, y: 4.9, w: 3.05, h: 0.5, size: 12, color: M.ink });
    footer(s, g.title);
  }
  for (const half of g.individuals) for (const q of half.people) person(q, half.label);

  // ---- 5. Thank you
  {
    const s = slide();
    cluster(s);
    text(s, "Thank you", { x: 0.9, y: 2.75, w: 8, h: 1.1, size: 60, color: M.brown, bold: true });
    text(s, `${ORG} · TACTICAL MEETING · ${g.title}`, { x: 0.9, y: 3.95, w: 8.3, h: 0.34, size: 15, color: M.muted, sp: 1 });
  }
  return p;
}

export type { MgmtRow };
