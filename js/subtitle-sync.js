(function (root) {
  "use strict";

  // 자막 계획을 GitHub의 data/subtitle-plan.json에 저장하고, 열 때 어느 기기에서든 불러온다.
  // 토큰은 기준 영상 저장과 같은 칸에 입력한 것을 쓴다(이 브라우저의 localStorage에만 있음).
  const Plan = root.SubtitlePlan;
  const API_URL = "https://api.github.com/repos/bell-kicker/defense-scene-player/contents/data/subtitle-plan.json";
  const SITE_PATH = "data/subtitle-plan.json";
  const LEGACY_PATH = "data/subtitle-plan.legacy-20261201.json";
  const BRANCH = "main";
  const META_KEY = "defensePromo.subtitlePlan.sync.v1";
  const DELAY = 1500;
  const MAX_RETRIES = 2;
  if (!Plan) return;

  let current = null;
  let timer;
  let inFlight;
  let again = false;
  let status = { state: "idle", at: "" };

  const nowKst = () => new Date(Date.now() + 9 * 3600000).toISOString().replace("Z", "+09:00");
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  function token() {
    try { return root.DefenseBaselineSave?.getToken() || ""; } catch { return ""; }
  }

  function readMeta() {
    try { return JSON.parse(Plan.read(META_KEY)) || null; } catch { return null; }
  }
  function writeMeta(meta) { Plan.write(META_KEY, JSON.stringify(meta)); }

  function setStatus(state, at) {
    status = { state, at: at || "" };
    root.dispatchEvent(new root.CustomEvent("subtitle-sync-status", { detail: { ...status } }));
    return state;
  }

  function headers(withToken) {
    const out = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
    const value = withToken ? token() : "";
    if (value) out.Authorization = "Bearer " + value;
    return out;
  }

  function encode(json) {
    const bytes = new root.TextEncoder().encode(JSON.stringify(json, null, 2) + "\n");
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return root.btoa(text);
  }

  function decode(content) {
    const bytes = Uint8Array.from(root.atob(content.replace(/\s/g, "")), (ch) => ch.charCodeAt(0));
    return JSON.parse(new root.TextDecoder("utf-8", { fatal: true }).decode(bytes));
  }

  // Returns { plan, sha } from GitHub, or null when the file cannot be read.
  async function fetchRemote() {
    try {
      const res = await root.fetch(API_URL + "?ref=" + BRANCH + "&ts=" + Date.now(), { headers: headers(true), cache: "no-store" });
      if (res.ok) {
        const entry = await res.json();
        if (entry.encoding === "base64" && typeof entry.content === "string") return { plan: decode(entry.content), sha: entry.sha };
      }
    } catch { /* fall back to the published copy */ }
    try {
      const res = await root.fetch(SITE_PATH + "?ts=" + Date.now(), { cache: "no-store" });
      if (res.ok) return { plan: await res.json(), sha: null };
    } catch { /* no shared file */ }
    return null;
  }

  // Apply the edits a pre-sync draft made against the old seed onto the shared plan.
  function mergeLegacy(base, draft, old) {
    let next = Plan.clone(base);
    let changed = 0;
    if (!draft || !Array.isArray(draft.scenes) || !old || !Array.isArray(old.scenes)) return { plan: next, changed };
    for (const ds of draft.scenes) {
      const os = old.scenes.find((s) => s.sceneId === ds?.sceneId);
      const target = next.scenes.find((s) => s.sceneId === ds?.sceneId);
      if (!os || !target || !Array.isArray(ds.cues) || same(ds.cues, os.cues)) continue;
      const trial = Plan.clone(next);
      const scene = trial.scenes.find((s) => s.sceneId === ds.sceneId);
      for (const cue of ds.cues) {
        const before = os.cues.find((c) => c.id === cue.id);
        if (before && same(before, cue)) continue;
        const at = scene.cues.findIndex((c) => c.id === cue.id);
        if (at < 0) scene.cues.push(Plan.clone(cue));
        else scene.cues[at] = Plan.clone(cue);
      }
      for (const before of os.cues) {
        if (!ds.cues.some((c) => c.id === before.id)) scene.cues = scene.cues.filter((c) => c.id !== before.id);
      }
      if (Plan.validate(trial).ok) { next = trial; changed += 1; }
    }
    return { plan: next, changed };
  }

  async function loadLegacySeed() {
    try {
      const res = await root.fetch(LEGACY_PATH, { cache: "no-store" });
      return res.ok ? await res.json() : null;
    } catch { return null; }
  }

  function keepLocal(plan, pending, remoteUpdatedAt) {
    Plan.write(Plan.STORAGE_KEY, JSON.stringify(plan));
    writeMeta({ pending, remoteUpdatedAt: remoteUpdatedAt || "" });
  }

  // Decide what the editor opens with: shared GitHub plan, or this device's unsaved draft.
  async function loadInitial() {
    const seed = await Plan.loadSeed();
    const remote = await fetchRemote();
    const shared = (remote && Plan.migrate(remote.plan, seed)) || seed;
    const sharedAt = remote ? shared.updatedAt : "";
    let raw = null;
    try { raw = JSON.parse(Plan.read(Plan.STORAGE_KEY)); } catch { raw = null; }
    const meta = readMeta();

    if (raw && meta && meta.pending) {
      const draft = Plan.migrate(raw, shared);
      if (draft && (!remote || !meta.remoteUpdatedAt || shared.updatedAt <= meta.remoteUpdatedAt)) {
        current = draft;
        keepLocal(draft, true, meta.remoteUpdatedAt || sharedAt);
        setStatus(token() ? "saving" : "local", draft.updatedAt);
        schedule(0);
        return draft;
      }
      // Another device saved after this draft was made: open the shared copy, keep the draft as backup.
      Plan.write(Plan.BACKUP_KEY, JSON.stringify(raw));
      current = shared;
      keepLocal(shared, false, sharedAt);
      setStatus("remote", shared.updatedAt);
      return shared;
    }

    if (raw && !meta) {
      // Draft from before GitHub saving existed: keep PD's edits on top of the shared plan.
      Plan.write(Plan.BACKUP_KEY, JSON.stringify(raw));
      const merged = mergeLegacy(shared, raw, await loadLegacySeed());
      current = merged.plan;
      if (merged.changed) {
        current.updatedAt = nowKst();
        keepLocal(current, true, sharedAt);
        setStatus(token() ? "saving" : "local", current.updatedAt);
        schedule(0);
      } else {
        keepLocal(current, false, sharedAt);
        setStatus(remote ? "remote" : "idle", current.updatedAt);
      }
      return current;
    }

    current = shared;
    keepLocal(shared, false, sharedAt);
    setStatus(remote ? "remote" : "idle", shared.updatedAt);
    return shared;
  }

  // Called by the editor after every local save.
  function changed(plan) {
    current = plan;
    const meta = readMeta() || {};
    writeMeta({ pending: true, remoteUpdatedAt: meta.remoteUpdatedAt || "" });
    if (!token()) { setStatus("local", plan.updatedAt); return; }
    setStatus("saving", plan.updatedAt);
    schedule();
  }

  async function isConflict(res) {
    if (res.status === 409 || res.status === 422) return true;
    if (res.status !== 400) return false;
    const error = await res.json().catch(() => null);
    return typeof error?.message === "string" && /\bsha\b/i.test(error.message);
  }

  async function push() {
    const meta = readMeta();
    if (!current || !meta || !meta.pending) return status.state;
    if (!token()) return setStatus("local", current.updatedAt);
    if (!Plan.validate(current).ok) return setStatus("fail", current.updatedAt);
    const snapshot = Plan.clone(current);
    setStatus("saving", snapshot.updatedAt);
    try {
      for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
        const head = await root.fetch(API_URL + "?ref=" + BRANCH + "&ts=" + Date.now(), { headers: headers(true), cache: "no-store" });
        let sha;
        if (head.ok) sha = (await head.json()).sha;
        else if (head.status !== 404) return setStatus("fail", snapshot.updatedAt);
        const body = { message: "자막 저장", content: encode(snapshot), branch: BRANCH };
        if (sha) body.sha = sha;
        const res = await root.fetch(API_URL, {
          method: "PUT",
          headers: { ...headers(true), "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (res.ok) {
          const still = current && current.updatedAt === snapshot.updatedAt && same(current, snapshot);
          writeMeta({ pending: !still, remoteUpdatedAt: snapshot.updatedAt });
          if (!still) again = true;
          return setStatus("ok", snapshot.updatedAt);
        }
        if (attempt === MAX_RETRIES || !(await isConflict(res))) return setStatus("fail", snapshot.updatedAt);
      }
    } catch {
      return setStatus("fail", snapshot.updatedAt);
    }
    return status.state;
  }

  function save() {
    root.clearTimeout(timer);
    if (inFlight) { again = true; return inFlight; }
    inFlight = Promise.resolve().then(push).finally(() => {
      inFlight = undefined;
      if (again) { again = false; schedule(); }
    });
    return inFlight;
  }

  function schedule(delay = DELAY) {
    root.clearTimeout(timer);
    timer = root.setTimeout(save, delay);
  }

  root.addEventListener("online", () => { if (readMeta()?.pending) schedule(); });
  // When PD enters the token, push anything waiting on this device.
  const input = root.document?.getElementById("bl-token");
  if (input) input.addEventListener("change", () => { if (readMeta()?.pending && token()) schedule(0); });

  root.SubtitleSync = {
    loadInitial, changed, save, schedule, mergeLegacy, fetchRemote,
    isPending: () => !!readMeta()?.pending, getStatus: () => ({ ...status }), META_KEY,
  };
})(globalThis);
