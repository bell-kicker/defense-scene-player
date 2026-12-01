import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const scripts = ["baseline.js", "baseline-save.js", "subtitle-plan.js", "subtitle-export.js"].map((name) =>
  readFileSync(new URL("../js/" + name, import.meta.url), "utf8"));
const pendingKey = "defensePromo.baseline.pending.v1";
const tokenKey = "defensePromo.baseline.githubToken.v1";
const url = "https://api.github.com/repos/bell-kicker/defense-scene-player/contents/data/baseline.json";
const scene = { id: "F01", versions: ["first", "second", "third"].map((id) => ({ id })) };
const baselineFile = (scenes) => ({ schemaVersion: 1, scenes });
const plain = (value) => JSON.parse(JSON.stringify(value));

function setup({ pending = {}, fetch } = {}) {
  const stored = new Map([[pendingKey, JSON.stringify(pending)]]);
  const events = new EventTarget();
  const changes = [];
  const statuses = [];
  const timers = new Map();
  let timerId = 0;
  events.addEventListener("defense-baseline-change", (event) => changes.push(plain(event.detail)));
  events.addEventListener("defense-baseline-save-status", (event) => statuses.push(event.detail.status));
  const context = vm.createContext({
    fetch, CustomEvent, TextEncoder, TextDecoder, btoa, atob,
    addEventListener: events.addEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    setTimeout: (fn, delay) => {
      timers.set(++timerId, { fn, delay });
      return timerId;
    },
    clearTimeout: (id) => timers.delete(id),
    localStorage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => stored.set(key, value),
      removeItem: (key) => stored.delete(key),
    },
  });
  scripts.forEach((script) => vm.runInContext(script, context));
  return { baseline: context.DefenseBaseline, saver: context.DefenseBaselineSave,
    stored, changes, statuses, events, timers, exporter: context.SubtitleExport };
}

function remote(scenes, sha = "initial-sha") {
  return {
    ok: true,
    json: async () => ({
      sha, encoding: "base64", content: Buffer.from(JSON.stringify(baselineFile(scenes))).toString("base64"),
    }),
  };
}

function contentOf(request) {
  return JSON.parse(Buffer.from(JSON.parse(request.body).content, "base64").toString("utf8"));
}

test("resolves pending, file, and first version in order", () => {
  const { baseline } = setup({ pending: { F01: "third" } });
  baseline.applyFile(baselineFile({ F01: "second" }));
  assert.equal(baseline.resolve(scene), scene.versions[2]);
  assert.equal(baseline.versionIdForExport(scene), "third");

  const fallback = setup({ pending: { F01: "missing" } }).baseline;
  fallback.applyFile(baselineFile({ F01: "second" }));
  assert.equal(fallback.resolveId(scene), "second");
  fallback.applyFile(baselineFile({ F01: "missing" }));
  assert.equal(fallback.resolveId(scene), "first");
  fallback.applyFile(baselineFile({}));
  assert.equal(fallback.resolveId(scene), "first");
  assert.equal(fallback.resolve({ ...scene, versions: [] }), null);
  assert.equal(fallback.resolveId(null), null);
});

test("ignores the current and invalid versions and schedules only real changes", () => {
  const { baseline, stored, changes, timers } = setup();
  baseline.applyFile(baselineFile({ F01: "second" }));
  baseline.setBaseline(scene, "second");
  baseline.setBaseline(scene, "unknown");
  assert.equal(stored.get(pendingKey), "{}");
  assert.equal(timers.size, 0);
  baseline.setBaseline(scene, "third");
  const scheduled = [...timers.entries()];
  baseline.setBaseline(scene, "third");
  assert.deepEqual([...timers.entries()], scheduled);
  assert.equal(scheduled[0][1].delay, 1000);
  assert.deepEqual(changes, [{ sceneId: "F01", versionId: "third" }]);
  assert.equal(stored.get(pendingKey), '{"F01":"third"}');
});

test("file JSON includes only explicit selections and clearing preserves diverged choices", () => {
  const { baseline } = setup({ pending: { F01: "third", F02: "local" } });
  baseline.applyFile(baselineFile({ F01: "second", F03: "remote" }));
  assert.deepEqual(plain(baseline.toFileJSON().scenes), { F01: "third", F02: "local", F03: "remote" });
  assert.match(baseline.toFileJSON().updatedAt, /\+09:00$/);
  baseline.applyFile(baselineFile({ F01: "third", F02: "other" }));
  baseline.clearPendingIfMatchesFile();
  assert.deepEqual(plain(baseline.getPending()), { F02: "local" });
});

test("loads the starter path and handles missing or malformed responses", async () => {
  const calls = [];
  const responses = [
    { ok: true, json: async () => baselineFile({ F01: "second" }) },
    { ok: false, status: 404 },
    { ok: true, json: async () => { throw new SyntaxError(); } },
  ];
  const { baseline } = setup({ fetch: async (path) => {
    calls.push(path);
    return responses.shift();
  } });
  await baseline.loadFrom();
  assert.equal(baseline.resolveId(scene), "second");
  await baseline.loadFrom();
  assert.equal(baseline.resolveId(scene), "first");
  baseline.applyFile(baselineFile({ F01: "second" }));
  await baseline.loadFrom();
  assert.equal(baseline.resolveId(scene), "first");
  assert.deepEqual(calls, Array(3).fill("data/baseline.json"));
});

