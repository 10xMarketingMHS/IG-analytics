import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { api, ApiError, API_BASE, getActiveWorkspaceId } from "@/lib/api";
import { Loader } from "@/components/loader";
import { Icon } from "@/components/icon";
import { Modal } from "@/components/modal";
import { gradFor, initialsOf } from "@/lib/editor-visuals";
import { countWords, pctWords, roasWords, windowTone } from "@/lib/ad-results";
import {
  LIST_KEYS, LIST_WORDS, LIVE_WORDS, forgetAdLists, adNoOf, adNoWords, dayWords, isNew, liveStateOf, missingDetails, monthKey, monthWords, needsAnimus, resultsDue,
  type ListKey, type ResultKey, type TrackerData, type TrackerRow,
} from "@/lib/ad-tracker";
import "./pipeline.css";
import "./ad-tracker.css";

// Ads › Tracker — every finished ad, numbered, as the "VSL Ads Tracker" sheet
// had them (lib/ad-tracker.ts, server/src/ad-tracker.js). An approved Ad task
// arrives with its ADID; the Managers and Team Leads fill in the rest
// cell by cell, as in the sheet: click a cell, pick or type, and it's saved.
// Results show Animus's numbers where it sent them (marked A, not typed over),
// else what was typed. The sheet itself comes in once (Bring in sheet).

type Quick = "all" | "details" | "animus" | "due" | "new";
type Filters = { month: string; team: string; editor: string; status: string; q: string } & Record<ListKey, string>;
const NO_FILTERS: Filters = { month: "all", team: "all", editor: "all", status: "all", q: "", category: "all", persona: "all", angle: "all", format: "all" };
const SHOWN_AT_ONCE = 200;
const STATUS_TONE: Record<string, string> = { Publish: "good", Pending: "warn", Done: "muted" };
type Patch = Partial<Record<string, unknown>>;

