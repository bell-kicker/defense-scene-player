import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const scripts = ["js/subtitle-plan.js", "js/baseline.js", "js/baseline-save.js", "js/subtitle-sync.js"].map(read);
const seed = JSON.parse(read("data/subtitle-plan.seed.json"));
const shared = JSON.parse(read("data/subtitle-plan.json"));
const legacy = JSON.parse(read("data/subtitle-plan.legacy-20261201.json"));
const api = "https://api.github.com/repos/bell-kicker/defense-scene-player/contents/data/subtitle-plan.json";
const tokenKey = "defensePromo.baseline.githubToken.v1";
const draftKey = "defensePromo.subtitlePlan.v1";
const metaKey = "defensePromo.subtitlePlan.sync.v1";
const clone = (v) => JSON.parse(JSON.stringify(v));
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64");

function setup({ remote = shared, stored = {}, token } = {}) {
  const store = new Map(Object.entries(stored));
  if (token) store.set(tokenKey, token);
  const calls = [];
  let file = remote ? { plan: clone(remote), sha: "sha-1" } : null;
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const u = String(url);
    if (u.startsWith("data/subtitle-plan.seed.json")) return { ok: true, json: async () => clone(seed) };
    if (u.startsWith("data/subtitle-plan.legacy")) return { ok: true, json: async () => clone(legacy) };
    if (u.startsWith("data/subtitle-plan.json")) return file ? { ok: true, json: async () => clone(file.plan) } : { ok: false, status: 404 };
    if (u.startsWith(api) && init.method === "PUT") {
      const body = JSON.parse(init.body);
      file = { plan: JSON.parse(Buffer.from(body.content, "base64").toString("utf8")), sha: "sha-2" };
      return { ok: true, status: 200, json: async () => ({}) };
    }
    if (u.startsWith(api)) {
      return file ? { ok: true, json: async () => ({ sha: file.sha, encoding: "base64", content: b64(file.plan) }) }
        : { ok: false, status: 404 };
    }
    return { ok: false, status: 404 };
  };
  const events = new EventTarget();
  const statuses = [];
  events.addEventListener("subtitle-sync-status", (e) => statuses.push(e.detail.state));
  const timers = [];
  const ctx = vm.createContext({
    fetch, CustomEvent, TextEncoder, TextDecoder, btoa, atob, Date, JSON,
    addEventListener: events.addEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: () => {},
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
  });
  ctx.globalThis = ctx;
  scripts.forEach((s) => vm.runInContext(s, ctx));
  return { ctx, Plan: ctx.SubtitlePlan, Sync: ctx.SubtitleSync, store, calls, statuses, timers,
    remote: () => file, puts: () => calls.filter((c) => c.init.method === "PUT") };
}

test("seed and shared plan are valid and exclude F11A-8 and keep the other F11 scenes and remaining barnacle B scene between F17 and F18", () => {
  const { Plan } = setup();
  for (const plan of [seed, shared]) {
    const result = Plan.validate(plan);
    assert.deepEqual([...result.errors], []);
    const ids = plan.scenes.map((s) => s.sceneId);
    assert.equal(ids.length, 33);
    assert.equal(ids[0], "F01");
    assert.ok(!ids.includes("F11A-8") && !ids.includes("F17B-1"));
    assert.deepEqual(ids.slice(ids.indexOf("F10"), ids.indexOf("F12") + 1),
      ["F10", "F11A-1", "F11A-2", "F11A-3", "F11A-4", "F11A-5", "F11A-6", "F11A-7", "F11C", "F12"]);
    assert.deepEqual(ids.slice(ids.indexOf("F17"), ids.indexOf("F17") + 3), ["F17", "F17B-2", "F18"]);
  }
  const f18 = shared.scenes.find((s) => s.sceneId === "F18");
  assert.ok(!f18.label.includes("옥상") && f18.cues.every((c) => !c.text.includes("옥상")));
});

test("opens the shared GitHub plan on a fresh device", async () => {
  const { Sync, store } = setup();
  const plan = await Sync.loadInitial();
  assert.equal(plan.updatedAt, shared.updatedAt);
  assert.equal(JSON.parse(store.get(metaKey)).pending, false);
  assert.equal(Sync.isPending(), false);
});

test("an edit with a token is written to data/subtitle-plan.json and loads on another device", async () => {
  const a = setup({ token: "t" });
  const plan = await a.Sync.loadInitial();
  plan.scenes.find((s) => s.sceneId === "F18").cues[0].text = "수정 문구";
  a.Plan.save(plan);
  a.Sync.changed(plan);
  await a.Sync.save();
  const put = a.puts();
  assert.equal(put.length, 1);
  const body = JSON.parse(put[0].init.body);
  assert.equal(body.sha, "sha-1");
  assert.equal(body.branch, "main");
  assert.equal(a.Sync.isPending(), false);
  assert.equal(a.statuses.at(-1), "ok");
  const b = setup({ remote: a.remote().plan });
  const other = await b.Sync.loadInitial();
  assert.equal(other.scenes.find((s) => s.sceneId === "F18").cues[0].text, "수정 문구");
});

test("without a token edits stay on this device as pending and nothing is pushed", async () => {
  const { Sync, Plan, puts, statuses } = setup();
  const plan = await Sync.loadInitial();
  Plan.save(plan);
  Sync.changed(plan);
  await Sync.save();
  assert.equal(puts().length, 0);
  assert.equal(Sync.isPending(), true);
  assert.equal(statuses.at(-1), "local");
});

test("a pending draft older than the shared plan does not overwrite it", async () => {
  const newer = clone(shared);
  newer.updatedAt = "2099-01-01T00:00:00+09:00";
  const draft = clone(shared);
  draft.scenes[0].cues[0].text = "오래된 초안";
  const { Sync, store, puts } = setup({ remote: newer, token: "t", stored: {
    [draftKey]: JSON.stringify(draft), [metaKey]: JSON.stringify({ pending: true, remoteUpdatedAt: shared.updatedAt }) } });
  const plan = await Sync.loadInitial();
  assert.equal(plan.updatedAt, newer.updatedAt);
  assert.ok(store.get(draftKey + ".backup").includes("오래된 초안"));
  assert.equal(puts().length, 0);
});

test("a pre-sync localStorage draft keeps PD edits on top of the shared plan", async () => {
  const draft = clone(legacy);
  draft.scenes.find((s) => s.sceneId === "F06").cues[0].text = "PD 수정";
  const { Sync, timers } = setup({ token: "t", stored: { [draftKey]: JSON.stringify(draft) } });
  const plan = await Sync.loadInitial();
  assert.equal(plan.scenes.find((s) => s.sceneId === "F06").cues[0].text, "PD 수정");
  assert.equal(plan.scenes.find((s) => s.sceneId === "F18").label, "전환 · 정박지 도크");
  assert.equal(plan.scenes.length, 33);
  assert.equal(Sync.isPending(), true);
  assert.ok(timers.length > 0);
});

test("an untouched pre-sync draft simply opens the shared plan", async () => {
  const { Sync } = setup({ stored: { [draftKey]: JSON.stringify(legacy) } });
  const plan = await Sync.loadInitial();
  assert.equal(plan.scenes.find((s) => s.sceneId === "F18").cues[0].text, shared.scenes.find((s) => s.sceneId === "F18").cues[0].text);
  assert.equal(Sync.isPending(), false);
});
