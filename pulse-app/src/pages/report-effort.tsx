import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import type { EffortChoice } from "@/lib/management-report";

// Team › Report › Management: which content types the deck's "Media House effort goals"
// shows. Each row has a name and its types; several types on one row are added
// together (the reel types as "Reels"). Saved for the whole team (PUT /report/settings);
// none saved: every type with a goal, each on its own row.

type Type = { id: string; name: string; target: number };
type Row = { label: string; formats: string[] };

export function EffortChooser({ types, saved, onSaved }: { types: Type[]; saved: EffortChoice; onSaved: (c: EffortChoice) => void }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [saving, setSaving] = useState(false);
  const nameOf = (id: string) => types.find((t) => t.id === id)?.name ?? "A type without a goal this month";
  const start = () => {
    setRows(saved?.length ? saved.map((r) => ({ label: r.label, formats: [...r.formats] })) : types.map((t) => ({ label: t.name, formats: [t.id] })));
    setOpen(true);
  };
  const used = new Set(rows.flatMap((r) => r.formats));
  const unused = types.filter((t) => !used.has(t.id));
  const set = (i: number, r: Row | null) => setRows((x) => (r ? x.map((y, j) => (j === i ? r : y)) : x.filter((_, j) => j !== i)));
  const move = (i: number, d: -1 | 1) => setRows((x) => {
    const j = i + d;
    if (j < 0 || j >= x.length) return x;
    const y = [...x];
    [y[i], y[j]] = [y[j], y[i]];
    return y;
  });

  async function save(next: EffortChoice) {
    if (next) {
      next = next.filter((r) => r.formats.length).map((r) => ({ label: r.label.trim(), formats: r.formats }));
      if (next.some((r) => !r.label)) { toast.error("Give each row a name."); return; }
      if (!next.length) next = null;
    }
    setSaving(true);
    try {
      const r = await api<{ effortRows: EffortChoice }>("/report/settings", { method: "PUT", body: JSON.stringify({ effortRows: next }) });
      onSaved(r.effortRows);
      setOpen(false);
      toast.success(r.effortRows ? "Saved. The Management deck shows these rows." : "The Management deck shows every type again.");
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : "Couldn't save the rows.");
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <div className="pp-card rp-ef">
        <div className="rp-efhd">
          <span><b>Effort goals in the Management deck</b><em>{saved?.length ? `${saved.length} rows you chose` : "Every content type with a goal, each on its own row"}</em></span>
          <button type="button" className="kh-btn" onClick={start}>Choose</button>
        </div>
        <div className="rp-efchips">
          {(saved?.length ? saved : types.map((t) => ({ label: t.name, formats: [t.id] }))).map((r) => (
            <span key={r.label} className="rp-efchip" title={r.formats.map(nameOf).join(" + ")}>
              {r.label}{r.formats.length > 1 && <i>{r.formats.length} types</i>}
            </span>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="pp-card rp-ef open">
      <div className="rp-efhd">
        <span><b>Choose the effort rows</b><em>Pick what the deck shows, in this order. Put several types on one row to add them together — like the reel types as “Reels”.</em></span>
      </div>
      <ol className="rp-efrows">
        {rows.map((r, i) => (
          <li key={i}>
            <span className="rp-efmove">
              <button type="button" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move ${r.label || "row"} up`}>↑</button>
              <button type="button" onClick={() => move(i, 1)} disabled={i === rows.length - 1} aria-label={`Move ${r.label || "row"} down`}>↓</button>
            </span>
            <input className="kh-in" value={r.label} maxLength={60} placeholder="Row name" aria-label="Row name" onChange={(e) => set(i, { ...r, label: e.target.value })} />
            <span className="rp-eftypes">
              {r.formats.map((id) => (
                <span key={id} className="rp-efchip">
                  {nameOf(id)}
                  <button type="button" aria-label={`Take ${nameOf(id)} off this row`} onClick={() => set(i, { ...r, formats: r.formats.filter((x) => x !== id) })}>×</button>
                </span>
              ))}
              {unused.length > 0 && (
                <select className="kh-in rp-efadd" value="" aria-label="Add a type to this row"
                  onChange={(e) => { if (e.target.value) set(i, { ...r, formats: [...r.formats, e.target.value] }); }}>
                  <option value="">+ type</option>
                  {unused.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              )}
            </span>
            <button type="button" className="rp-efdel" aria-label={`Remove the row ${r.label}`} title="Remove this row" onClick={() => set(i, null)}>✕</button>
          </li>
        ))}
      </ol>
      {unused.length > 0 && (
        <div className="rp-efunused">
          <span>Not in the deck:</span>
          {unused.map((t) => (
            <button key={t.id} type="button" className="rp-efchip add" title="Add it as its own row" onClick={() => setRows((x) => [...x, { label: t.name, formats: [t.id] }])}>+ {t.name}</button>
          ))}
        </div>
      )}
      <div className="rp-effoot">
        <button type="button" className="kh-btn" disabled={saving} onClick={() => save(null)}>Use every type</button>
        <span className="pp-grow" />
        <button type="button" className="kh-btn" disabled={saving} onClick={() => setOpen(false)}>Cancel</button>
        <button type="button" className="kh-btn pri" disabled={saving || !rows.some((r) => r.formats.length)} onClick={() => save(rows)}>{saving ? "Saving…" : "Save rows"}</button>
      </div>
    </div>
  );
}