export function AdTrackerPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<TrackerData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [quick, setQuick] = useState<Quick>("all");
  const [f, setF] = useState<Filters>(NO_FILTERS);
  const [limit, setLimit] = useState(SHOWN_AT_ONCE);
  const [openId, setOpenId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"import" | "lists" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<TrackerData>("/ad-tracker"));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't load the Ads tracker.");
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const putRow = useCallback((row: TrackerRow) => setData((d) => (d ? { ...d, rows: d.rows.map((r) => (r.id === row.id ? row : r)) } : d)), []);
  // one cell (or a few) saved; the row comes back as the server has it
  const patch = useCallback(async (row: TrackerRow, body: Patch) => {
    try {
      const r = await api<{ row: TrackerRow }>(`/ad-tracker/${row.id}`, { method: "PATCH", body: JSON.stringify(body) });
      putRow(r.row);
      return true;
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't save that.");
      return false;
    }
  }, [putRow]);
  const setAds = useCallback(async (row: TrackerRow, refs: string[]) => {
    try {
      const r = await api<{ row: TrackerRow }>(`/ad-tracker/${row.id}/ads`, { method: "PUT", body: JSON.stringify({ refs }) });
      putRow(r.row);
      return true;
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't save the Animus numbers.");
      return false;
    }
  }, [putRow]);

  const rows = data?.rows ?? [];
  // the month, team and editor pickers narrow everything below, the tiles included
  const scoped = useMemo(() => rows.filter((r) =>
    (f.month === "all" || monthKey(r.madeOn) === f.month)
    && (f.team === "all" || (r.teamId ?? "none") === f.team)
    && (f.editor === "all" || (r.editorId ?? `name:${r.editorName ?? ""}`) === f.editor)), [rows, f.month, f.team, f.editor]);
  const counts = useMemo(() => ({
    all: scoped.length, details: scoped.filter((r) => missingDetails(r).length).length, animus: scoped.filter(needsAnimus).length,
    due: scoped.filter(resultsDue).length, new: scoped.filter(isNew).length,
  }), [scoped]);
  const shown = useMemo(() => {
    const q = f.q.trim().toLowerCase();
    const qNo = adNoOf(q);
    return scoped.filter((r) =>
      (quick === "all" || (quick === "details" ? missingDetails(r).length > 0 : quick === "animus" ? needsAnimus(r) : quick === "due" ? resultsDue(r) : isNew(r)))
      && LIST_KEYS.every((k) => f[k] === "all" || (f[k] === "none" ? !r[k] : r[k] === f[k]))
      && (f.status === "all" || (f.status === "none" ? !r.status : r.status === f.status))
      && (!q || (qNo != null && r.adNo === qNo) || r.title.toLowerCase().includes(q) || (r.notes ?? "").toLowerCase().includes(q)
        || r.ads.some((a) => a.ref.toLowerCase().includes(q)) || (r.taskRef ?? "").toLowerCase().includes(q)));
  }, [scoped, quick, f]);
  useEffect(() => { setLimit(SHOWN_AT_ONCE); }, [quick, f]);

  const months = useMemo(() => [...new Set(rows.map((r) => monthKey(r.madeOn)))].sort().reverse(), [rows]);
  const editorsHere = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of rows) m.set(r.editorId ?? `name:${r.editorName ?? ""}`, r.editorName ?? "No editor");
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows]);
  const valuesOf = (k: ListKey) => [...new Set([...(data?.lists[k] ?? []), ...rows.map((r) => r[k]).filter((v): v is string => !!v)])];
  const filtered = quick !== "all" || JSON.stringify(f) !== JSON.stringify(NO_FILTERS);
  const openRow = openId ? rows.find((r) => r.id === openId) ?? null : null;
  const waitingNo = rows.filter((r) => r.adNo == null).length;

  async function addRow() {
    setBusy("add");
    try {
      const r = await api<{ row: TrackerRow }>("/ad-tracker", { method: "POST", body: JSON.stringify({}) });
      setData((d) => (d ? { ...d, rows: [r.row, ...d.rows], nextNo: d.nextNo == null ? null : d.nextNo + 1 } : d));
      setQuick("all"); setF(NO_FILTERS);
      setOpenId(r.row.id);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't add a row.");
    } finally {
      setBusy(null);
    }
  }
  async function download() {
    setBusy("excel");
    try {
      const ws = getActiveWorkspaceId();
      const res = await fetch(`${API_BASE}/ad-tracker/export`, {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json", ...(ws ? { "X-Workspace-Id": ws } : {}) },
        body: JSON.stringify(filtered ? { ids: shown.map((r) => r.id) } : {}),
      });
      if (!res.ok) throw new Error();
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url; a.download = `ads-tracker-${data?.today ?? "today"}.xlsx`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      toast.error("Couldn't make the Excel file.");
    } finally {
      setBusy(null);
    }
  }
  async function removeRow(row: TrackerRow) {
    try {
      await api(`/ad-tracker/${row.id}`, { method: "DELETE" });
      setData((d) => (d ? { ...d, rows: d.rows.filter((r) => r.id !== row.id) } : d));
      setOpenId(null);
      toast.success(`${adNoWords(row.adNo)} taken out.`);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't take it out.");
    }
  }

  if (error) return <section className="screen pp"><div className="pp-card atk-empty">{error}</div></section>;
  if (!data) return <section className="screen"><Loader label="Loading…" /></section>;
  const edit = data.canEdit;
  const ctx: CellCtx = { data, edit, results: data.canResults || data.canEdit, patch, setAds, today: data.today };

  return (
    <section className="screen pp atk">
      <div className="pp-top">
        <div className="pp-title">
          <h1>Ads tracker</h1>
          <span>Every finished ad, numbered. Approved ads arrive here with their ADID{edit ? "; click a cell to fill it in" : ""}.</span>
        </div>
        <span className="pp-grow" />
        <div className="atk-actions">
          {edit && <button type="button" className="atk-btn" onClick={addRow} disabled={busy === "add"}><Icon name="add" size={16} />Add row</button>}
          {(edit || data.canLists) && <button type="button" className="atk-btn" onClick={() => setDialog("lists")}><Icon name="list" size={16} />Lists</button>}
          {edit && !data.importedAt && <button type="button" className="atk-btn" onClick={() => setDialog("import")}><Icon name="upload_file" size={16} />Bring in sheet</button>}
          <button type="button" className="atk-btn" onClick={download} disabled={busy === "excel" || !shown.length}>
            <Icon name="download" size={16} />{busy === "excel" ? "Preparing…" : filtered ? `Excel (${shown.length})` : "Excel"}
          </button>
        </div>
      </div>

      {data.nextNo == null && (
        <div className="pp-card atk-start">
          <Icon name="tag" size={20} />
          <div>
            <b>ADIDs start once your sheet is in.</b>
            <span>
              Bring in the "VSL Ads Tracker" sheet and numbering carries on after its highest number — or set the next number by hand in Lists.
              {waitingNo > 0 && ` ${waitingNo} approved ad${waitingNo === 1 ? " is" : "s are"} waiting for a number.`}
            </span>
          </div>
          {edit && <button type="button" className="atk-btn on" onClick={() => setDialog("import")}><Icon name="upload_file" size={16} />Bring in sheet</button>}
        </div>
      )}

      <div className="atk-tiles" role="group" aria-label="Show">
        <Tile on={quick === "all"} onClick={() => setQuick("all")} label="Ads" n={counts.all} sub={data.nextNo != null ? `next: ${adNoWords(data.nextNo)}` : "not numbering yet"} />
        <Tile on={quick === "new"} onClick={() => setQuick(quick === "new" ? "all" : "new")} label="Just approved" n={counts.new} sub="from Echo, still to fill in" tone={counts.new ? "acc" : ""} />
        <Tile on={quick === "details"} onClick={() => setQuick(quick === "details" ? "all" : "details")} label="Need details" n={counts.details} sub="category, persona, angle or format" tone={counts.details ? "warn" : ""} />
        <Tile on={quick === "animus"} onClick={() => setQuick(quick === "animus" ? "all" : "animus")} label="No Animus number" n={counts.animus} sub="not marked Done" />
        <Tile on={quick === "due"} onClick={() => setQuick(quick === "due" ? "all" : "due")} label="Results due" n={counts.due} sub="14 days live, no results" tone={counts.due ? "bad" : ""} />
      </div>

      <section className="pp-card pp-tools atk-tools">
        <Pick label="Month" value={f.month} onChange={(v) => setF({ ...f, month: v })} options={[["all", "All months"], ...months.map((m) => [m, monthWords(m)] as [string, string])]} />
        {data.teams.length > 1 && <Pick label="Ad brand" value={f.team} onChange={(v) => setF({ ...f, team: v })} options={[["all", "All ad brands"], ...data.teams.map((t) => [t.id, t.name] as [string, string]), ["none", "No team"]]} />}
        <Pick label="Editor" value={f.editor} onChange={(v) => setF({ ...f, editor: v })} options={[["all", "All editors"], ...editorsHere]} />
        {LIST_KEYS.map((k) => (
          <Pick key={k} label={LIST_WORDS[k]} value={f[k]} onChange={(v) => setF({ ...f, [k]: v })}
            options={[["all", `${LIST_WORDS[k]}: all`], ["none", `${LIST_WORDS[k]}: not set`], ...valuesOf(k).map((v) => [v, v] as [string, string])]} />
        ))}
        <Pick label="Status" value={f.status} onChange={(v) => setF({ ...f, status: v })} options={[["all", "Status: all"], ["none", "Status: not set"], ...data.statuses.map((s) => [s, s] as [string, string])]} />
        <label className="pp-search">
          <Icon name="search" size={16} />
          <input value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="Search title, ADID or Animus no." aria-label="Search" />
        </label>
        {filtered && <button type="button" className="pp-clear" onClick={() => { setF(NO_FILTERS); setQuick("all"); }}>Clear</button>}
        <span className="pp-grow" />
        <span className="pp-showing">Showing <b>{shown.length}</b> of {rows.length}</span>
      </section>

      <section className="pp-card atk-card">
        <div className="atk-scroll">
          <table className="atk-table">
            <thead>
              <tr>
                <th className="atk-c-no atk-stick1">ADID</th>
                <th className="atk-c-title atk-stick2">Title</th>
                <th>Date</th><th>Editor</th><th>Ad brand</th>
                <th>Category</th><th>Persona</th><th>Angle</th><th>Format</th>
                <th>Raw</th><th>Link</th><th>Animus no.</th><th>Status</th><th>Published</th><th>14 days</th><th>Ad status</th>
                <th className="r">Hook</th><th className="r">Hold</th><th className="r">Leads</th><th className="r">Conv.</th><th className="r">ROAS</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              {shown.length === 0 && (
                <tr><td colSpan={22} className="atk-none">
                  {rows.length === 0 ? (edit ? "No ads yet. Bring in your sheet, or approve an Ad task — it lands here with its number." : "No ads yet.") : "Nothing matches these filters."}
                </td></tr>
              )}
              {shown.slice(0, limit).map((r) => (
                <tr key={r.id} className={isNew(r) ? "new" : r.taskStatus && r.taskStatus !== "done" ? "back" : ""}>
                  <td className="atk-c-no atk-stick1">
                    <button type="button" className="atk-no" onClick={() => setOpenId(r.id)} title="Open the whole row">{adNoWords(r.adNo)}</button>
                  </td>
                  <td className="atk-c-title atk-stick2">
                    <TitleCell row={r} ctx={ctx} onTask={(id) => navigate("/tasks", { state: { openTask: id } })} />
                  </td>
                  <td><DateCell row={r} ctx={ctx} k="madeOn" /></td>
                  <td><EditorCell row={r} ctx={ctx} /></td>
                  <td><TeamCell row={r} ctx={ctx} /></td>
                  {LIST_KEYS.map((k) => <td key={k}><ListCell row={r} ctx={ctx} k={k} /></td>)}
                  <td><LinkCell row={r} ctx={ctx} k="rawLink" /></td>
                  <td><LinkCell row={r} ctx={ctx} k="link" /></td>
                  <td><AnimusCell row={r} ctx={ctx} /></td>
                  <td><StatusCell row={r} ctx={ctx} /></td>
                  <td><DateCell row={r} ctx={ctx} k="publishedOn" /></td>
                  <td>{r.window ? <span className={"ap-window atk-window " + windowTone(r.window)}>{r.window}</span> : <span className="pp-faint">—</span>}</td>
                  <td><AdStatusCell row={r} ctx={ctx} /></td>
                  <td className="r"><NumCell row={r} ctx={ctx} k="hookRate" /></td>
                  <td className="r"><NumCell row={r} ctx={ctx} k="holdRate" /></td>
                  <td className="r"><NumCell row={r} ctx={ctx} k="leads" /></td>
                  <td className="r"><NumCell row={r} ctx={ctx} k="conversions" /></td>
                  <td className="r"><NumCell row={r} ctx={ctx} k="roas" /></td>
                  <td className="atk-c-notes"><TextCell row={r} ctx={ctx} k="notes" placeholder="Add a note" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {shown.length > limit && (
          <button type="button" className="atk-more" onClick={() => setLimit(limit + SHOWN_AT_ONCE)}>
            Show {Math.min(SHOWN_AT_ONCE, shown.length - limit)} more ({shown.length - limit} left)
          </button>
        )}
      </section>

      <p className="atk-legend">
        <span><i className="atk-live live" />Published</span>
        <span><i className="atk-live waiting" />Not published yet</span>
        <span><i className="atk-live stopped" />Stopped</span>
        <span><i className="atk-key new" />Just approved, still to fill in</span>
        <span><i className="atk-key back" />Its task is back in work</span>
        <span><b className="atk-a">A</b>Sent by Animus — it keeps these up to date</span>
      </p>

      {openRow && (
        <RowDrawer row={openRow} ctx={ctx} onClose={() => setOpenId(null)} onRemove={() => removeRow(openRow)}
          onTask={(id) => navigate("/tasks", { state: { openTask: id } })} />
      )}
      {dialog === "import" && <ImportDialog data={data} onClose={() => setDialog(null)} onDone={() => { setDialog(null); load(); }} />}
      {dialog === "lists" && <ListsDialog data={data} onClose={() => setDialog(null)} onSaved={(t) => setData((d) => (d ? { ...d, ...t } : d))} onReload={load} />}
    </section>
  );
}

function Tile({ on, onClick, label, n, sub, tone = "" }: { on: boolean; onClick: () => void; label: string; n: number; sub: string; tone?: string }) {
  return (
    <button type="button" className={"atk-tile " + tone + (on ? " on" : "")} aria-pressed={on} onClick={onClick}>
      <span>{label}</span><b>{n}</b><em>{sub}</em>
    </button>
  );
}

function Pick({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <label className={"pp-select atk-pick" + (value !== "all" ? " set" : "")}>
      <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
      <Icon name="expand_more" size={16} className="msr" />
    </label>
  );
}

// ---------------------------------------------------------------------------
// Cells. Each shows its value; for those who may change it, a click edits it in
// place — a list to pick from, or a box to type in (Enter saves, Esc leaves it).

type CellCtx = {
  data: TrackerData; edit: boolean; results: boolean; today: string;
  patch: (row: TrackerRow, body: Patch) => Promise<boolean>;
  setAds: (row: TrackerRow, refs: string[]) => Promise<boolean>;
};
type CellProps = { row: TrackerRow; ctx: CellCtx };

const Empty = ({ edit, words = "pick" }: { edit: boolean; words?: string }) => (edit ? <span className="atk-blank">{words}</span> : <span className="pp-faint">—</span>);

function ListCell({ row, ctx, k }: CellProps & { k: ListKey }) {
  const v = row[k];
  const list = ctx.data.lists[k];
  const options = [...list, ...(v && !list.includes(v) ? [v] : [])];
  return (
    <MenuCell disabled={!ctx.edit} label={`${LIST_WORDS[k]} of ${adNoWords(row.adNo)}`} value={v} options={options.map((o) => [o, o])}
      onPick={(o) => ctx.patch(row, { [k]: o })}>
      {v ? <span className="atk-val" title={v}>{v}</span> : <Empty edit={ctx.edit} />}
    </MenuCell>
  );
}

function StatusCell({ row, ctx }: CellProps) {
  const v = row.status;
  return (
    <MenuCell disabled={!ctx.edit} label={`Status of ${adNoWords(row.adNo)}`} value={v} options={ctx.data.statuses.map((s) => [s, s])}
      onPick={(o) => ctx.patch(row, { status: o })}>
      {v ? <span className={"atk-pill " + (STATUS_TONE[v] ?? "")}>{v}</span> : <Empty edit={ctx.edit} />}
    </MenuCell>
  );
}

function AdStatusCell({ row, ctx }: CellProps) {
  const v = row.shown.adStatus;
  const fromAnimus = row.from.adStatus === "animus" || row.from.adStatus === "ad";
  const body = v ? <span className={"atk-pill " + (v === "Active" ? "good" : "muted")}>{v}</span> : <Empty edit={ctx.results} />;
  if (fromAnimus) return <span className="atk-ro">{body}<A /></span>;
  return (
    <MenuCell disabled={!ctx.results} label={`Ad status of ${adNoWords(row.adNo)}`} value={v} options={ctx.data.adStatuses.map((s) => [s, s])}
      onPick={(o) => ctx.patch(row, { adStatus: o })}>
      {body}
    </MenuCell>
  );
}

function TeamCell({ row, ctx }: CellProps) {
  return (
    <MenuCell disabled={!ctx.edit} label={`Ad brand of ${adNoWords(row.adNo)}`} value={row.teamId} options={ctx.data.teams.map((t) => [t.id, t.name])}
      onPick={(o) => ctx.patch(row, { teamId: o })}>
      {row.teamName ? <span className="atk-val">{row.teamName}</span> : <Empty edit={ctx.edit} />}
    </MenuCell>
  );
}

function EditorCell({ row, ctx }: CellProps) {
  const known = !!row.editorId;
  return (
    <MenuCell disabled={!ctx.edit} label={`Editor of ${adNoWords(row.adNo)}`} value={row.editorId} search
      options={ctx.data.people.map((p) => [p.id, p.name])}
      onPick={(o) => ctx.patch(row, { editorId: o, ...(o ? {} : { editorName: "" }) })}>
      {row.editorName ? (
        <span className={"pp-ed atk-ed" + (known ? "" : " loose")} title={known ? row.editorName : `${row.editorName} — as written in the sheet; pick the Echo person`}>
          {row.editorImage
            ? <img className="pp-ava" src={row.editorImage} alt="" style={{ width: 20, height: 20 }} />
            : <span className="pp-ava" style={{ width: 20, height: 20, background: gradFor(row.editorName) }}>{initialsOf(row.editorName)}</span>}
          <b>{row.editorName}</b>
        </span>
      ) : <Empty edit={ctx.edit} />}
    </MenuCell>
  );
}

function TitleCell({ row, ctx, onTask }: CellProps & { onTask: (id: string) => void }) {
  return (
    <div className="atk-titlecell">
      <span className="atk-titleline">
        <LiveDot row={row} />
        <TextCell row={row} ctx={ctx} k="title" placeholder="Name this ad" strong />
      </span>
      <span className="atk-tags">
        {isNew(row) && <em className="atk-tag new">New</em>}
        {row.taskStatus && row.taskStatus !== "done" && <em className="atk-tag back">Back in work</em>}
        {row.taskId && row.taskRef && (
          <button type="button" className="pp-ref atk-task" onClick={() => onTask(row.taskId!)} title="Open its task">{row.taskRef}</button>
        )}
        {row.typeName && <em className="atk-type">{row.typeName}</em>}
      </span>
    </div>
  );
}

// green: published · yellow: not published yet · red: stopped · ring: marked Done
function LiveDot({ row }: { row: TrackerRow }) {
  const s = liveStateOf(row);
  return <i className={`atk-live ${s}`} role="img" aria-label={LIVE_WORDS[s]} title={LIVE_WORDS[s]} />;
}

function TextCell({ row, ctx, k, placeholder, strong }: CellProps & { k: "title" | "notes"; placeholder: string; strong?: boolean }) {
  const v = row[k] ?? "";
  return (
    <InlineEdit disabled={!ctx.edit} initial={v} label={`${k === "title" ? "Title" : "Notes"} of ${adNoWords(row.adNo)}`} wide={k === "notes"}
      onSave={(t) => (t === v ? Promise.resolve(true) : ctx.patch(row, { [k]: k === "notes" ? (t || null) : t }))}>
      {v ? <span className={"atk-val" + (strong ? " strong" : "")} title={v}>{v}</span> : <Empty edit={ctx.edit} words={placeholder} />}
    </InlineEdit>
  );
}

function DateCell({ row, ctx, k }: CellProps & { k: "madeOn" | "publishedOn" }) {
  const v = k === "madeOn" ? row.madeOn : row.shown.publishedOn;
  const animus = k === "publishedOn" && (row.from.publishedOn === "animus" || row.from.publishedOn === "ad");
  const may = k === "madeOn" ? ctx.edit : ctx.results;
  const words = v ? <span className="atk-val">{dayWords(v, ctx.today)}</span> : <Empty edit={may && !animus} words="set" />;
  if (animus) return <span className="atk-ro">{words}<A /></span>;
  return (
    <InlineEdit disabled={!may} initial={v ?? ""} type="date" label={`${k === "madeOn" ? "Date" : "Published on"} of ${adNoWords(row.adNo)}`}
      onSave={(t) => ((t || null) === v ? Promise.resolve(true) : ctx.patch(row, { [k]: t || null }))}>
      {words}
    </InlineEdit>
  );
}

function LinkCell({ row, ctx, k }: CellProps & { k: "rawLink" | "link" }) {
  const v = row[k];
  return (
    <span className="atk-linkcell">
      {v && <a className="atk-open" href={v} target="_blank" rel="noopener noreferrer" title={v}><Icon name="open_in_new" size={15} />Open</a>}
      <InlineEdit disabled={!ctx.edit} initial={v ?? ""} label={`${k === "link" ? "Link" : "Raw"} of ${adNoWords(row.adNo)}`} wide placeholder="https://drive.google.com/…"
        onSave={(t) => ((t || null) === v ? Promise.resolve(true) : ctx.patch(row, { [k]: t || null }))}>
        {v ? (ctx.edit ? <span className="atk-pen" title="Change the link"><Icon name="edit" size={13} /></span> : null) : <Empty edit={ctx.edit} words="add" />}
      </InlineEdit>
    </span>
  );
}

function AnimusCell({ row, ctx }: CellProps) {
  const refs = row.ads.map((a) => a.ref);
  return (
    <InlineEdit disabled={!ctx.edit} initial={refs.join(", ")} label={`Animus numbers of ${adNoWords(row.adNo)}`} placeholder="AD252, AD253"
      onSave={(t) => {
        const next = t.split(/[,\n/]+/).map((s) => s.trim()).filter(Boolean);
        return next.join(",") === refs.join(",") ? Promise.resolve(true) : ctx.setAds(row, next);
      }}>
      {refs.length ? <span className="atk-refs">{refs.map((x) => <b key={x}>{x}</b>)}</span> : <Empty edit={ctx.edit} words="add" />}
    </InlineEdit>
  );
}

// Hook, hold, leads, conversions, ROAS: typed as the sheet had them (rates as %).
function NumCell({ row, ctx, k }: CellProps & { k: Exclude<ResultKey, "publishedOn" | "adStatus"> }) {
  const v = row.shown[k];
  const from = row.from[k];
  const rate = k === "hookRate" || k === "holdRate";
  const words = v == null ? "—" : rate ? pctWords(v) : k === "roas" ? roasWords(v) : countWords(v);
  if (from === "animus" || from === "ad") return <span className="atk-ro num">{words}<A /></span>;
  const typed = row.typed[k];
  const initial = typed == null ? "" : rate ? String(Math.round(typed * 1000) / 10) : String(typed);
  return (
    <InlineEdit disabled={!ctx.results} initial={initial} narrow label={`${k} of ${adNoWords(row.adNo)}`} placeholder={rate ? "17" : k === "roas" ? "3.6" : "0"}
      onSave={(t) => {
        const s = t.replace(/[%,×x₹\s]/gi, "");
        if (s === initial) return Promise.resolve(true);
        if (s === "") return ctx.patch(row, { [k]: null });
        const n = Number(s);
        if (!Number.isFinite(n) || n < 0 || (rate && n > 100) || ((k === "leads" || k === "conversions") && !Number.isInteger(n))) {
          toast.error(rate ? "Type the rate as a percent, like 17." : k === "roas" ? "Type ROAS as a number, like 3.6." : "Type a whole number.");
          return Promise.resolve(false);
        }
        return ctx.patch(row, { [k]: rate ? Math.round(n * 10) / 1000 : n });
      }}>
      <span className={"atk-val num" + (v == null ? " pp-faint" : "")}>{words}</span>
    </InlineEdit>
  );
}

const A = () => <b className="atk-a" title="Sent by Animus — it keeps this up to date">A</b>;

// A cell that turns into a box to type in. onSave resolves true when saved
// (or nothing changed): the box closes; false keeps it open.
function InlineEdit({ disabled, initial, onSave, children, label, type = "text", wide, narrow, placeholder }: {
  disabled: boolean; initial: string; onSave: (v: string) => Promise<boolean>; children: ReactNode; label: string;
  type?: "text" | "date"; wide?: boolean; narrow?: boolean; placeholder?: string;
}) {
  const [on, setOn] = useState(false);
  const [v, setV] = useState(initial);
  const [saving, setSaving] = useState(false);
  const done = useRef(false);
  useEffect(() => { if (!on) setV(initial); }, [initial, on]);
  if (disabled) return <span className="atk-static">{children}</span>;
  async function commit() {
    if (done.current) return;
    done.current = true;
    setSaving(true);
    const ok = await onSave(type === "text" ? v.replace(/\s+/g, " ").trim() : v);
    setSaving(false);
    if (ok) setOn(false);
    done.current = false;
  }
  if (!on) return <button type="button" className="atk-cellbtn" onClick={() => setOn(true)} aria-label={`Change ${label}`}>{children}</button>;
  return (
    <input
      className={"atk-input" + (wide ? " wide" : "") + (narrow ? " narrow" : "")} type={type} value={v} autoFocus aria-label={label}
      placeholder={placeholder} disabled={saving}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => { commit(); }}
      onKeyDown={(e) => {
        if (e.key === "Enter") { e.preventDefault(); commit(); }
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done.current = true; setOn(false); setV(initial); setTimeout(() => { done.current = false; }, 0); }
      }}
    />
  );
}

