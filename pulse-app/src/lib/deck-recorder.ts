// Stands in for pptxgenjs when the tactical deck is shown inside Echo: lib/tactical-deck.ts
// draws onto it exactly as it draws a .pptx, and it keeps each slide's shapes and text
// (in inches, on the 13.333 × 7.5 slide) for components/deck-view.tsx to show.

import type { DeckPres, DeckSlide } from "@/lib/tactical-deck";

export type DeckRun = { text: string; options?: { bold?: boolean; color?: string; fontSize?: number } };
export type DeckItem =
  | { kind: "text"; text: string | DeckRun[]; o: Record<string, unknown> }
  | { kind: "shape"; type: string; o: Record<string, unknown> }
  | { kind: "image"; o: Record<string, unknown> };
export type RecordedSlide = { background: string; items: DeckItem[] };

export class DeckRecorder implements DeckPres {
  layout = "";
  title = "";
  author = "";
  ShapeType = { rect: "rect", roundRect: "roundRect", line: "line", hexagon: "hexagon" };
  slides: RecordedSlide[] = [];
  addSlide(): DeckSlide {
    const rec: RecordedSlide = { background: "FFFFFF", items: [] };
    this.slides.push(rec);
    return {
      get background() { return { color: rec.background }; },
      set background(b: { color?: string } | undefined) { if (b?.color) rec.background = b.color; },
      addText(text: unknown, o: Record<string, unknown>) { rec.items.push({ kind: "text", text: text as string | DeckRun[], o }); },
      addShape(type: string, o: Record<string, unknown>) { rec.items.push({ kind: "shape", type, o }); },
      addImage(o: Record<string, unknown>) { rec.items.push({ kind: "image", o }); },
    };
  }
}
