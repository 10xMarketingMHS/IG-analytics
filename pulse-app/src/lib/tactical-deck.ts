// The tactical meeting deck (Team › Report → Download PPT), laid out as the team's
// own deck ("Tactical Meeting — November 1–15 Review"): cover, team overview,
// where the gaps are, who delivered what, how we run each review, then each
// person's goal card and deviation detail, and the best pod (with its streak). Its numbers come from
// lib/tactical-report.ts. What draws it is passed in: pptxgenjs for the .pptx
// (loaded only when one is made), or lib/deck-recorder.ts, whose slides
// components/deck-view.tsx shows in Echo — the same slides either way.

import type { Report, ReportPerson, DeliveredRow } from "@/lib/tactical-report";

// the little of pptxgenjs the deck uses
export type DeckSlide = {
  background?: { color?: string };
  addText(text: unknown, options: Record<string, unknown>): unknown;
  addShape(type: string, options: Record<string, unknown>): unknown;
  // data: "image/jpeg;base64,…" for the .pptx; any picture address in Echo
  addImage(options: Record<string, unknown>): unknown;
};
// the best pod's picture: its own (Pods › Decorate), else an illustration in its colour
export type PodArt = { data: string; ratio: number };
export type DeckPres = {
  layout: string; title: string; author: string;
  ShapeType: { rect: string; roundRect: string; line: string; hexagon: string };
  addSlide(): DeckSlide;
};
type Pres = DeckPres;
type Slide = DeckSlide;
type Run = { text: string; options?: Record<string, unknown> };

// the deck's colours
const C = {
  navy: "14213D", navy2: "1C2B4A", amber: "E9A23B", cream: "F4F1EA", bg: "F2EFE8", card: "FDFCF9", row2: "F7F4EE",
  muted: "5F6573", foot: "8A8F98", footDark: "7E8798", light: "C9CED8", dim: "9AA3B5", place: "9AA0AB",
  green: "23895A", warn: "B8720F", red: "C8423B", blue: "2F6FB0", track: "E6E1D6", rule: "DCD6CA", ruleDark: "2C3B5E",
  greenBg: "DDEFE5", redBg: "F7E1DE", amberBg: "FBEBD0", brightGreen: "3FB37F", brightRed: "E0574F", salmon: "F4A39C",
  slate: "4A5878", hoursText: "E8E6E1", carry: "8FB8E8",
};
// Arial: the template's Inter isn't on most computers, and PowerPoint's stand-in wraps lines badly
const FONT = "Arial";
const W = 13.333;
const LEFT = 0.89, RIGHT = 12.45, INNER = RIGHT - LEFT;

const pct = (x: number) => `${Math.round(x * 100)}%`;
const num = (n: number) => String(Math.round(n * 10) / 10);
const tone = (x: number) => (x >= 0.8 ? C.green : x >= 0.5 ? C.warn : C.red);
const toneDark = (x: number) => (x >= 0.8 ? C.brightGreen : x >= 0.5 ? C.amber : C.brightRed);
const band = (x: number) => (x >= 0.8 ? "On track" : x >= 0.5 ? "Behind" : "Critical");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// a rough width of a line of text, in inches (bold runs a little wider)
const widthOf = (t: string, pt: number, bold = false) => t.length * pt * (bold ? 0.0077 : 0.0071);
const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);
// A name that has to stay in its box (a goal type, a person): the largest size from `pt` down to
// `min` that fits one line; else two lines, when the box is tall enough for them; else one line
// at `min`, cut short with "…" — so a long name ("Doctor / MHS Diabetes team Reel") never
// spills over the row under it.
function fitName(t: string, w: number, h: number, pt: number, min: number, bold = true): { t: string; size: number } {
  const room = w - 0.04, per = bold ? 0.0077 : 0.0071, lineH = (sz: number) => (sz / 72) * 1.22;
  for (let sz = pt; sz >= min; sz -= 0.5) if (widthOf(t, sz, bold) <= room) return { t, size: sz };
  for (let sz = pt; sz >= min; sz -= 0.5) if (2 * lineH(sz) <= h && widthOf(t, sz, bold) <= room * 1.85) return { t, size: sz };
  // cut at a word when one ends near the limit ("Doctor / MHS Diabetes team…", not "…team Re…")
  const n = Math.max(4, Math.floor(room / (min * per))), sp = t.lastIndexOf(" ", n - 1);
  return { t: sp > n - 10 && sp > 3 ? `${t.slice(0, sp).replace(/[\s/·,-]+$/, "")}…` : cut(t, n), size: min };
}

type TextOpts = {
  x: number; y: number; w: number; h: number; size: number; color: string;
  bold?: boolean; align?: "left" | "center" | "right"; valign?: "top" | "middle" | "bottom"; sp?: number; line?: number;
};
function text(s: Slide, t: string | Run[], o: TextOpts) {
  s.addText(t as never, {
    x: o.x, y: o.y, w: o.w, h: o.h, fontFace: FONT, fontSize: o.size, color: o.color, bold: !!o.bold,
    align: o.align ?? "left", valign: o.valign ?? "top", margin: 0, isTextBox: true,
    ...(o.sp ? { charSpacing: o.sp } : {}), ...(o.line ? { lineSpacingMultiple: o.line } : {}),
  });
}
const run = (t: string, o: Record<string, unknown> = {}): Run => ({ text: t, options: o });