// A cell that opens a short list to pick from (the sheet's dropdowns), with
// "Clear" to empty it. The list floats over the page, under the cell.
function MenuCell({ disabled, value, options, onPick, children, label, search }: {
  disabled: boolean; value: string | null; options: [string, string][]; onPick: (v: string | null) => Promise<boolean> | void;
  children: ReactNode; label: string; search?: boolean;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  if (disabled) return <span className="atk-static">{children}</span>;
  return (
    <>
      <button ref={ref} type="button" className="atk-cellbtn" aria-haspopup="listbox" aria-expanded={open} aria-label={`Change ${label}`} onClick={() => setOpen((o) => !o)}>
        {children}
      </button>
      {open && ref.current && (
        <Menu anchor={ref.current} value={value} options={options} search={search || options.length > 10} label={label}
          onClose={() => { setOpen(false); ref.current?.focus(); }}
          onPick={(v) => { setOpen(false); if (v !== value) onPick(v); }} />
      )}
    </>
  );
}

function Menu({ anchor, value, options, onPick, onClose, label, search }: {
  anchor: HTMLElement; value: string | null; options: [string, string][]; onPick: (v: string | null) => void; onClose: () => void; label: string; search: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState("");
  const [at, setAt] = useState<{ top: number; left: number; up: boolean }>({ top: 0, left: 0, up: false });
  const list = options.filter(([, l]) => !q || l.toLowerCase().includes(q.toLowerCase()));
  const [hi, setHi] = useState(() => Math.max(0, options.findIndex(([v]) => v === value)));
  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const up = r.bottom + 300 > window.innerHeight && r.top > 300;
    setAt({ top: up ? r.top - 4 : r.bottom + 4, left: Math.min(r.left, window.innerWidth - 260), up });
  }, [anchor]);
  useEffect(() => {
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose(); };
    const scrolled = (e: Event) => { if (!box.current?.contains(e.target as Node)) onClose(); };
    document.addEventListener("mousedown", away);
    window.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", onClose);
    return () => { document.removeEventListener("mousedown", away); window.removeEventListener("scroll", scrolled, true); window.removeEventListener("resize", onClose); };
  }, [anchor, onClose]);
  useEffect(() => { if (!search) box.current?.focus(); }, [search]);
  useEffect(() => { box.current?.querySelector(".hi")?.scrollIntoView({ block: "nearest" }); }, [hi]);
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => Math.min(list.length - 1, h + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); if (list[hi]) onPick(list[hi][0]); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
  };
  return createPortal(
    <div ref={box} className={"atk-pop" + (at.up ? " up" : "")} style={{ top: at.top, left: at.left }} role="listbox" aria-label={label} tabIndex={-1}
      onKeyDown={key} onMouseDown={(e) => e.stopPropagation()}>
      {search && <input className="atk-popq" autoFocus value={q} placeholder="Type to find…" onChange={(e) => { setQ(e.target.value); setHi(0); }} aria-label="Find" />}
      <div className="atk-popl">
        {list.map(([v, l], i) => (
          <button key={v} type="button" role="option" aria-selected={v === value} className={(v === value ? "on " : "") + (i === hi ? "hi" : "")}
            onMouseEnter={() => setHi(i)} onClick={() => onPick(v)}>
            {l}{v === value && <Icon name="check" size={15} />}
          </button>
        ))}
        {list.length === 0 && <span className="atk-popnone">Not in the list. An admin adds it in Lists.</span>}
      </div>
      {value != null && <button type="button" className="atk-popclear" onClick={() => onPick(null)}>Clear</button>}
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------------------
// The whole row at once (the ADID opens it): every cell, one under another.

function RowDrawer({ row, ctx, onClose, onRemove, onTask }: CellProps & { onClose: () => void; onRemove: () => void; onTask: (id: string) => void }) {
  const [asking, setAsking] = useState(false);
  const [no, setNo] = useState(row.adNo == null ? "" : String(row.adNo));
  useEffect(() => { setNo(row.adNo == null ? "" : String(row.adNo)); }, [row.adNo]);
  async function saveNo() {
    const n = no.trim() === "" ? null : adNoOf(no);
    if (no.trim() !== "" && n == null) { toast.error("Type the number, like 212."); return; }
    if (n === row.adNo) return;
    if (await ctx.patch(row, { adNo: n })) toast.success(`Now ${adNoWords(n)}.`);
  }
  const line = (label: string, cell: ReactNode) => <div className="atk-dl"><span>{label}</span><div>{cell}</div></div>;
  return (
    <Modal variant="drawer" onClose={onClose} title={`${adNoWords(row.adNo)} · ${row.title || "Untitled"}`}>
      <div className="atk-drawer pp">
        <div className="atk-dmeta">
          {row.source === "echo" ? "Came from an approved task" : row.source === "sheet" ? `Brought in from the sheet (row ${row.sheetRow})` : "Added by hand"}
          {row.taskId && row.taskRef && <button type="button" className="pp-ref atk-task" onClick={() => onTask(row.taskId!)}>Open task {row.taskRef}</button>}
        </div>
        {line("ADID", ctx.edit ? (
          <span className="atk-noedit">
            <span>ADID</span>
            <input inputMode="numeric" value={no} onChange={(e) => setNo(e.target.value)} onBlur={saveNo} onKeyDown={(e) => { if (e.key === "Enter") saveNo(); }} aria-label="ADID" />
          </span>
        ) : adNoWords(row.adNo))}
        {line("Title", <TextCell row={row} ctx={ctx} k="title" placeholder="Name this ad" strong />)}
        {line("Date", <DateCell row={row} ctx={ctx} k="madeOn" />)}
        {line("Editor", <EditorCell row={row} ctx={ctx} />)}
        {line("Ad brand", <TeamCell row={row} ctx={ctx} />)}
        {LIST_KEYS.map((k) => <div key={k}>{line(LIST_WORDS[k], <ListCell row={row} ctx={ctx} k={k} />)}</div>)}
        {line("Raw", <LinkCell row={row} ctx={ctx} k="rawLink" />)}
        {line("Link", <LinkCell row={row} ctx={ctx} k="link" />)}
        {line("Animus no.", <AnimusCell row={row} ctx={ctx} />)}
        {line("Status", <StatusCell row={row} ctx={ctx} />)}
        {line("Published on", <DateCell row={row} ctx={ctx} k="publishedOn" />)}
        {line("14 days", row.window ? <span className={"ap-window " + windowTone(row.window)}>{row.window}</span> : "—")}
        {line("Ad status", <AdStatusCell row={row} ctx={ctx} />)}
        {line("Hook rate", <NumCell row={row} ctx={ctx} k="hookRate" />)}
        {line("Hold rate", <NumCell row={row} ctx={ctx} k="holdRate" />)}
        {line("Leads", <NumCell row={row} ctx={ctx} k="leads" />)}
        {line("Conversions", <NumCell row={row} ctx={ctx} k="conversions" />)}
        {line("ROAS", <NumCell row={row} ctx={ctx} k="roas" />)}
        {line("Notes", <TextCell row={row} ctx={ctx} k="notes" placeholder="Add a note" />)}
        {row.ads.some((a) => a.results) && (
          <div className="atk-dads">
            <b>Each Animus number</b>
            {row.ads.map((a) => (
              <span key={a.id}><b>{a.ref}</b>{a.results ? ` · hook ${pctWords(a.results.hookRate)} · hold ${pctWords(a.results.holdRate)} · ${countWords(a.results.leads)} leads · ${roasWords(a.results.roas)}` : " · no results yet"}</span>
            ))}
          </div>
        )}
        {ctx.edit && (
          <div className="atk-dfoot">
            {asking ? (
              <>
                <span>Take {adNoWords(row.adNo)} out of the tracker? Its Animus numbers go with it.{row.taskId ? " The task stays." : ""}</span>
                <button type="button" className="atk-btn" onClick={() => setAsking(false)}>Keep it</button>
                <button type="button" className="atk-btn danger" onClick={onRemove}>Take it out</button>
              </>
            ) : <button type="button" className="atk-btn ghost" onClick={() => setAsking(true)}><Icon name="delete" size={16} />Take this row out</button>}
          </div>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Bringing in the sheet: pick the .xlsx, see what's in it and who's who, then go.

type Preview = {
  tab: string; count: number; highest: number; nextNo: number; editors: { name: string; count: number; editorId: string | null }[];
  repeatedNos: { adNo: number; rows: number[] }[]; sharedAnimus: { ref: string; keptOn: string; alsoOn: string }[]; noNumber: number[];
  newValues: Record<ListKey, string[]>; animus: number; withResults: number; teamId: string | null; alreadyIn: number;
  sample: { adText: string; title: string; editor: string; madeOn: string | null; category: string | null }[];
};

function ImportDialog({ data, onClose, onDone }: { data: TrackerData; onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<{ name: string; b64: string } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [map, setMap] = useState<Record<string, string | null>>({});
  const [team, setTeam] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function pick(f: File | undefined) {
    if (!f) return;
    setErr(null); setPreview(null);
    if (!/\.xlsx$/i.test(f.name)) { setErr("Pick the Excel file (.xlsx). In Google Sheets: File › Download › Microsoft Excel."); return; }
    if (f.size > 2_500_000) { setErr("That file is too big. Download just the sheet as .xlsx and try again."); return; }
    const b64 = await new Promise<string>((ok, bad) => {
      const r = new FileReader();
      r.onload = () => ok(String(r.result).split(",")[1] ?? "");
      r.onerror = () => bad(r.error);
      r.readAsDataURL(f);
    });
    setFile({ name: f.name, b64 });
    setBusy(true);
    try {
      const p = await api<Preview>("/ad-tracker/import", { method: "POST", body: JSON.stringify({ file: b64, dryRun: true }) });
      setPreview(p);
      setMap(Object.fromEntries(p.editors.map((x) => [x.name, x.editorId])));
      setTeam(p.teamId ?? "");
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Couldn't read that file.");
    } finally {
      setBusy(false);
    }
  }
  async function go() {
    if (!file || !preview) return;
    setBusy(true);
    try {
      const r = await api<{ added: number; animus: number; numbered: number; nextNo: number }>("/ad-tracker/import", {
        method: "POST", body: JSON.stringify({ file: file.b64, editorMap: map, teamId: team || null }),
      });
      toast.success(`${r.added} ads brought in. The next approved ad gets ${adNoWords(r.nextNo)}.`);
      onDone();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Couldn't bring the sheet in.");
      setBusy(false);
    }
  }
  const newVals = preview ? LIST_KEYS.filter((k) => preview.newValues[k].length) : [];
  return (
    <Modal onClose={onClose} title="Bring in the VSL Ads Tracker sheet" wide>
      <div className="atk-dialog">
        {!preview && (
          <>
            <p>In Google Sheets, open the tracker and use <b>File › Download › Microsoft Excel (.xlsx)</b>. Then pick that file here. Echo reads the <b>Content Tracking</b> tab, and shows you what it found before anything is saved.</p>
            <label className="atk-file">
              <Icon name="upload_file" size={20} />
              <span>{busy ? "Reading…" : file ? file.name : "Pick the .xlsx file"}</span>
              <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => pick(e.target.files?.[0])} disabled={busy} />
            </label>
          </>
        )}
        {err && <p className="atk-err">{err}</p>}
        {preview && (
          <>
            <div className="atk-found">
              <div><b>{preview.count}</b><span>ads in “{preview.tab}”</span></div>
              <div><b>{adNoWords(preview.highest)}</b><span>highest number</span></div>
              <div><b>{adNoWords(preview.nextNo)}</b><span>next approved ad gets</span></div>
              <div><b>{preview.animus}</b><span>Animus numbers</span></div>
            </div>
            {preview.alreadyIn > 0 && <p className="atk-err">The sheet is already in ({preview.alreadyIn} rows). Take those out in Lists first to bring it in again.</p>}

            <h3>Who is who</h3>
            <p className="atk-sub">The sheet has names; Echo has people. Check each one. “Keep the name” leaves it as written.</p>
            <div className="atk-map">
              {preview.editors.map((x) => (
                <label key={x.name}>
                  <span><b>{x.name}</b><em>{x.count} ad{x.count === 1 ? "" : "s"}</em></span>
                  <Icon name="arrow_forward" size={16} />
                  <select value={map[x.name] ?? ""} onChange={(e) => setMap({ ...map, [x.name]: e.target.value || null })}>
                    <option value="">Keep the name</option>
                    {data.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </label>
              ))}
            </div>

            <h3>Ad brand</h3>
            <p className="atk-sub">Which ad brand these ads were for. Animus sends results for this ad brand's numbers.</p>
            <select className="atk-teampick" value={team} onChange={(e) => setTeam(e.target.value)}>
              <option value="">No team</option>
              {data.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>

            {(preview.repeatedNos.length > 0 || preview.sharedAnimus.length > 0 || preview.noNumber.length > 0 || newVals.length > 0) && (
              <>
                <h3>Worth knowing</h3>
                <ul className="atk-notes">
                  {preview.repeatedNos.length > 0 && (
                    <li>These numbers are on more than one row in the sheet: {preview.repeatedNos.map((x) => adNoWords(x.adNo)).join(", ")}. Every row comes in as it is; you can renumber one later.</li>
                  )}
                  {preview.sharedAnimus.length > 0 && (
                    <li>{preview.sharedAnimus.length} Animus number{preview.sharedAnimus.length === 1 ? " is" : "s are"} on more than one row ({preview.sharedAnimus.slice(0, 4).map((x) => `${x.ref} on ${x.keptOn} and ${x.alsoOn}`).join("; ")}{preview.sharedAnimus.length > 4 ? "…" : ""}). Each stays on its first row only, with a note on the others, so its results aren't counted twice.</li>
                  )}
                  {preview.noNumber.length > 0 && <li>{preview.noNumber.length} row{preview.noNumber.length === 1 ? " has" : "s have"} no Ad ID; they come in without a number.</li>}
                  {newVals.length > 0 && <li>New list choices from the sheet get added: {newVals.map((k) => `${LIST_WORDS[k]} — ${preview.newValues[k].join(", ")}`).join("; ")}.</li>}
                  <li>{preview.withResults} rows have results typed in (hook, hold, leads…). They come in too; Animus's numbers take over where it sends them.</li>
                </ul>
              </>
            )}
            <div className="atk-dbtns">
              <button type="button" className="atk-btn" onClick={() => { setPreview(null); setFile(null); }} disabled={busy}>Pick another file</button>
              <button type="button" className="atk-btn on" onClick={go} disabled={busy || preview.alreadyIn > 0}>
                {busy ? "Bringing in…" : `Bring in ${preview.count} ads`}
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// The dropdown lists (one choice per line) and the next number.

function ListsDialog({ data, onClose, onSaved, onReload }: {
  data: TrackerData; onClose: () => void; onSaved: (t: Pick<TrackerData, "lists" | "nextNo">) => void; onReload: () => void;
}) {
  const [text, setText] = useState<Record<ListKey, string>>(() => Object.fromEntries(LIST_KEYS.map((k) => [k, data.lists[k].join("\n")])) as Record<ListKey, string>);
  const [next, setNext] = useState(data.nextNo == null ? "" : String(data.nextNo));
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  // the lists: Admins and the Super Admin; the next number: whoever runs the tracker
  const canLists = !!data.canLists;
  const canNext = data.canEdit;
  const navigate = useNavigate();
  // Category comes from the Ads task types (Settings); rows with other names can be moved onto them
  const fromTypes = !!data.categoryFromTypes;
  const oldCats = useMemo(() => {
    const n = new Map<string, number>();
    for (const r of data.rows) if (r.category && !data.lists.category.includes(r.category)) n.set(r.category, (n.get(r.category) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1]);
  }, [data.rows, data.lists.category]);
  const [moveTo, setMoveTo] = useState<Record<string, string>>({});
  async function moveCat(from: string) {
    const to = moveTo[from];
    if (!to) return;
    setBusy(true);
    try {
      const r = await api<{ moved: number; to: string }>("/ad-tracker/categories", { method: "PUT", body: JSON.stringify({ from, to }) });
      toast.success(`${r.moved} ad${r.moved === 1 ? "" : "s"} moved from ${from} to ${r.to}.`);
      onReload();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't move them.");
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    const lists = Object.fromEntries(LIST_KEYS.map((k) => [k, text[k].split("\n").map((s) => s.trim()).filter(Boolean)]));
    const n = !canNext || next.trim() === "" ? null : adNoOf(next);
    if (canNext && next.trim() !== "" && n == null) { toast.error("Type the next number, like 212."); return; }
    setBusy(true);
    try {
      const t = await api<Pick<TrackerData, "lists" | "nextNo">>("/ad-tracker/settings", {
        method: "PUT", body: JSON.stringify({ ...(canLists ? { lists } : {}), ...(n != null && n !== data.nextNo ? { nextNo: n } : {}) }),
      });
      onSaved(t);
      forgetAdLists(); // the task form asks again
      if (n != null && n !== data.nextNo) onReload();
      toast.success("Lists saved.");
      onClose();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't save the lists.");
    } finally {
      setBusy(false);
    }
  }
  async function takeOut() {
    setBusy(true);
    try {
      const r = await api<{ removed: number }>("/ad-tracker/import", { method: "DELETE" });
      toast.success(`${r.removed} rows from the sheet taken out. Bring it in again when you're ready.`);
      onReload();
      onClose();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't take them out.");
      setBusy(false);
    }
  }
  return (
    <Modal onClose={onClose} title="Lists" wide>
      <div className="atk-dialog">
        <p className="atk-sub">
          The choices for each ad, one per line. New Ad tasks pick their Persona, Angle and Format from these, and so does each cell here. Rows that already use a choice keep it.
          {!canLists && " Only an Admin or the Super Admin changes them."}
        </p>
        <div className="atk-lists">
          {LIST_KEYS.map((k) => k === "category" && fromTypes ? (
            <div key={k} className="atk-fromtypes">
              <b>{LIST_WORDS[k]}</b>
              <ul>{data.lists.category.map((c) => <li key={c}>{c}</li>)}</ul>
              <span>The Ads task types. An approved ad gets its type's.</span>
              <button type="button" className="atk-btn ghost" onClick={() => { onClose(); navigate("/settings?s=tasks"); }}>Change in Settings › Tasks &amp; time</button>
            </div>
          ) : (
            <label key={k}>
              <b>{LIST_WORDS[k]}</b>
              <textarea rows={8} value={text[k]} readOnly={!canLists} onChange={(e) => setText({ ...text, [k]: e.target.value })} />
            </label>
          ))}
        </div>
        {fromTypes && canLists && oldCats.length > 0 && (
          <>
            <h3>Old categories</h3>
            <p className="atk-sub">These rows still have a Category that isn't an Ads task type (from the sheet, or a type since renamed). Pick the type each one is, and move them.</p>
            <div className="atk-moves">
              {oldCats.map(([from, n]) => (
                <div key={from} className="atk-move">
                  <span><b>{from}</b> · {n} ad{n === 1 ? "" : "s"}</span>
                  <span className="atk-move-arrow" aria-hidden="true">→</span>
                  <select className="t" value={moveTo[from] ?? ""} aria-label={`Type for ${from}`} onChange={(e) => setMoveTo({ ...moveTo, [from]: e.target.value })}>
                    <option value="">Keep as it is</option>
                    {data.lists.category.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                  <button type="button" className="atk-btn on" disabled={!moveTo[from] || busy} onClick={() => moveCat(from)}>Move</button>
                </div>
              ))}
            </div>
          </>
        )}
        {canNext && (
          <>
            <h3>Next ADID</h3>
            <p className="atk-sub">The next new Ad task gets this ADID, then the one after it, and keeps it here once approved. {data.nextNo == null ? "Numbering hasn't started; bringing in the sheet starts it after its highest number." : ""}</p>
            <span className="atk-noedit big"><span>ADID</span><input inputMode="numeric" value={next} onChange={(e) => setNext(e.target.value)} placeholder="212" aria-label="Next ADID" /></span>
          </>
        )}
        {canNext && data.importedAt && (
          <>
            <h3>The sheet</h3>
            <p className="atk-sub">Brought in {new Date(data.importedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", hour12: true })}{data.importedBy ? ` by ${data.importedBy}` : ""}.</p>
            {asking ? (
              <div className="atk-dfoot">
                <span>Take every row that came from the sheet out, to bring it in again? Changes made to those rows in Echo go too.</span>
                <button type="button" className="atk-btn" onClick={() => setAsking(false)}>Keep them</button>
                <button type="button" className="atk-btn danger" onClick={takeOut} disabled={busy}>Take them out</button>
              </div>
            ) : <button type="button" className="atk-btn ghost" onClick={() => setAsking(true)}>Take the sheet's rows out…</button>}
          </>
        )}
        <div className="atk-dbtns">
          <button type="button" className="atk-btn" onClick={onClose}>Cancel</button>
          <button type="button" className="atk-btn on" onClick={save} disabled={busy}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </div>
    </Modal>
  );
}
