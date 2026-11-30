import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { useAdTeams, type AdTeam } from "@/lib/ad-teams";
import { SI } from "@/pages/settings-ui";
import { useContentFormats } from "@/lib/use-content-formats";
import { useIsSuper } from "@/lib/use-org";

// Settings › Tasks & time › Ads teams (server/src/routes/ad-teams.js): the
// teams ads are made for — VSL, Longer Life, Webinar — each with its lead. The
// Ads team says the brand; the task type says what kind of ad it is. Ads types
// split into brand sub-types (VSL Ad, MHS Ad under OG Ad Video) say the brand a
// second time: the Super Admin can merge them into their main type here
// (POST /content-formats/:id/merge-subtypes), each task keeping its team. An
// Ad task picks its team; its number is its ADID, one count across every team. The task type
// stays one shared Ads type, so an editor's goal doesn't split by team.

const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

export function AdTeamsCard() {
  const { adTeams, refetch } = useAdTeams();
  const [name, setName] = useState("");
  const [lead, setLead] = useState("");
  const [busy, setBusy] = useState(false);

  async function add() {
    if (!name.trim()) return;
    setBusy(true);
    try {
      await api("/ad-teams", { method: "POST", body: JSON.stringify({ name: name.trim(), leadName: lead.trim() }) });
      await refetch();
      toast.success(`${name.trim()} added · Ad tasks can pick it now.`);
      setName(""); setLead("");
    } catch (e) {
      toast.error(errText(e, "Couldn't add that ad brand."));
    } finally {
      setBusy(false);
    }
  }
  async function save(t: AdTeam, patch: { name?: string; leadName?: string }) {
    try {
      await api(`/ad-teams/${t.id}`, { method: "PATCH", body: JSON.stringify(patch) });
      await refetch();
      toast.success("Saved.");
    } catch (e) {
      toast.error(errText(e, "Couldn't save that."));
      await refetch();
    }
  }
  async function remove(t: AdTeam) {
    if (!window.confirm(`Remove ${t.name}? Its ${t.tasks} task${t.tasks === 1 ? "" : "s"} keep their ad brand and numbers; it just won't be offered for new Ad tasks.`)) return;
    try {
      await api(`/ad-teams/${t.id}`, { method: "DELETE" });
      await refetch();
      toast.success(`${t.name} removed.`);
    } catch (e) {
      toast.error(errText(e, "Couldn't remove it."));
    }
  }

  return (
    <section className="st-card">
      <div className="st-cardhead">
        <span className="st-titleline"><b>Ad brands</b><span className="st-count">{adTeams?.length ?? 0}</span></span>
        <span>The brands the ads are made for. An Ad task picks its ad brand and gets the next ADID (one count across every ad brand, the same number it keeps in the Ads tracker). The ad brand says who an ad is for; the task type is its ad format (OG Ad Video, Ad Images, Ad Carousel, CTA change), so keep brand names out of the Ads types.</span>
      </div>
      <BrandSubTypes />
      {adTeams === null ? <div className="st-empty">Loading…</div> : adTeams.length === 0 ? (
        <div className="st-empty">No ad brands yet. Add the first below: VSL, Longer Life, Webinar…</div>
      ) : adTeams.map((t) => <TeamRow key={t.id} team={t} onSave={(p) => save(t, p)} onRemove={() => remove(t)} />)}
      <div className="st-foot">
        <input className="st-in grow" placeholder="New ad brand (for example, VSL)" maxLength={40} value={name} disabled={busy}
          onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !busy) add(); }} />
        <input className="st-in" placeholder="Its lead (for example, Muzwer)" maxLength={60} value={lead} disabled={busy} style={{ width: 220 }}
          onChange={(e) => setLead(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !busy) add(); }} />
        <button type="button" className="st-btn pri" disabled={busy || !name.trim()} onClick={add}>{SI.plus}{busy ? "Adding…" : "Add ad brand"}</button>
      </div>
    </section>
  );
}