function box(p: Pres, s: Slide, x: number, y: number, w: number, h: number, color: string, radius = 0) {
  s.addShape(radius ? p.ShapeType.roundRect : p.ShapeType.rect, { x, y, w, h, fill: { color }, ...(radius ? { rectRadius: radius } : {}) });
}
function rule(p: Pres, s: Slide, x: number, y: number, w: number, color: string) {
  s.addShape(p.ShapeType.line, { x, y, w, h: 0, line: { color, width: 0.75 } });
}
// a bar: its track and how far it's filled
function bar(p: Pres, s: Slide, x: number, y: number, w: number, x01: number, color: string, h = 0.11) {
  box(p, s, x, y, w, h, C.track, h / 2);
  const fw = Math.max(0, Math.min(1, x01)) * w;
  if (fw > 0.005) box(p, s, x, y, Math.max(fw, h), h, color, h / 2);
}
// a card with a coloured edge: on the left, or along the top
function card(p: Pres, s: Slide, x: number, y: number, w: number, h: number, edge: string | null, top = false, fill = C.card) {
  box(p, s, x, y, w, h, fill, 0.08);
  if (edge) top ? box(p, s, x, y, w, 0.06, edge) : box(p, s, x, y, 0.06, h, edge);
}

export function buildTacticalDeck(PptxCtor: new () => Pres, r: Report, art: PodArt | null = null): Pres {
  const p = new PptxCtor();
  p.layout = "LAYOUT_WIDE";
  p.title = `Tactical Meeting — ${r.monthLong.split(" ")[0]} ${r.range} Review`;
  p.author = r.org;
  const ORG = r.org.toUpperCase();
  const RANGE = `${r.monShort.toUpperCase()} ${r.range}`;            // NOV 1–15
  const RANGE_LONG = `${r.monthUpper} ${r.range}`;                     // NOVEMBER 1–15
  let page = 0;
  const footer = (s: Slide, dark = false) => {
    rule(p, s, LEFT, 6.62, INNER, dark ? C.ruleDark : C.rule);
    text(s, `${ORG} · TACTICAL MEETING · ${RANGE}`, { x: LEFT, y: 6.88, w: 8.6, h: 0.26, size: 12, color: dark ? C.footDark : C.foot, sp: 1 });
    text(s, String(page).padStart(2, "0"), { x: 11.0, y: 6.88, w: 1.45, h: 0.26, size: 12, color: dark ? C.footDark : C.foot, bold: true, align: "right" });
  };
  const slide = (dark = false) => {
    page++;
    const s = p.addSlide();
    s.background = { color: dark ? C.navy : C.bg };
    return s;
  };
  const heading = (s: Slide, title: string, right: string) => {
    text(s, title, { x: LEFT, y: 0.52, w: 7.5, h: 0.45, size: 24, color: C.navy, bold: true });
    text(s, right, { x: 7.0, y: 0.71, w: RIGHT - 7.0, h: 0.26, size: 12, color: C.muted, bold: true, sp: 1, align: "right" });
  };

  // ---- 1. Cover
  {
    const s = slide(true);
    page = 1;
    box(p, s, 0, 0, 0.08, 7.5, C.amber);
    box(p, s, 8.19, 0, W - 8.19, 7.5, C.navy2);
    text(s, `${ORG} · TACTICAL MEETING`, { x: 1.0, y: 1.48, w: 6.9, h: 0.3, size: 13, color: C.amber, bold: true, sp: 2.5 });
    text(s, `${r.monthUpper}\n${r.review === "h1" ? "FIRST" : "SECOND"}\nHALF`, { x: 1.0, y: 2.0, w: 7.0, h: 3.3, size: r.monthUpper.length > 8 ? 66 : 75, color: C.cream, bold: true, line: 0.88 });
    text(s, `Goals vs. achievement · ${r.range} ${r.monthLong} · approved tasks up to ${r.upTo}`,
      { x: 1.0, y: 5.35, w: 6.9, h: 0.75, size: 17, color: C.light });
    text(s, "TEAM ACHIEVEMENT", { x: 8.86, y: 1.63, w: 3.92, h: 0.3, size: 13, color: C.light, bold: true, sp: 2 });
    text(s, r.people.length ? pct(r.teamAdjusted) : "–", { x: 8.86, y: 1.9, w: 4.2, h: 1.8, size: 110, color: C.cream, bold: true });
    text(s, `Adjusted goal card · team goal & company task hours added to missed goals · before: ${pct(r.teamBefore)}`,
      { x: 8.86, y: 3.75, w: 3.92, h: 0.96, size: 16, color: C.light });
    text(s, `Average of ${plural(r.people.length, "person’s", "people’s")} goal scores`, { x: 8.86, y: 4.85, w: 3.92, h: 0.3, size: 14, color: C.light });
    text(s, `${plural(r.people.length, "team member")} · ${plural(r.missed, "goal")} to discuss`, { x: 8.86, y: 5.28, w: 3.92, h: 0.61, size: 15, color: C.cream, bold: true });
  }

  // ---- 2. Team overview (people on further pages when there are many)
  {
    const first = 11, more = 16;
    const pages: ReportPerson[][] = [r.people.slice(0, first)];
    for (let i = first; i < r.people.length; i += more) pages.push(r.people.slice(i, i + more));
    pages.forEach((list, pi) => {
      const s = slide();
      heading(s, pi ? "TEAM OVERVIEW (CONT.)" : "TEAM OVERVIEW", RANGE);
      let top = 1.08;
      if (!pi) {
        const stats: [string, string, string][] = [
          [pct(r.teamAdjusted), "Team adjusted goal card", C.navy],
          [pct(r.teamBefore), "Goal card before hours added", C.navy],
          [`${r.missed} of ${r.goals}`, "Goals not achieved", r.missed ? C.red : C.green],
          [String(r.onTrack), "People on track (80%+)", C.green],
        ];
        stats.forEach(([v, l, c], i) => {
          const x = LEFT + i * 2.93;
          card(p, s, x, 1.08, 2.76, 1.2, c);
          text(s, v, { x: x + 0.28, y: 1.23, w: 2.33, h: 0.42, size: 26, color: c, bold: true });
          text(s, l, { x: x + 0.28, y: 1.66, w: 2.33, h: 0.5, size: 12, color: C.muted });
        });
        top = 2.41;
      }
      const step = 0.305, y0 = top + 0.48;
      card(p, s, LEFT, top, INNER, 0.48 + Math.max(1, list.length) * step + 0.2, null);
      text(s, "Adjusted goal card by person · On track 80%+ · Behind 50–79% · Critical below 50%", { x: 1.14, y: top + 0.17, w: 11.2, h: 0.31, size: 12, color: C.muted });
      if (!r.people.length) text(s, "No goals were set for this review.", { x: 1.14, y: y0, w: 8, h: 0.3, size: 13, color: C.muted });
      list.forEach((q, i) => {
        const y = y0 + i * step, c = tone(q.adjusted);
        const nm = fitName(q.name, 2.72, 0.28, 13, 10);
        text(s, nm.t, { x: 1.14, y, w: 2.72, h: 0.28, size: nm.size, color: C.navy, bold: true });
        bar(p, s, 3.94, y + 0.075, 3.89, q.adjusted, c);
        text(s, pct(q.adjusted), { x: 7.94, y: y - 0.01, w: 0.75, h: 0.3, size: 14, color: c, bold: true, align: "right" });
        text(s, `Goal card ${pct(q.goalCard)}`, { x: 8.86, y: y + 0.02, w: 1.86, h: 0.24, size: 11, color: C.muted });
        text(s, band(q.adjusted), { x: 10.83, y: y + 0.01, w: 1.4, h: 0.26, size: 12, color: c, bold: true });
      });
      footer(s);
    });
  }

  // ---- 3. Where the gaps are
  {
    const s = slide();
    heading(s, "WHERE THE GAPS ARE", "BY GOAL TYPE · WEAKEST FIRST");
    const rows = r.gaps.slice(0, 20);
    const step = rows.length > 15 ? Math.max(0.2, 4.1 / rows.length) : 0.265;
    const h = Math.max(0.6, rows.length * step + 0.32);
    card(p, s, LEFT, 1.11, INNER, h, null);
    if (!rows.length) text(s, "Every goal type met its team target.", { x: 1.14, y: 1.3, w: 9, h: 0.3, size: 13, color: C.green, bold: true });
    rows.forEach((g, i) => {
      const y = 1.28 + i * step, c = tone(g.x);
      const nm = fitName(g.name, 2.6, Math.min(0.26, step), 12, 9);
      text(s, nm.t, { x: 1.14, y, w: 2.6, h: 0.26, size: nm.size, color: C.navy, bold: true });
      bar(p, s, 3.84, y + 0.065, 3.44, g.x, c);
      text(s, pct(g.x), { x: 7.39, y: y - 0.01, w: 0.68, h: 0.28, size: 13, color: c, bold: true });
      text(s, `${num(g.done)} / ${num(g.target)}`, { x: 8.24, y, w: 1.1, h: 0.26, size: 12, color: C.muted });
      text(s, `${num(g.pending)} pending`, { x: 9.44, y, w: 1.3, h: 0.26, size: 12, color: C.muted });
      const pill = `${g.short} short`;
      const pw = widthOf(pill, 12, true) + 0.2;
      box(p, s, 10.79, y - 0.01, pw, 0.26, C.redBg, 0.05);
      text(s, pill, { x: 10.79, y: y - 0.01, w: pw, h: 0.26, size: 12, color: C.red, bold: true, align: "center", valign: "middle" });
    });
    const more = r.gaps.length - rows.length;
    const note = [
      "Achieved % counts each person only up to their own target.",
      `Done = approved tasks finished in ${r.rangeMon}${r.through ? ` (up to ${r.through})` : ""}.`,
      more > 0 ? `${more} more goal types short.` : "",
      r.met.length ? `All met: ${r.met.map((g) => `${g.name} ${num(g.done)} / ${num(g.target)}`).join(" · ")}.` : "",
      r.companyTasks ? `Company tasks: ${r.companyTasks} done · ${num(r.companyHours)} h.` : "",
    ].filter(Boolean).join(" ");
    text(s, note, { x: LEFT, y: 1.11 + h + 0.15, w: INNER, h: Math.min(1.0, 6.45 - (1.11 + h + 0.15)), size: 11, color: C.muted });
    footer(s);
  }

  // ---- 4. Who delivered what (as many pages as it takes)
  {
    const CHIP_X = 5.46, CHIP_END = 12.28, CHIP_H = 0.27, CHIP_STEP = 0.31, CHIP_PT = 11.5, MAX_LINES = 4;
    type Placed = { row: DeliveredRow; chips: { x: number; line: number; w: number; c: DeliveredRow["chips"][number] | null; more?: number }[]; lines: number; h: number };
    const placed: Placed[] = r.delivered.map((row) => {
      const out: Placed["chips"] = [];
      let x = CHIP_X, line = 0;
      for (let i = 0; i < row.chips.length; i++) {
        const c = row.chips[i];
        const w = widthOf(`${c.text} · ${Math.round(c.pct * 100)}%`, CHIP_PT, true) + 0.22;
        if (x + w > CHIP_END && x > CHIP_X) { line++; x = CHIP_X; }
        if (line >= MAX_LINES) {
          // no room for the rest: "+N more" takes the last chip's place
          const last = out.pop()!;
          out.push({ x: last.x, line: last.line, w: 0.9, c: null, more: row.chips.length - i + 1 });
          break;
        }
        out.push({ x, line, w, c });
        x += w + 0.04;
      }
      const lines = Math.max(1, (out.length ? Math.max(...out.map((o) => o.line)) : 0) + 1);
      // a long type name takes two lines ("Student Testimonial Reel")
      const nameLines = widthOf(row.name, 12, true) > 1.5 ? 2 : 1;
      return { row, chips: out, lines, h: Math.max(0.46, lines * CHIP_STEP + 0.14, nameLines * 0.21 + 0.2) };
    });
    const TOP = 1.6, BOTTOM = 6.4;
    const pack = (cap: number) => {
      const out: Placed[][] = [[]];
      let used = 0;
      for (const pl of placed) {
        if (used + pl.h > cap && out[out.length - 1].length) { out.push([]); used = 0; }
        out[out.length - 1].push(pl);
        used += pl.h;
      }
      return out;
    };
    // as few pages as fit, with the rows spread evenly over them (no page of one row)
    const most = BOTTOM - TOP, fewest = pack(most).length;
    let cap = Math.min(most, placed.reduce((t, x) => t + x.h, 0) / fewest);
    let pages = pack(cap);
    while (pages.length > fewest && cap < most) { cap = Math.min(most, cap + 0.05); pages = pack(cap); }
    pages.forEach((list, pi) => {
      const s = slide();
      text(s, `TEAM GOALS · ${RANGE}`, { x: LEFT, y: 0.44, w: 5.5, h: 0.26, size: 12, color: C.amber, bold: true, sp: 1.5 });
      text(s, [run("WHO DELIVERED WHAT "), ...(pages.length > 1 ? [run(`${pi + 1}/${pages.length}`, { color: C.muted })] : [])],
        { x: LEFT, y: 0.72, w: 7.4, h: 0.44, size: 26, color: C.navy, bold: true });
      text(s, "Team target = everyone’s individual targets added up\nEach name: count done · % of the team target",
        { x: 8.3, y: 0.71, w: RIGHT - 8.3, h: 0.46, size: 11, color: C.muted, align: "right" });
      text(s, "JOB TYPE", { x: LEFT, y: 1.23, w: 1.65, h: 0.22, size: 10, color: C.muted, bold: true, sp: 1 });
      text(s, "TEAM", { x: 2.56, y: 1.23, w: 0.9, h: 0.22, size: 10, color: C.muted, bold: true, sp: 1, align: "right" });
      text(s, "ACHIEVED", { x: 3.74, y: 1.23, w: 1.4, h: 0.22, size: 10, color: C.muted, bold: true, sp: 1 });
      text(s, [run("CONTRIBUTORS   ", { color: C.muted }), run("■ met own target   ", { color: C.green }), run("■ below own target   ", { color: C.red }), run("■ extra, not on own card", { color: C.warn })],
        { x: 5.29, y: 1.23, w: 7.2, h: 0.22, size: 10, color: C.muted, bold: true, sp: 1 });
      const hAll = list.reduce((t, x) => t + x.h, 0);
      card(p, s, LEFT, 1.54, INNER, Math.max(0.5, hAll + 0.12), null);
      if (!list.length) text(s, "No goals were set for this review.", { x: 1.06, y: 1.75, w: 8, h: 0.3, size: 13, color: C.muted });
      let y = 1.6;
      list.forEach((pl, i) => {
        const { row } = pl, mid = y + pl.h / 2, c = tone(Math.min(1, row.x));
        if (i) rule(p, s, 1.06, y, 11.22, C.track);
        text(s, row.name, { x: 1.06, y: y + 0.06, w: 1.62, h: pl.h - 0.12, size: 12, color: C.navy, bold: true, valign: "middle" });
        text(s, `${num(row.done)} / ${num(row.target)}`, { x: 2.5, y: mid - 0.13, w: 1.11, h: 0.26, size: 12, color: C.navy, bold: true, align: "right" });
        bar(p, s, 3.74, mid - 0.055, 0.69, row.x, c);
        text(s, pct(Math.min(row.x, 1)), { x: 4.5, y: row.carry ? mid - 0.22 : mid - 0.13, w: 0.85, h: 0.26, size: 12, color: c, bold: true });
        if (row.carry) text(s, `+${num(row.carry)} → ${r.next}`, { x: 4.5, y: mid + 0.04, w: 0.95, h: 0.2, size: 9, color: C.blue, bold: true });
        const chipsTop = y + (pl.h - (pl.lines * CHIP_STEP - (CHIP_STEP - CHIP_H))) / 2;
        for (const ch of pl.chips) {
          const cy = chipsTop + ch.line * CHIP_STEP;
          if (!ch.c) {
            box(p, s, ch.x, cy, ch.w, CHIP_H, C.track, 0.05);
            text(s, `+${ch.more} more`, { x: ch.x, y: cy, w: ch.w, h: CHIP_H, size: 10, color: C.muted, bold: true, align: "center", valign: "middle" });
            continue;
          }
          const [bg, fg] = ch.c.kind === "met" ? [C.greenBg, C.green] : ch.c.kind === "extra" ? [C.amberBg, C.warn] : [C.redBg, C.red];
          box(p, s, ch.x, cy, ch.w, CHIP_H, bg, 0.05);
          text(s, [run(ch.c.text, { bold: true, color: fg }), run(` · ${Math.round(ch.c.pct * 100)}%`, { color: C.navy })],
            { x: ch.x, y: cy, w: ch.w, h: CHIP_H, size: CHIP_PT, color: C.navy, align: "center", valign: "middle" });
        }
        y += pl.h;
      });
      footer(s);
    });
  }

  // ---- 5. How we run each review
  {
    const s = slide(true);
    text(s, "HOW WE RUN EACH REVIEW", { x: LEFT, y: 1.28, w: 11.9, h: 0.28, size: 13, color: C.amber, bold: true, sp: 2 });
    text(s, "FOR EVERY GOAL NOT ACHIEVED", { x: LEFT, y: 1.59, w: 11.9, h: 0.7, size: 42, color: C.cream, bold: true });
    const steps: [string, string, string][] = [
      ["PROBLEM", "What exactly went wrong? What blocked the work?", C.brightRed],
      ["SOLUTION", "What will remove that blocker?", C.amber],
      ["ACTION PLAN", "What will be done, by whom, and by when?", C.brightGreen],
    ];
    steps.forEach(([t, d, c], i) => {
      const x = [0.89, 4.81, 8.74][i];
      card(p, s, x, 2.51, 3.7, 2.73, c, false, C.navy2);
      text(s, `0${i + 1}`, { x: x + 0.39, y: 2.79, w: 3.07, h: 0.91, size: 55, color: c, bold: true });
      text(s, t, { x: x + 0.39, y: 3.75, w: 3.07, h: 0.46, size: 26, color: C.cream, bold: true });
      text(s, d, { x: x + 0.39, y: 4.32, w: 3.07, h: 0.7, size: 15, color: C.light });
    });
    text(s, "Each person walks through their goal slide, then goes through their deviation page together with us.",
      { x: LEFT, y: 5.48, w: 11.9, h: 0.32, size: 15, color: C.light });
    footer(s, true);
  }

  // ---- 6. Each person: their goal card, then their deviation detail
  for (const q of r.people) {
    personCard(q);
    if (q.deviation.length) deviation(q);
  }

  function personCard(q: ReportPerson) {
    const s = slide();
    text(s, [q.designation.toUpperCase(), q.code.toUpperCase(), RANGE_LONG].filter(Boolean).join(" · "),
      { x: LEFT, y: 0.42, w: 6.1, h: 0.26, size: 12, color: C.muted, bold: true, sp: 1.5 });
    text(s, q.name.toUpperCase(), { x: LEFT, y: 0.67, w: 6.15, h: 0.5, size: q.name.length > 20 ? 23 : 28, color: C.navy, bold: true });
    text(s, `${plural(q.lines.length, "goal")} on the card · ${plural(q.missed, "goal")} not achieved`, { x: LEFT, y: 1.15, w: 6.1, h: 0.28, size: 13, color: C.muted });
    // goal card → adjusted goal card
    box(p, s, 7.13, 0.44, 5.32, 0.93, C.navy, 0.08);
    text(s, "GOAL CARD", { x: 7.35, y: 0.6, w: 1.11, h: 0.22, size: 10, color: C.dim, bold: true, sp: 1 });
    text(s, pct(q.goalCard), { x: 7.35, y: 0.82, w: 1.1, h: 0.42, size: 24, color: C.cream, bold: true });
    text(s, "→", { x: 8.47, y: 0.71, w: 0.33, h: 0.42, size: 20, color: C.dim });
    text(s, "ADJUSTED GOAL CARD", { x: 8.91, y: 0.55, w: 1.98, h: 0.22, size: 10, color: C.amber, bold: true, sp: 1 });
    text(s, pct(q.adjusted), { x: 8.91, y: 0.73, w: 1.98, h: 0.6, size: 36, color: toneDark(q.adjusted), bold: true });
    text(s, band(q.adjusted), { x: 10.96, y: 0.56, w: 1.4, h: 0.26, size: 12, color: toneDark(q.adjusted), bold: true });
    const added = [q.teamHours > 0 ? `+${num(q.teamHours)} h team goal` : "", q.companyHours > 0 ? `+${num(q.companyHours)} h company task` : ""].filter(Boolean);
    (added.length ? added : ["No hours to add"]).forEach((t, i) =>
      text(s, t, { x: 10.96, y: 0.84 + i * 0.22, w: 1.45, h: 0.22, size: 10, color: C.dim }));

    // individual goal
    text(s, "INDIVIDUAL GOAL", { x: 0.92, y: 1.51, w: 1.9, h: 0.26, size: 12, color: C.navy, bold: true, sp: 1 });
    text(s, [run(`${q.achievedCount} of ${q.lines.length} goals achieved · average of all goals = `, { color: C.muted }), run(pct(q.goalCard), { color: C.warn }), run(` · ${num(q.hoursDone)} h done`, { color: C.navy })],
      { x: 2.82, y: 1.53, w: 5.9, h: 0.24, size: 11, color: C.muted, bold: true });
    const cols: [string, number, number, "left" | "right" | "center"][] = [
      ["GOAL", 1.06, 1.4, "left"], ["TARGET", 2.4, 0.78, "right"], ["DONE", 3.22, 0.5, "right"], ["HOURS", 3.76, 0.68, "right"],
      ["+ CREDIT", 4.46, 0.8, "center"], ["ADJ. COUNT", 5.2, 0.94, "center"], ["ADJUSTED", 6.16, 1.0, "left"], ["TEAM %", 7.22, 1.4, "left"],
    ];
    for (const [l, x, w, a] of cols) text(s, l, { x, y: 1.83, w, h: 0.22, size: 9.5, color: C.muted, bold: true, sp: 0.3, align: a });
    const n = q.lines.length;
    const step = n > 9 ? Math.max(0.28, 3.67 / n) : 0.4, rh = step - 0.05;
    q.lines.forEach((l, i) => {
      const y = 2.11 + i * step, mid = y + rh / 2;
      card(p, s, LEFT, y, 7.81, rh, l.achieved ? C.green : C.red);
      const nm = fitName(l.name, 1.52, rh, 13, 9);
      text(s, nm.t, { x: 1.06, y, w: 1.52, h: rh, size: nm.size, color: C.navy, bold: true, valign: "middle" });
      const cell = (t: string, x: number, w: number, size: number, color: string, bold = false, align: "right" | "center" | "left" = "right") =>
        text(s, t, { x, y: mid - 0.15, w, h: 0.3, size, color, bold, align, valign: "middle" });
      cell(num(l.target), 2.6, 0.58, 13, C.muted);
      cell(num(l.done), 3.22, 0.5, 13, C.navy, true);
      cell(l.ownHours ? `${num(l.ownHours)} h` : "0 h", 3.76, 0.68, 12, C.blue, true);
      cell(l.creditHours ? `+${num(l.creditHours)} h` : "—", 4.5, 0.72, 11.5, C.warn, true, "center");
      cell(num(l.adjCount), 5.24, 0.86, 13, l.adjCount > l.done ? C.green : C.navy, true, "center");
      bar(p, s, 6.16, mid - 0.055, 0.44, l.adjX, tone(l.adjX));
      cell(pct(l.adjX), 6.64, 0.56, 12, tone(l.adjX), true, "left");
      if (l.teamPct != null) text(s, [run(pct(l.teamPct), { bold: true, color: C.navy }), run(` of ${num(l.teamTarget)}`, { color: C.muted })],
        { x: 7.22, y: mid - 0.13, w: 1.42, h: 0.26, size: 11.5, color: C.muted, valign: "middle" });
    });

    // the right column: rows for the team goal and the company tasks, shared fairly
    const over = q.over;
    const ROWS = 7;
    let teamFit = Math.max(1, over.length), taskFit = Math.max(1, q.tasks.length);
    while (teamFit + taskFit > ROWS) {
      if (teamFit >= taskFit && teamFit > 2) teamFit--;
      else if (taskFit > 2) taskFit--;
      else teamFit--;
    }
    // a "+N more" line takes the last row
    const teamRows = over.length > teamFit ? over.slice(0, teamFit - 1) : over;
    const teamH = 0.86 + Math.max(1, teamRows.length + (over.length > teamRows.length ? 1 : 0)) * 0.37;
    card(p, s, 8.89, 1.51, 3.56, teamH, C.warn, true);
    text(s, "TEAM GOAL", { x: 9.06, y: 1.7, w: 1.4, h: 0.26, size: 12, color: C.warn, bold: true, sp: 1 });
    text(s, `${num(q.teamHours)} h used`, { x: 10.5, y: 1.71, w: 1.78, h: 0.24, size: 11, color: C.muted, bold: true, align: "right" });
    text(s, q.teamShare != null
      ? [run(pct(q.teamShare), { bold: true, color: C.warn }), run(" of the team goal hours used", { color: C.muted })]
      : over.some((o) => o.used) ? "Used by the team, with no hours in the guide" : "Nothing of theirs filled a missed goal",
      { x: 9.06, y: 1.98, w: 3.32, h: 0.26, size: 11.5, color: C.muted });
    let ty = 2.33;
    if (!over.length) {
      rule(p, s, 9.06, ty - 0.03, 3.22, C.track);
      text(s, "No work beyond their own goals", { x: 9.06, y: ty + 0.03, w: 3.22, h: 0.26, size: 11.5, color: C.muted });
    }
    for (const o of teamRows) {
      rule(p, s, 9.06, ty - 0.03, 3.22, C.track);
      const right: Run[] = [];
      if (o.used) right.push(run(`${num(o.used)} used`, { bold: true, color: C.warn }));
      if (o.carried) right.push(run(`${right.length ? " · " : ""}+${num(o.carried)} → ${r.next}`, { bold: true, color: C.blue }));
      const rightW = Math.max(0.2, widthOf(right.map((x) => x.text).join("") || "—", 10.5, true) + 0.05);
      // the name gets what's left of the line, cut short to stay on one line
      const suffix = ` +${num(o.over)} over`;
      const nameRoom = 3.22 - rightW - 0.12 - widthOf(suffix, 11, true);
      text(s, [run(cut(o.name, Math.max(6, Math.floor(nameRoom / (11 * 0.0077)))), { bold: true, color: C.navy }), run(` +${num(o.over)}`, { bold: true, color: C.navy }), run(" over", { color: C.muted })],
        { x: 9.06, y: ty + 0.03, w: 3.22 - rightW - 0.06, h: 0.26, size: 11, color: C.navy });
      text(s, right.length ? right : "—", { x: 12.28 - rightW, y: ty + 0.03, w: rightW, h: 0.26, size: 10.5, color: C.muted, align: "right" });
      ty += 0.37;
    }
    if (over.length > teamRows.length) {
      rule(p, s, 9.06, ty - 0.03, 3.22, C.track);
      text(s, `+${over.length - teamRows.length} more types`, { x: 9.06, y: ty + 0.03, w: 3.22, h: 0.26, size: 11, color: C.muted });
    }

    // company tasks
    const coY = 1.51 + teamH + 0.12;
    const tasks = q.tasks.length > taskFit ? q.tasks.slice(0, taskFit - 1) : q.tasks;
    const coH = 0.55 + Math.max(1, tasks.length + (q.tasks.length > tasks.length ? 1 : 0)) * 0.37;
    card(p, s, 8.89, coY, 3.56, coH, C.slate, true);
    text(s, "COMPANY TASK", { x: 9.06, y: coY + 0.18, w: 1.7, h: 0.26, size: 12, color: C.slate, bold: true, sp: 1 });
    const taskCount = q.tasks.reduce((t, x) => t + x.count, 0);
    text(s, `${plural(taskCount, "task")} · ${num(q.companyHours)} h`, { x: 10.5, y: coY + 0.19, w: 1.78, h: 0.24, size: 11, color: C.muted, bold: true, align: "right" });
    let cy = coY + 0.5;
    if (!q.tasks.length) {
      rule(p, s, 9.06, cy - 0.03, 3.22, C.track);
      text(s, "No company tasks in this review", { x: 9.06, y: cy + 0.03, w: 3.22, h: 0.26, size: 11.5, color: C.muted });
    }
    for (const t of tasks) {
      rule(p, s, 9.06, cy - 0.03, 3.22, C.track);
      text(s, cut(t.title, 27), { x: 9.06, y: cy + 0.03, w: 2.5, h: 0.26, size: 11.5, color: C.navy });
      text(s, [run(`${t.count}`, { bold: true, color: C.navy }), run(` · ${num(t.hours)} h`, { color: C.muted })], { x: 11.5, y: cy + 0.03, w: 0.78, h: 0.26, size: 11.5, color: C.navy, align: "right" });
      cy += 0.37;
    }
    if (q.tasks.length > tasks.length) {
      rule(p, s, 9.06, cy - 0.03, 3.22, C.track);
      const rest = q.tasks.slice(tasks.length);
      text(s, `+${plural(rest.reduce((t, x) => t + x.count, 0), "more task")} · ${num(rest.reduce((t, x) => t + x.hours, 0))} h`, { x: 9.06, y: cy + 0.03, w: 3.22, h: 0.26, size: 11, color: C.muted });
    }

    // hours check
    box(p, s, LEFT, 5.88, INNER, 0.43, C.navy, 0.08);
    text(s, "HOURS CHECK", { x: 1.08, y: 5.97, w: 1.5, h: 0.26, size: 12, color: C.amber, bold: true, sp: 1 });
    const hc: Run[] = q.shortHours > 0
      ? [run("Shortfall "), run(`${num(q.shortHours)} h`, { bold: true }), run(" − team goal "), run(`${num(q.teamHours)} h`, { bold: true, color: C.amber }),
        run(" − company task "), run(`${num(q.companyHours)} h`, { bold: true, color: C.amber }), run(" = "),
        run(q.stillShortHours > 0 ? `${num(q.stillShortHours)} h still short` : "all covered", { bold: true })]
      : [run("Every goal met with their own work — no shortfall")];
    if (q.carriedHours > 0) hc.push(run(` · +${num(q.carriedHours)} h → ${r.next}`, { color: C.carry }));
    text(s, hc, { x: 2.68, y: 5.96, w: 7.6, h: 0.28, size: 12.5, color: C.hoursText });
    if (q.deviation.length) text(s, "Deviation page next →", { x: 10.2, y: 5.97, w: 2.1, h: 0.26, size: 12, color: C.salmon, bold: true, align: "right" });
    footer(s);
  }

  function deviation(q: ReportPerson) {
    // each row as tall as its longest answer; pages as they fill
    const COLS = [{ x: 3.17, w: 2.94 }, { x: 6.31, w: 2.94 }, { x: 9.45, w: 2.9 }];
    const charsPerLine = (w: number, pt: number) => Math.max(10, Math.floor(w / (pt * 0.0071)));
    const linesOf = (t: string, w: number, pt: number) => t.split(/\n/).reduce((s, para) => s + Math.max(1, Math.ceil(para.length / charsPerLine(w, pt))), 0);
    const MAX_ROW = 4.4;
    const rows = q.deviation.map((d) => {
      // the action plan ends with its date, when they gave one
      const by = d.due ? `By ${new Date(`${d.due}T00:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : null;
      const cells = [d.problem, d.solution, d.actionPlan && by ? `${d.actionPlan}\n${by}` : d.actionPlan];
      let pt = 12;
      const need = (sz: number) => Math.max(...cells.map((t, i) => (t ? linesOf(t, COLS[i].w, sz) : 1))) * sz * 0.0175 + 0.25;
      if (need(pt) > MAX_ROW) pt = 10.5;
      const nameLines = Math.ceil(d.name.length / 18);
      const h = Math.min(MAX_ROW, Math.max(0.73, need(pt), nameLines * 0.26 + 0.45));
      // what can't fit is cut, with an ellipsis
      const maxChars = (i: number) => Math.floor(((h - 0.22) / (pt * 0.0175)) * charsPerLine(COLS[i].w, pt));
      return { d, h, pt, cells: cells.map((t, i) => (t ? cut(t, maxChars(i)) : null)) };
    });
    const TOP = 1.71, BOTTOM = 6.45;
    const pages: (typeof rows)[] = [[]];
    let used = 0;
    for (const row of rows) {
      if (used + row.h > BOTTOM - TOP && pages[pages.length - 1].length) { pages.push([]); used = 0; }
      pages[pages.length - 1].push(row);
      used += row.h;
    }
    const missedCount = q.deviation.filter((d) => !Number.isNaN(d.target)).length;
    pages.forEach((list, pi) => {
      const s = slide();
      text(s, `DEVIATION DETAIL · ${RANGE_LONG}${pages.length > 1 ? ` · ${pi + 1}/${pages.length}` : ""}`, { x: LEFT, y: 0.44, w: 7, h: 0.26, size: 12, color: C.red, bold: true, sp: 1.5 });
      text(s, q.name.toUpperCase(), { x: LEFT, y: 0.69, w: 8.2, h: 0.56, size: q.name.length > 22 ? 26 : 32, color: C.navy, bold: true });
      const pill = `${plural(missedCount, "goal")} not achieved · ${num(q.pendingTotal)} pending`;
      const pw = widthOf(pill, 12, true) + 0.36;
      box(p, s, RIGHT - pw, 0.82, pw, 0.34, C.redBg, 0.06);
      text(s, pill, { x: RIGHT - pw, y: 0.82, w: pw, h: 0.34, size: 12, color: C.red, bold: true, align: "center", valign: "middle" });
      box(p, s, LEFT, 1.33, INNER, 0.38, C.navy);
      ["GOAL", "PROBLEM", "SOLUTION", "ACTION PLAN"].forEach((l, i) =>
        text(s, l, { x: [1.08, 3.17, 6.31, 9.44][i], y: 1.41, w: 2.9, h: 0.24, size: 11, color: C.cream, bold: true, sp: 1 }));
      let y = TOP;
      list.forEach((row, i) => {
        box(p, s, LEFT, y, INNER, row.h, i % 2 ? C.row2 : C.card);
        box(p, s, LEFT, y, 0.05, row.h, C.red);
        for (const x of [3.03, 6.17, 9.31]) s.addShape(p.ShapeType.line, { x, y, w: 0, h: row.h, line: { color: C.track, width: 0.75 } });
        text(s, row.d.name, { x: 1.08, y: y + 0.11, w: 1.86, h: row.h - 0.45, size: 13, color: C.navy, bold: true });
        if (!Number.isNaN(row.d.target)) {
          text(s, [run(`${num(row.d.done)} of ${num(row.d.target)} · `, { color: C.muted }), run(`${num(row.d.pending)} pending`, { bold: true, color: C.red })],
            { x: 1.08, y: y + row.h - 0.36, w: 1.9, h: 0.25, size: 11.5, color: C.muted });
        } else {
          text(s, "Across all their goals", { x: 1.08, y: y + row.h - 0.36, w: 1.9, h: 0.25, size: 11.5, color: C.muted });
        }
        row.cells.forEach((t, ci) => text(s, t ?? "Not written yet", { x: COLS[ci].x, y: y + 0.11, w: COLS[ci].w, h: row.h - 0.2, size: t ? row.pt : 12, color: t ? C.navy : C.place }));
        y += row.h;
      });
      footer(s);
    });
  }

  // ---- 7. The best pod: its score, its people, how many reviews in a row, its picture
  if (r.best) {
    const { pod, others, streak } = r.best;
    const s = slide(true);
    text(s, `BEST POD · ${RANGE}`, { x: LEFT, y: 0.67, w: 7, h: 0.26, size: 12.5, color: C.amber, bold: true, sp: 2 });
    text(s, pod.name.toUpperCase(), { x: LEFT, y: 0.98, w: 7.0, h: 0.8, size: pod.name.length > 16 ? 34 : 44, color: C.cream, bold: true });
    // the streak
    const streakText = `STREAK · ${streak === 1 ? "1 REVIEW" : `${streak} REVIEWS IN A ROW`}`;
    // its width: the letters, the 1 pt between each, and room either side
    const sw = widthOf(streakText, 13, true) + (streakText.length * 1) / 72 + 0.6;
    box(p, s, LEFT, 1.95, sw, 0.46, C.amber, 0.23);
    text(s, streakText, { x: LEFT, y: 1.95, w: sw, h: 0.46, size: 13, color: C.navy, bold: true, sp: 1, align: "center", valign: "middle" });
    if (streak === 1) text(s, "Best this review — a new run starts", { x: LEFT + sw + 0.18, y: 1.95, w: 3.6, h: 0.46, size: 12, color: C.light, valign: "middle" });
    // its score
    text(s, pct(pod.score), { x: LEFT, y: 2.62, w: 3.2, h: 1.15, size: 72, color: toneDark(pod.score), bold: true });
    text(s, "Pod adjusted goal card", { x: 4.2, y: 2.86, w: 3.6, h: 0.32, size: 16, color: C.cream, bold: true });
    text(s, `Average of its ${plural(pod.people.length, "person’s", "people’s")} goal scores · before hours added: ${pct(pod.before)}`,
      { x: 4.2, y: 3.2, w: 3.5, h: 0.62, size: 12.5, color: C.light });
    // its people
    text(s, "ITS PEOPLE", { x: LEFT, y: 4.05, w: 3, h: 0.24, size: 11, color: C.dim, bold: true, sp: 1.5 });
    let px = LEFT, py = 4.36;
    for (const m of pod.people.slice(0, 10)) {
      const label = `${m.name}${m.lead ? " · lead" : ""}`;
      const w = widthOf(`${label} ${pct(m.adjusted)}`, 12, true) + 0.4;
      if (px + w > 7.7 && px > LEFT) { px = LEFT; py += 0.42; }
      if (py > 5.2) break;
      box(p, s, px, py, w, 0.34, C.navy2, 0.08);
      text(s, [run(label, { color: C.cream }), run(`  ${pct(m.adjusted)}`, { color: toneDark(m.adjusted) })],
        { x: px, y: py, w, h: 0.34, size: 12, color: C.cream, bold: true, align: "center", valign: "middle" });
      px += w + 0.1;
    }
    // its picture, whole, in a frame
    if (art) {
      const fx = 8.15, fy = 0.75, fw = 4.3, fh = 4.75;
      const [iw, ih] = art.ratio >= fw / fh ? [fw, fw / art.ratio] : [fh * art.ratio, fh];
      const ix = fx + (fw - iw) / 2, iy = fy + (fh - ih) / 2;
      box(p, s, ix - 0.08, iy - 0.08, iw + 0.16, ih + 0.16, C.navy2, 0.12);
      s.addImage({ data: art.data, x: ix, y: iy, w: iw, h: ih });
    }
    // the other pods
    if (others.length) {
      text(s, "THE OTHER PODS", { x: LEFT, y: 5.68, w: 3, h: 0.24, size: 11, color: C.dim, bold: true, sp: 1.5 });
      const list = others.slice(0, 4), cw = INNER / Math.max(3, list.length);
      list.forEach((o, i) => {
        const x = LEFT + i * cw;
        // name, then its bar and score, with a gap before the next pod
        const end = x + cw - 0.4;
        text(s, [run(`${i + 2}  `, { color: C.dim }), run(cut(o.name, 18), { color: C.cream })], { x, y: 5.98, w: cw - 1.85, h: 0.28, size: 13, color: C.cream, bold: true });
        bar(p, s, end - 1.3, 6.07, 0.65, o.score, toneDark(o.score), 0.1);
        text(s, pct(o.score), { x: end - 0.58, y: 5.98, w: 0.58, h: 0.28, size: 13, color: toneDark(o.score), bold: true, align: "right" });
      });
    }
    footer(s, true);
  }
  return p;
}

// The file's name, as the team names theirs
export const deckFileName = (r: Report) => `Tactical Meeting — ${r.monthLong.split(" ")[0]} ${r.range} Review.pptx`;
