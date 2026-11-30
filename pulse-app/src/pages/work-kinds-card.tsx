import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { useEditors } from "@/lib/use-editors";
import { byPosition } from "@/lib/home-role";
import type { Editor } from "@/lib/types";

// Settings › Tasks & time › Who does what (PUT /editors/:id/work-kinds): which
// kinds of work each person does. Goals › Set goals then shows each person only
// the task types of their kinds, so someone who makes no ads isn't offered the
// Ads types. Everyone starts with every kind (nothing changes until it's set).

type Kind = "social" | "ad" | "service" | "project";
const KINDS: { key: Kind; label: string }[] = [
  { key: "social", label: "Social" }, { key: "ad", label: "Ads" }, { key: "service", label: "Service" }, { key: "project", label: "Project" },
];
const ALL = KINDS.map((k) => k.key);
const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const kindsOf = (e: Pick<Editor, "work_kinds">): Kind[] => e.work_kinds ?? ALL;

export function WorkKindsCard() {
  const { editors, refetch } = useEditors();
  // what's ticked, shown at once while it saves
  const [mine, setMine] = useState<Record<string, Kind[]>>({});
  useEffect(() => { setMine({}); }, [editors]);
  const people = (editors ?? []).filter((e) => e.active && String(e.designation ?? "").trim().toLowerCase() !== "viewer").sort(byPosition);
  const now = (e: Editor) => mine[e.id] ?? kindsOf(e);

  async function tick(e: Editor, kind: Kind, on: boolean) {
    const next = on ? ALL.filter((k) => k === kind || now(e).includes(k)) : now(e).filter((k) => k !== kind);
    setMine((m) => ({ ...m, [e.id]: next }));
    try {
      await api(`/editors/${e.id}/work-kinds`, { method: "PUT", body: JSON.stringify({ kinds: next }) });
      await refetch();
    } catch (err) {
      setMine((m) => { const n = { ...m }; delete n[e.id]; return n; });
      toast.error(errText(err, "Couldn't save that."));
    }
  }

  return (
    <section className="st-card">
      <div className="st-cardhead">
        <span className="st-titleline"><b>Who does what</b><span className="st-count">{people.length}</span></span>
        <span>
          The kinds of work each person does. Goals › Set goals shows each person only the task types of their kinds, so someone who makes no ads
          isn't offered the Ads types. A type they already have a goal on always shows, and Set goals can still show the others when needed.
          Everyone starts with every kind.
        </span>
      </div>
      {editors === null ? <div className="st-empty">Loading…</div> : people.length === 0 ? <div className="st-empty">No one on the team yet.</div> : (
        <div className="wk-table" role="table" aria-label="Who does what">
          <div className="wk-row wk-th" role="row">
            <span role="columnheader">Person</span>
            {KINDS.map((k) => <span key={k.key} role="columnheader" className="c">{k.label}<small>{people.filter((e) => now(e).includes(k.key)).length}</small></span>)}
          </div>
          {people.map((e) => {
            const has = now(e);
            return (
              <div key={e.id} className="wk-row" role="row">
                <span className="wk-who" role="cell"><b>{e.name}</b><small>{e.designation || "Team member"}{has.length === ALL.length ? " · every kind" : has.length === 0 ? " · no goal work" : ""}</small></span>
                {KINDS.map((k) => (
                  <label key={k.key} className="c" role="cell" title={`${e.name}: ${k.label}`}>
                    <input type="checkbox" checked={has.includes(k.key)} onChange={(ev) => tick(e, k.key, ev.target.checked)} aria-label={`${e.name} does ${k.label} work`} />
                  </label>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