test("saves merged UTF-8 JSON to main with the current SHA", async () => {
  const calls = [];
  const { baseline, saver, stored, statuses } = setup({ pending: { F01: "third" },
    fetch: async (...args) => {
      calls.push(args);
      return args[1].method === "PUT" ? { ok: true } : remote({ F01: "second", F02: "한글" });
    },
  });
  saver.setToken("test-token");
  assert.equal(saver.getToken(), "test-token");
  assert.equal(stored.get(tokenKey), "test-token");
  assert.equal(await saver.save(), "ok");
  assert.deepEqual(calls.map(([path, options]) => [path, options.method || "GET"]),
    [[url + "?ref=main", "GET"], [url, "PUT"]]);
  for (const [, options] of calls) {
    assert.equal(options.headers.Authorization, "Bearer test-token");
    assert.equal(options.headers.Accept, "application/vnd.github+json");
    assert.equal(options.headers["X-GitHub-Api-Version"], "2022-11-28");
  }
  const request = calls[1][1];
  const body = JSON.parse(request.body);
  assert.equal(body.branch, "main");
  assert.equal(body.sha, "initial-sha");
  assert.equal(body.message, "기준 영상 선택 저장");
  assert.ok(!request.body.includes("test-token"));
  const json = contentOf(request);
  assert.equal(json.schemaVersion, 1);
  assert.match(json.updatedAt, /\+09:00$/);
  assert.ok(!JSON.stringify(json).includes("test-token"));
  assert.deepEqual(json.scenes, { F01: "third", F02: "한글" });
  assert.deepEqual(plain(baseline.getPending()), {});
  assert.equal(baseline.resolveId(scene), "third");
  assert.deepEqual(statuses, ["saving", "ok"]);
  saver.clearToken();
  assert.equal(saver.getToken(), "");
});

for (const conflictStatus of [409, 422]) {
  test("refetches and merges after a " + conflictStatus + " conflict", async () => {
    const calls = [];
    const responses = [remote({}), { ok: false, status: conflictStatus },
      remote({ F02: "other" }, "new-sha"), { ok: true }];
    const { saver } = setup({ pending: { F01: "third" }, fetch: async (_path, options) => {
      calls.push(options);
      return responses.shift();
    } });
    saver.setToken("test-token");
    assert.equal(await saver.save(), "ok");
    assert.deepEqual(calls.map((request) => request.method || "GET"), ["GET", "PUT", "GET", "PUT"]);
    assert.equal(JSON.parse(calls[3].body).sha, "new-sha");
    assert.deepEqual(contentOf(calls[3]).scenes, { F01: "third", F02: "other" });
  });
}

test("keeps pending on network failure and retries when online", async () => {
  let offline = true;
  const { baseline, saver, events, timers } = setup({ pending: { F01: "third" },
    fetch: async (_path, options) => {
      if (offline) throw new Error("offline");
      if (options.method === "PUT") {
        assert.ok(!Object.hasOwn(JSON.parse(options.body), "sha"));
        return { ok: true };
      }
      return { ok: false, status: 404 };
    },
  });
  saver.setToken("test-token");
  assert.equal(await saver.save(), "fail");
  assert.equal(saver.getStatus(), "fail");
  assert.deepEqual(plain(baseline.getPending()), { F01: "third" });
  offline = false;
  events.dispatchEvent(new Event("online"));
  assert.equal(timers.size, 1);
  assert.equal(await [...timers.values()][0].fn(), "ok");
  assert.deepEqual(plain(baseline.getPending()), {});
});

test("without a token keeps pending and makes no requests", async () => {
  let requests = 0;
  const { baseline, saver } = setup({ pending: { F01: "third" }, fetch: async () => { requests++; } });
  assert.equal(await saver.save(), "fail");
  assert.equal(requests, 0);
  assert.deepEqual(plain(baseline.getPending()), { F01: "third" });
});

test("keeps a newer selection made during an in-flight PUT and saves it next", async () => {
  const writes = [];
  const { baseline, saver, timers } = setup({ pending: { F01: "second" },
    fetch: async (_path, options) => {
      if (options.method !== "PUT") return remote({});
      writes.push(contentOf(options).scenes);
      if (writes.length === 1) {
        baseline.setBaseline(scene, "third");
        void [...timers.values()][0].fn();
      }
      return { ok: true };
    },
  });
  saver.setToken("test-token");
  assert.equal(await saver.save(), "ok");
  assert.deepEqual(plain(baseline.getPending()), { F01: "third" });
  assert.equal(await [...timers.values()][0].fn(), "ok");
  assert.deepEqual(writes, [{ F01: "second" }, { F01: "third" }]);
  assert.deepEqual(plain(baseline.getPending()), {});
});

test("JSON exports the resolved baseline without changing the live plan or ASS/SRT", () => {
  const { baseline, exporter } = setup({ pending: { F01: "third", F02: "invalid" } });
  const plan = JSON.parse(readFileSync(new URL("../data/subtitle-plan.seed.json", import.meta.url), "utf8"));
  const original = plain(plan);
  const manifestScenes = new Map([
    ["F01", scene],
    ["F02", { ...scene, id: "F02" }],
    ["F03", { ...scene, id: "F03" }],
  ]);
  baseline.applyFile(baselineFile({ F01: "second", F02: "second", F03: "invalid" }));

  const exported = exporter.parseJSON(exporter.toJSON(plan,
    (id) => baseline.versionIdForExport(manifestScenes.get(id))));
  assert.deepEqual(plain(exported.scenes.slice(0, 3).map((item) => item.versionId)),
    ["third", "second", "first"]);
  assert.equal(exported.scenes[3].versionId, original.scenes[3].versionId);
  assert.deepEqual(plan, original);
  assert.equal(exporter.planToASS(exported), exporter.planToASS(original));
  assert.equal(exporter.planToSRT(exported), exporter.planToSRT(original));
  assert.equal(exporter.sceneToASS(exported, "F01"), exporter.sceneToASS(original, "F01"));
  assert.equal(exporter.sceneToSRT(exported, "F01"), exporter.sceneToSRT(original, "F01"));
});
