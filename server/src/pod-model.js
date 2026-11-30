// Pods: the rules, with no database and no requests, so they can be tested on
// their own (scripts/pod-model-test.mjs). Brought over from Team Metrix's
// model.js; the checks and the "who may be on a channel" rule are the same.
//
// One month's structure:
//   pods:     [{ id, name, kind, color, description, sortOrder }]    kind: organic | ads | floater
//   members:  { [editorId]: { podId, roles: ["lead", …] } }          one pod each
//   channels: { [key]: { podId|null, ownerId|null, backupId|null, ownerPct, crew: [editorId] } }
// A channel's key is "c:<workspace id>" (an Echo channel) or "a:<ad team id>" (an Ads team).
// A channel with no pod keeps its setup, ready for when it's placed again.

export const KINDS = ["organic", "ads", "floater"];
export const ROLES = [
  { id: "lead", label: "Pod lead" },
  { id: "owner", label: "Channel owner" },
  { id: "editor", label: "Editor" },
  { id: "qc", label: "QC" },
  { id: "floater", label: "Floater" },
];
const ROLE_IDS = new Set(ROLES.map((r) => r.id));
export const DEFAULT_OWNER_PCT = 40;
// a pod's kinds of work (task types' kinds); none set = every kind. A pod
// chooses only what it makes — Social, Ads or both; Service and Project work
// (AI jobs, shoots, scheduling, reports, projects) is every pod's.
export const WORK_KINDS = ["social", "ad", "service", "project"];
export const CONTENT_KINDS = ["social", "ad"];
const SHARED_KINDS = ["service", "project"];
const KIND_WORDS = { social: "Social", ad: "Ads", service: "Service", project: "Project" };
const andWords = (w) => (w.length < 2 ? w.join("") : `${w.slice(0, -1).join(", ")} and ${w[w.length - 1]}`);
// both Social and Ads (or nothing set): null, every kind; else what it makes, with Service and Project
export function cleanKinds(v) {
  if (!Array.isArray(v)) return null;
  const made = CONTENT_KINDS.filter((x) => v.includes(x));
  return made.length === CONTENT_KINDS.length ? null : WORK_KINDS.filter((x) => made.includes(x) || SHARED_KINDS.includes(x));
}
// What a pod makes, as Set goals, Pod goals and the checks read it (the user's call, 28 Nov
// 2026): what's ticked on it, and Social too when it holds a channel, Ads too when it holds
// an ad brand — holding one is making it. null: every kind. places: its channel keys
// (c:<channel>, a:<ad brand>).
export function madeKinds(workKinds, places) {
  const k = cleanKinds(workKinds);
  if (!k) return null;
  const made = CONTENT_KINDS.filter((x) => k.includes(x)
    || (x === "social" && places.some((p) => p.startsWith("c:")))
    || (x === "ad" && places.some((p) => p.startsWith("a:"))));
  return cleanKinds(made);
}
export const POD_COLORS = ["#2f6b4f", "#1f6f8b", "#a36a00", "#7a4fb5", "#b8520f", "#4a6b2f", "#9b2f5f", "#5d6b62"];

export const emptyStructure = () => ({ pods: [], members: {}, channels: {} });

export function sortedPods(s) {
  return [...(s.pods ?? [])].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || String(a.name).localeCompare(String(b.name)));
}
export const podById = (s, id) => (s.pods ?? []).find((p) => p.id === id) ?? null;
export const isFloaterPod = (s, id) => podById(s, id)?.kind === "floater";
export const podOf = (s, editorId) => s.members?.[editorId]?.podId ?? null;
export const rolesOf = (s, editorId) => s.members?.[editorId]?.roles ?? [];

// May this person own or work on a channel in that pod? Its own people, and floaters from any pod.
export function belongs(s, podId, editorId) {
  if (!editorId || !podId) return false;
  const mp = podOf(s, editorId);
  return !!mp && (mp === podId || isFloaterPod(s, mp));
}

// Everyone working on a channel; the owner always counts as one of them.
export function peopleOn(s, key) {
  const c = s.channels?.[key];
  if (!c) return [];
  const list = [...(c.crew ?? [])];
  if (c.ownerId && !list.includes(c.ownerId)) list.unshift(c.ownerId);
  return list;
}
export const channelsOfPod = (s, podId) => Object.keys(s.channels ?? {}).filter((k) => s.channels[k].podId === podId);
export const membersOfPod = (s, podId) => Object.keys(s.members ?? {}).filter((id) => s.members[id].podId === podId);
export const ownedBy = (s, editorId) => Object.keys(s.channels ?? {}).filter((k) => s.channels[k].podId && s.channels[k].ownerId === editorId);
export const workedOnBy = (s, editorId) => Object.keys(s.channels ?? {}).filter((k) => s.channels[k].podId && peopleOn(s, k).includes(editorId));

