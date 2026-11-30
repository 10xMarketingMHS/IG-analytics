// Checks the pod rules (src/pod-model.js). Run: npm run test:pods
// The cases follow Team Metrix's own tests (tests/cases.js there).
import assert from "node:assert/strict";
import { belongs, cleanKinds, madeKinds, peopleOn, podMaxOf, prune, validate, workedOnBy, ownedBy } from "../src/pod-model.js";

let ok = 0, bad = 0;
const check = (name, fn) => {
  try { fn(); ok++; console.log(`PASS  ${name}`); } catch (e) { bad++; console.log(`FAIL  ${name}\n      ${e.message}`); }
};
const codes = (list) => list.map((x) => x.code);

// two pods and a floater, like Team Metrix's fixture
const people = [
  { id: "m1", name: "Basha", senior: true, capacityHours: 100, goalHours: 0 },
  { id: "m2", name: "Kamesh", senior: true, capacityHours: 100, goalHours: 0 },
  { id: "m3", name: "Rahul", senior: false, capacityHours: 80, goalHours: 0 },
  { id: "m4", name: "Varadharaj", senior: true, capacityHours: 100, goalHours: 0 },
  { id: "m5", name: "Ashwin", senior: true, capacityHours: 60, goalHours: 0 },
];
const channels = [
  { key: "c:b1", name: "Doctor Farmer" }, { key: "c:b2", name: "My Health Summit" },
  { key: "c:b3", name: "My Health School" }, { key: "a:t1", name: "VSL" },
];
const base = () => ({
  pods: [
    { id: "p1", name: "Pod A", kind: "organic", color: "#2f6b4f", sortOrder: 1 },
    { id: "p2", name: "Pod B", kind: "organic", color: "#a36a00", sortOrder: 2 },
    { id: "pf", name: "Floater", kind: "floater", color: "#5d6b62", sortOrder: 9 },
  ],
  members: {
    m1: { podId: "p1", roles: ["lead", "owner"] }, m2: { podId: "p1", roles: ["owner"] }, m3: { podId: "p1", roles: ["editor"] },
    m4: { podId: "p2", roles: ["lead", "owner"] }, m5: { podId: "pf", roles: ["qc", "floater"] },
  },
  channels: {
    "c:b1": { podId: "p1", ownerId: "m2", backupId: "m1", ownerPct: 40, crew: ["m2", "m3"] },
    "c:b2": { podId: "p1", ownerId: "m1", backupId: "m2", ownerPct: 40, crew: ["m1", "m3"] },
    "c:b3": { podId: "p2", ownerId: "m4", backupId: "m5", ownerPct: 40, crew: ["m4", "m5"] },
    "a:t1": { podId: "p2", ownerId: "m4", backupId: "m5", ownerPct: 40, crew: ["m4", "m5"] },
  },
});
const ids = people.map((p) => p.id), keys = channels.map((c) => c.key);