// Ads types split by brand: each main Ads type with sub-types, and (for the Super
// Admin) Merge into one — a preview first, then a confirm that says what moves.
function BrandSubTypes() {
  const { contentFormats, refetch } = useContentFormats();
  const isSuper = useIsSuper();
  const [busy, setBusy] = useState<string | null>(null);
  const ads = (contentFormats ?? []).filter((f) => f.active && f.category === "ad");
  const split = ads.filter((m) => !m.parent_id).map((m) => ({ main: m, subs: ads.filter((s) => s.parent_id === m.id) })).filter((g) => g.subs.length);
  if (!split.length) return null;
  async function merge(id: string, name: string) {
    setBusy(id);
    try {
      type Plan = { main: string; subTypes: { name: string; tasks: number }[]; tasks: number; goals: number; people: number; brandGoals: number; takesFrom: string; points: number; hours: number | null };
      const { plan } = await api<{ plan: Plan }>(`/content-formats/${id}/merge-subtypes`, { method: "POST", body: JSON.stringify({ dryRun: true }) });
      const subs = plan.subTypes.map((s) => s.name).join(", ");
      const time = plan.hours != null ? `${plan.hours} h` : "no set time";
      const ok = window.confirm(
        `Merge ${subs} into ${plan.main}?\n\n`
        + `• ${plan.tasks} task${plan.tasks === 1 ? "" : "s"} become ${plan.main}; each keeps its ad brand.\n`
        + `• ${plan.people} ${plan.people === 1 ? "person's" : "people's"} goals on them add up on ${plan.main}, and ${plan.brandGoals} brand goal${plan.brandGoals === 1 ? "" : "s"} do too. Nobody's goal points change.\n`
        + `• ${plan.main} takes ${plan.takesFrom}'s points (${plan.points}), time (${time}) and settings.\n`
        + `• ${subs} are switched off.\n\nThis can't be undone from Echo.`,
      );
      if (!ok) return;
      await api(`/content-formats/${id}/merge-subtypes`, { method: "POST", body: JSON.stringify({}) });
      await refetch();
      toast.success(`Merged into ${name}. The ad brand now says who each ad is for.`);
    } catch (e) {
      toast.error(errText(e, "Couldn't merge them."));
    } finally {
      setBusy(null);
    }
  }
  return (
    <div className="st-row sunk wk-split">
      <span className="st-label">
        <b>Ads types split by brand</b>
        <small>
          These say the brand a second time: each task's ad brand already says it.
          {isSuper ? " Merge each into its main type: every task keeps its ad brand, and goals add up." : " A Super Admin can merge them into their main type."}
        </small>
        {split.map((g) => (
          <span key={g.main.id} className="wk-splitrow">
            <span><b>{g.main.name}</b>: {g.subs.map((s) => s.name).join(", ")}</span>
            {isSuper && (
              <button type="button" className="st-btn sm" disabled={!!busy} onClick={() => merge(g.main.id, g.main.name)}>
                {busy === g.main.id ? "Checking…" : `Merge into ${g.main.name}`}
              </button>
            )}
          </span>
        ))}
      </span>
    </div>
  );
}

function TeamRow({ team, onSave, onRemove }: { team: AdTeam; onSave: (p: { name?: string; leadName?: string }) => void; onRemove: () => void }) {
  const [name, setName] = useState(team.name);
  const [lead, setLead] = useState(team.leadName);
  useEffect(() => setName(team.name), [team.name]);
  useEffect(() => setLead(team.leadName), [team.leadName]);
  const blurOnEnter = (e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); };
  return (
    <div className="st-row">
      <span className="st-label">
        <input className="st-plain adt-name" value={name} maxLength={40} aria-label="Team name" onChange={(e) => setName(e.target.value)} onKeyDown={blurOnEnter}
          onBlur={() => { const v = name.trim(); if (!v) setName(team.name); else if (v !== team.name) onSave({ name: v }); }} />
        <small>{team.tasks ? `${team.tasks} Ad task${team.tasks === 1 ? "" : "s"}` : "No Ad tasks yet"}</small>
      </span>
      <input className="st-in" value={lead} maxLength={60} placeholder="Lead" aria-label={`${team.name}'s lead`} style={{ width: 220 }}
        onChange={(e) => setLead(e.target.value)} onKeyDown={blurOnEnter}
        onBlur={() => { if (lead.trim() !== team.leadName) onSave({ leadName: lead.trim() }); }} />
      <button type="button" className="st-icobtn" onClick={onRemove} title="Remove" aria-label={`Remove ${team.name}`}>{SI.trash}</button>
    </div>
  );
}