// Made whole after any change: unknown pods, people and channels dropped; a
// channel's owner, backup and crew must sit in its pod or be floaters; the owner
// is always on the crew. A channel with no pod keeps its setup untouched.
export function prune(input, { people = null, channelKeys = null } = {}) {
  const s = emptyStructure();
  const podIds = new Set();
  for (const p of input.pods ?? []) {
    if (!p?.id || podIds.has(p.id)) continue;
    podIds.add(p.id);
    s.pods.push({
      id: p.id, name: String(p.name ?? "").trim() || "Pod", kind: KINDS.includes(p.kind) ? p.kind : "organic",
      color: /^#[0-9a-f]{6}$/i.test(p.color ?? "") ? p.color.toLowerCase() : POD_COLORS[0],
      description: String(p.description ?? ""), sortOrder: Number.isFinite(+p.sortOrder) ? Math.round(+p.sortOrder) : 0,
      workKinds: cleanKinds(p.workKinds),
    });
  }
  const known = people ? new Set(people) : null;
  for (const [id, m] of Object.entries(input.members ?? {})) {
    if (!m || !podIds.has(m.podId) || (known && !known.has(id))) continue;
    s.members[id] = { podId: m.podId, roles: [...new Set((m.roles ?? []).filter((r) => ROLE_IDS.has(r)))] };
  }
  const keys = channelKeys ? new Set(channelKeys) : null;
  for (const [key, c] of Object.entries(input.channels ?? {})) {
    if (!c || (keys && !keys.has(key))) continue;
    const podId = podIds.has(c.podId) ? c.podId : null;
    const pct = Number(c.ownerPct);
    const real = (id) => (id && (!known || known.has(id)) ? id : null);
    let ownerId = real(c.ownerId), backupId = real(c.backupId);
    let crew = [...new Set((c.crew ?? []).map(real).filter(Boolean))];
    if (podId) {
      const ok = (id) => belongs(s, podId, id);
      if (!ok(ownerId)) ownerId = null;
      if (!ok(backupId)) backupId = null;
      crew = crew.filter(ok);
      if (ownerId && !crew.includes(ownerId)) crew.unshift(ownerId);
    }
    if (!podId && !ownerId && !backupId && !crew.length) continue; // nothing to keep
    s.channels[key] = { podId, ownerId, backupId, ownerPct: Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : DEFAULT_OWNER_PCT, crew };
  }
  return s;
}

// A pod's size (the user's rule, 26 Nov 2026): so many people at most — Settings › Workspace ›
// People in a pod (28 Nov: the team grows), 2 till it's set. A pod may hold any number of
// channels: the one-channel-per-person limit was dropped on 30 Nov at the user's word (the team
// has many channels, more than people).
export const POD_MAX_PEOPLE = 2;
export const POD_MAX_LIMIT = 10;
// the limit from the org's settings (settings.pods.maxPeople), else the default
export const podMaxOf = (settings) => {
  const n = Number(settings?.pods?.maxPeople);
  return Number.isInteger(n) && n >= 1 && n <= POD_MAX_LIMIT ? n : POD_MAX_PEOPLE;
};