// base() with 2 people in each pod: Rahul goes to the floaters (still on Pod A's channels), Ashwin to Pod B
const twoEach = () => { const s = base(); s.members.m3.podId = "pf"; s.members.m5.podId = "p2"; return s; };
check("a well-built structure has no errors", () => {
  const v = validate({ struct: prune(twoEach()), people, channels });
  assert.deepEqual(v.errors, []);
  assert.equal(v.ok, true);
});
check("a pod of more than 2 people is an error (the default limit)", () => {
  const e = validate({ struct: prune(base()), people, channels }).errors.filter((x) => x.code === "pod-too-big");
  assert.deepEqual(e.map((x) => x.ref), ["p1"]); // Pod A has 3
  assert.equal(e[0].msg, "Pod A has 3 people — a pod is 2 people at most (Settings › Workspace).");
});
check("the limit is a setting: 3 lets Pod A keep 3 people; 1 makes every pod of 2 too big", () => {
  assert.equal(podMaxOf(undefined), 2); assert.equal(podMaxOf({}), 2);
  assert.equal(podMaxOf({ pods: { maxPeople: 4 } }), 4);
  assert.equal(podMaxOf({ pods: { maxPeople: 0 } }), 2); assert.equal(podMaxOf({ pods: { maxPeople: 11 } }), 2); assert.equal(podMaxOf({ pods: { maxPeople: 2.5 } }), 2);
  const three = validate({ struct: prune(base()), people, channels, maxPeople: 3 }).errors;
  assert.ok(!three.some((x) => x.code === "pod-too-big"));
  const one = validate({ struct: prune(twoEach()), people, channels, maxPeople: 1 }).errors.filter((x) => x.code === "pod-too-big");
  assert.deepEqual(one.map((x) => x.ref).sort(), ["p1", "p2"]);
  assert.equal(one.find((x) => x.ref === "p1").msg, "Pod A has 2 people — a pod is 1 person at most (Settings › Workspace).");
});
check("a pod may hold any number of channels (no one-per-person limit since 30 Nov)", () => {
  // base: Pod B is 1 person with a channel and an Ads team
  const all = (r) => [...r.errors, ...r.warnings];
  assert.ok(!all(validate({ struct: prune(base()), people, channels })).some((x) => /channels? —/.test(x.msg) && x.ref === "p2"));
  // 2 people with three channels, and with five
  const ch = [...channels, { key: "c:b5", name: "Five" }, { key: "c:b6", name: "Six" }, { key: "c:b7", name: "Seven" }];
  const s = twoEach();
  for (const k of ["c:b5", "c:b6", "c:b7"]) s.channels[k] = { podId: "p1", ownerId: "m1", crew: ["m1", "m2"] };
  const r = validate({ struct: prune(s), people, channels: ch });
  assert.ok(!r.errors.some((x) => x.ref === "p1" && /channels/.test(x.msg)), r.errors.map((x) => x.msg).join(" | "));
});
check("a floater may own and work on a channel in another pod", () => {
  const s = prune(base());
  assert.equal(belongs(s, "p2", "m5"), true);
  assert.equal(belongs(s, "p2", "m1"), false);
});
check("a channel with no owner is an error", () => {
  const s = base(); s.channels["c:b1"].ownerId = null;
  assert.ok(codes(validate({ struct: prune(s), people, channels }).errors).includes("no-owner"));
});
check("prune drops an owner outside the pod, so it reads as no owner", () => {
  const s = base(); s.channels["c:b1"].ownerId = "m4";
  const p = prune(s, { people: ids, channelKeys: keys });
  assert.equal(p.channels["c:b1"].ownerId, null);
  assert.ok(codes(validate({ struct: p, people, channels }).errors).includes("no-owner"));
});
check("unpruned, an owner or crew member outside the pod is an error", () => {
  const s = base(); s.channels["c:b1"].ownerId = "m4"; s.channels["c:b2"].crew.push("m4");
  const e = codes(validate({ struct: s, people, channels }).errors);
  assert.ok(e.includes("owner-outside-pod") && e.includes("worker-outside-pod"));
});
check("moving someone to another pod drops them from the old pod's channels", () => {
  const s = base(); s.members.m3.podId = "p2";
  const p = prune(s, { people: ids, channelKeys: keys });
  assert.deepEqual(p.channels["c:b1"].crew, ["m2"]);
  assert.deepEqual(p.channels["c:b2"].crew, ["m1"]);
});
check("the owner is always on the channel", () => {
  const s = base(); s.channels["c:b1"].crew = ["m3"];
  const p = prune(s);
  assert.deepEqual(p.channels["c:b1"].crew, ["m2", "m3"]);
  assert.deepEqual(peopleOn(p, "c:b1"), ["m2", "m3"]);
});
check("a channel taken out of every pod keeps its setup", () => {
  const s = base(); s.channels["c:b1"].podId = null; s.members.m2.podId = "p2";
  const p = prune(s, { people: ids, channelKeys: keys });
  assert.equal(p.channels["c:b1"].podId, null);
  assert.equal(p.channels["c:b1"].ownerId, "m2");
  assert.deepEqual(p.channels["c:b1"].crew, ["m2", "m3"]);
});
check("deleting a pod frees its people and parks its channels", () => {
  const s = base(); s.pods = s.pods.filter((x) => x.id !== "p2");
  const p = prune(s, { people: ids, channelKeys: keys });
  assert.equal(p.members.m4, undefined);
  assert.equal(p.channels["c:b3"].podId, null);
  assert.equal(p.channels["c:b3"].ownerId, "m4");
});
check("unknown people, channels and roles are dropped", () => {
  const s = base(); s.members.zz = { podId: "p1", roles: [] }; s.members.m1.roles.push("boss"); s.channels["c:zz"] = { podId: "p1", ownerId: "m1", crew: [] };
  const p = prune(s, { people: ids, channelKeys: keys });
  assert.equal(p.members.zz, undefined);
  assert.deepEqual(p.members.m1.roles, ["lead", "owner"]);
  assert.equal(p.channels["c:zz"], undefined);
});
check("a pod with no lead is a warning, a floater pod isn't", () => {
  const s = base(); s.members.m1.roles = ["owner"];
  const w = validate({ struct: prune(s), people, channels }).warnings;
  assert.ok(w.some((x) => x.code === "no-pod-lead" && x.ref === "p1"));
  assert.ok(!w.some((x) => x.code === "no-pod-lead" && x.ref === "pf"));
});
check("a pod with no senior is a warning", () => {
  const ppl = people.map((p) => (p.id === "m4" ? { ...p, senior: false } : p));
  assert.ok(validate({ struct: prune(base()), people: ppl, channels }).warnings.some((x) => x.code === "no-senior" && x.ref === "p2"));
});
check("someone in no pod is a warning, unless they oversee every pod", () => {
  const ppl = [...people, { id: "m6", name: "Kavin", senior: false }, { id: "m7", name: "Muzwer", senior: true, oversees: true }];
  const w = validate({ struct: prune(base()), people: ppl, channels }).warnings;
  assert.ok(w.some((x) => x.code === "member-no-pod" && x.ref === "m6"));
  assert.ok(!w.some((x) => x.ref === "m7"));
});
check("a channel with one person on it is a warning", () => {
  const s = base(); s.channels["c:b1"].crew = ["m2"];
  assert.ok(codes(validate({ struct: prune(s), people, channels }).warnings).includes("channel-one-person"));
});
check("one person may own any number of channels (no warning since 30 Nov)", () => {
  const ch = [...channels, { key: "c:b5", name: "Five" }, { key: "c:b6", name: "Six" }, { key: "c:b7", name: "Seven" }];
  const s = base();
  for (const k of ["c:b5", "c:b6", "c:b7"]) s.channels[k] = { podId: "p2", ownerId: "m4", crew: ["m4", "m5"] };
  // m4 owns b3, t1 (an Ads team), b5, b6 and b7: four channels
  assert.equal(ownedBy(prune(s), "m4").length, 5);
  const r = validate({ struct: prune(s), people, channels: ch });
  assert.ok(![...r.errors, ...r.warnings].some((x) => x.ref === "m4" && /owns/.test(x.msg)));
});
check("a pod planned past its people's full capacity is a warning (owning a channel takes nothing off)", () => {
  const over = people.map((p) => (p.id === "m4" ? { ...p, goalHours: 110 } : p)); // Pod B: Varadharaj alone, 100 hrs
  assert.ok(validate({ struct: prune(base()), people: over, channels }).warnings.some((x) => x.code === "over-capacity" && x.ref === "p2"));
  const fits = people.map((p) => (p.id === "m4" ? { ...p, goalHours: 70 } : p)); // he owns two channels; still 100 hrs
  assert.ok(!validate({ struct: prune(base()), people: fits, channels }).warnings.some((x) => x.code === "over-capacity"));
});
check("who works on what", () => {
  const p = prune(base());
  assert.deepEqual(workedOnBy(p, "m3").sort(), ["c:b1", "c:b2"]);
  assert.deepEqual(workedOnBy(p, "m5").sort(), ["a:t1", "c:b3"]);
});
check("bad pod fields are made safe", () => {
  const p = prune({ pods: [{ id: "x", name: "  ", kind: "weird", color: "red", sortOrder: "a" }] });
  assert.deepEqual(p.pods[0], { id: "x", name: "Pod", kind: "organic", color: "#2f6b4f", description: "", sortOrder: 0, workKinds: null });
});
check("a pod's kinds: Social and Ads (or none set) is every kind; Service and Project are always in", () => {
  assert.equal(cleanKinds(["ad", "social"]), null);
  assert.equal(cleanKinds(undefined), null);
  assert.deepEqual(cleanKinds(["social", "dance"]), ["social", "service", "project"]);
  assert.deepEqual(cleanKinds(["social", "service"]), ["social", "service", "project"]); // an older save without Project
  assert.deepEqual(cleanKinds([]), ["service", "project"]);
  assert.deepEqual(prune({ pods: [{ id: "x", name: "A", workKinds: ["ad"] }] }).pods[0].workKinds, ["ad", "service", "project"]);
});
check("goals in something the pod doesn't make: one warning for the pod; Service goals never", () => {
  const s = base(); s.pods[0].workKinds = ["social"]; // Pod A makes Social
  const ppl = people.map((p) => (p.id === "m3" ? { ...p, goalKinds: ["social", "ad", "service"] } : p.id === "m2" ? { ...p, goalKinds: ["ad"] }
    : p.id === "m1" ? { ...p, goalKinds: ["social", "service"] } : p.id === "m4" ? { ...p, goalKinds: ["ad"] } : p));
  const w = validate({ struct: prune(s), people: ppl, channels }).warnings.filter((x) => x.code === "goal-outside-pod");
  assert.deepEqual(w.map((x) => x.ref), ["p1"]); // m4 has Ads goals, but Pod B makes everything
  assert.equal(w[0].msg, "Kamesh and Rahul have Ads goals, but Pod A doesn't make Ads. Clear those goals, or tick Ads for the pod.");
});
check("holding an ad brand makes a pod make Ads, holding a channel makes it make Social, whatever's ticked", () => {
  assert.equal(madeKinds(["social", "service", "project"], ["c:x", "a:y"]), null); // both: every kind
  assert.deepEqual(madeKinds(["social", "service", "project"], ["c:x"]), ["social", "service", "project"]);
  assert.deepEqual(madeKinds(["ad", "service", "project"], []), ["ad", "service", "project"]);
  assert.equal(madeKinds(["ad", "service", "project"], ["c:x"]), null);
  assert.equal(madeKinds(null, []), null); // nothing ticked: every kind, as before
  // Pod B ticked Social only, but it holds an Ads team: Varadharaj's Ads goals are its work
  const s = base(); s.pods[1].workKinds = ["social", "service", "project"];
  const ppl = people.map((p) => (p.id === "m4" ? { ...p, goalKinds: ["ad"] } : p));
  assert.ok(!validate({ struct: prune(s), people: ppl, channels }).warnings.some((x) => x.code === "goal-outside-pod" && x.ref === "p2"));
  // without the Ads team it would be outside the pod's work
  delete s.channels["a:t1"];
  assert.ok(validate({ struct: prune(s), people: ppl, channels }).warnings.some((x) => x.code === "goal-outside-pod" && x.ref === "p2"));
});

console.log(`\n${ok} passed, ${bad} failed`);
if (bad) process.exit(1);