// The checks. Errors are things that are wrong; warnings are worth a look.
//   people:   [{ id, name, senior, oversees, capacityHours, goalHours, goalKinds }]   (active team members)
//             goalKinds: the kinds of work their goals this month are in
//   channels: [{ key, name }]
// oversees: a Manager or Asst. Manager, who looks after every pod (not warned for being in none).
// maxPeople: the most people a pod may have (podMaxOf, Settings › Workspace).
export function validate({ struct, people = [], channels = [], maxPeople = POD_MAX_PEOPLE }) {
  const s = struct ?? emptyStructure();
  const errors = [], warnings = [];
  const person = new Map(people.map((p) => [p.id, p]));
  const name = (id) => person.get(id)?.name ?? "Someone";
  const chName = new Map(channels.map((c) => [c.key, c.name]));

  // ---- errors ----
  const seen = new Map();
  for (const p of people) {
    const n = String(p.name ?? "").trim().toLowerCase();
    if (!n) continue;
    if (seen.has(n)) errors.push({ code: "duplicate-name", ref: p.id, msg: `Two people are called "${p.name}". Give one of them a different name in Team › Roster.` });
    seen.set(n, true);
  }
  for (const [key, c] of Object.entries(s.channels)) {
    if (!c.podId || !chName.has(key)) continue;
    const ch = chName.get(key);
    if (!c.ownerId) { errors.push({ code: "no-owner", ref: key, msg: `${ch} has no owner.` }); continue; }
    if (!belongs(s, c.podId, c.ownerId)) errors.push({ code: "owner-outside-pod", ref: key, msg: `${name(c.ownerId)} owns ${ch} but isn't in its pod.` });
    for (const id of c.crew) {
      if (!belongs(s, c.podId, id)) errors.push({ code: "worker-outside-pod", ref: key, msg: `${name(id)} works on ${ch} but isn't in its pod.` });
    }
  }
  for (const pod of sortedPods(s)) {
    const n = membersOfPod(s, pod.id).filter((id) => person.has(id)).length;
    if (n > maxPeople) errors.push({ code: "pod-too-big", ref: pod.id, msg: `${pod.name} has ${n} people — a pod is ${maxPeople} ${maxPeople === 1 ? "person" : "people"} at most (Settings › Workspace).` });
  }

  // ---- warnings ----
  for (const pod of sortedPods(s)) {
    const ids = membersOfPod(s, pod.id).filter((id) => person.has(id));
    if (pod.kind !== "floater" && !ids.some((id) => rolesOf(s, id).includes("lead"))) {
      warnings.push({ code: "no-pod-lead", ref: pod.id, msg: `${pod.name} has no pod lead.` });
    }
    if (ids.length && !ids.some((id) => person.get(id).senior)) warnings.push({ code: "no-senior", ref: pod.id, msg: `${pod.name} has no senior.` });
    // their full capacity, as Set goals has it (the user's call, 28 Nov 2026: owning a channel's
    // work is already in their goals as Service jobs, so no owner share comes off it)
    const capacity = ids.reduce((t, id) => t + (Number(person.get(id).capacityHours) || 0), 0);
    const load = ids.reduce((t, id) => t + (Number(person.get(id).goalHours) || 0), 0);
    if (capacity > 0 && load > capacity) {
      warnings.push({ code: "over-capacity", ref: pod.id, msg: `${pod.name} needs ${round1(load)} hours of goals against ${round1(capacity)} hours of capacity.` });
    }
    // goals in something the pod doesn't make (Ads goals in a Social pod): one line for the pod.
    // Holding an ad brand makes Ads, holding a channel makes Social (madeKinds)
    const made = madeKinds(pod.workKinds, channelsOfPod(s, pod.id).filter((k) => chName.has(k)));
    if (made) {
      const outOf = (id) => (person.get(id).goalKinds ?? []).filter((k) => CONTENT_KINDS.includes(k) && !made.includes(k));
      const who = ids.filter((id) => outOf(id).length);
      if (who.length) {
        const kinds = andWords(CONTENT_KINDS.filter((k) => who.some((id) => outOf(id).includes(k))).map((k) => KIND_WORDS[k]));
        warnings.push({
          code: "goal-outside-pod", ref: pod.id,
          msg: `${andWords(who.map(name))} ${who.length === 1 ? "has" : "have"} ${kinds} goals, but ${pod.name} doesn't make ${kinds}. Clear those goals, or tick ${kinds} for the pod.`,
        });
      }
    }
  }
  for (const [key, c] of Object.entries(s.channels)) {
    if (!c.podId || !chName.has(key)) continue;
    const crew = peopleOn(s, key);
    if (!crew.length) warnings.push({ code: "channel-no-people", ref: key, msg: `Nobody is working on ${chName.get(key)}.` });
    else if (crew.length === 1) warnings.push({ code: "channel-one-person", ref: key, msg: `${chName.get(key)} has only one person on it, so no cover if they're away.` });
  }
  // (no limit on how many channels one person owns: dropped 30 Nov with the pods' channel limit)
  for (const p of people) {
    if (!p.oversees && !s.members[p.id]) warnings.push({ code: "member-no-pod", ref: p.id, msg: `${p.name} isn't in any pod.` });
  }
  return { errors, warnings, ok: errors.length === 0 };
}

const round1 = (n) => Math.round(n * 10) / 10;
