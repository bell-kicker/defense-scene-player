(function (root) {
  "use strict";

  const SCHEMA_VERSION = "1.0";
  const STORAGE_KEY = "defensePromo.subtitlePlan.v1";
  const BACKUP_KEY = STORAGE_KEY + ".backup";
  const roles = ["main", "sub", "titleCard"];
  const positions = ["topLeft", "top", "topRight", "left", "center", "right",
    "bottomLeft", "bottom", "bottomRight", "custom"];
  const sceneIds = Array.from({ length: 25 }, (_, index) =>
    "F" + String(index + 1).padStart(2, "0"));
  sceneIds.splice(10, 1, ...Array.from({ length: 8 }, (_, index) => "F11A-" + (index + 1)), "F11C");
  // 따개비 B안 2컷은 F17과 F18 사이에 들어간다.
  sceneIds.splice(sceneIds.indexOf("F17") + 1, 0, "F17B-1", "F17B-2");

  const memory = new Map();
  const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const within = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
  const color = value => typeof value === "string" && /^#[a-f\d]{6}$/i.test(value);
  const assField = value => typeof value === "string" && /^[^,\r\n]+$/.test(value);
  const clone = plan => JSON.parse(JSON.stringify(plan));
  let seedPromise;

  function checkStyle(style, presets, path, errors) {
    if (!object(style)) {
      errors.push(path + " must be an object");
      return;
    }
    const checks = {
      fontPreset: typeof style.fontPreset === "string" && Object.hasOwn(presets, style.fontPreset),
      fontSizePx1080: within(style.fontSizePx1080, 20, 140),
      color: color(style.color),
      outlineColor: color(style.outlineColor),
      outlinePx: within(style.outlinePx, 0, 8),
      shadowPx: within(style.shadowPx, 0, 8),
      box: object(style.box) && typeof style.box.enabled === "boolean" &&
        color(style.box.color) && within(style.box.opacity, 0, 1) &&
        Number.isFinite(style.box.padPx) && style.box.padPx >= 0,
      positionPreset: positions.includes(style.positionPreset),
      xPercent: within(style.xPercent, 0, 100),
      yPercent: within(style.yPercent, 0, 100),
      align: ["left", "center", "right"].includes(style.align),
      anchorV: ["top", "middle", "bottom"].includes(style.anchorV),
      inFadeSec: within(style.inFadeSec, 0, 1),
      outFadeSec: within(style.outFadeSec, 0, 1),
    };
    for (const [field, valid] of Object.entries(checks)) {
      if (!valid) errors.push(path + "." + field + " is invalid");
    }
  }

  function validate(plan) {
    const errors = [];
    const warnings = [];
    const check = (condition, path) => {
      if (!condition) errors.push(path + " is invalid");
    };
    if (!object(plan)) return { ok: false, errors: ["Plan must be an object"], warnings };
    check(plan.schemaVersion === SCHEMA_VERSION, "schemaVersion");
    check(plan.project === "defense-promo-2026", "project");
    check(typeof plan.updatedAt === "string" && /T.*\+09:00$/.test(plan.updatedAt) &&
      Number.isFinite(Date.parse(plan.updatedAt)), "updatedAt");
    check(["documentary", "briefing"].includes(plan.tone), "tone");
    check(plan.canvas?.width === 1920 && plan.canvas?.height === 1080, "canvas");

    const presets = object(plan.fontPresets) ? plan.fontPresets : {};
    for (const id of ["gothic", "gothicBold", "serif", "batang"]) {
      check(Object.hasOwn(presets, id), "fontPresets." + id);
    }
    for (const [id, preset] of Object.entries(presets)) {
      check(assField(id) && !Object.hasOwn(presets, id + "Box") && object(preset) &&
        typeof preset.family === "string" && preset.family.length > 0 &&
        Number.isInteger(preset.weight) && within(preset.weight, 400, 900) &&
        assField(preset.assFontName) && [0, -1].includes(preset.assBold) &&
        Number.isFinite(preset.assSizeScale) && preset.assSizeScale > 0, "fontPresets." + id);
    }
    for (const role of roles) checkStyle(plan.defaults?.[role], presets, "defaults." + role, errors);

    const acts = Array.isArray(plan.acts) ? plan.acts : [];
    check(acts.length === 5, "acts");
    acts.forEach((act, index) => {
      check(act?.id === "act" + (index + 1) && typeof act.title === "string" &&
        Array.isArray(act.sceneIds) && act.sceneIds.every(id => sceneIds.includes(id)) &&
        Number.isFinite(act.targetSec) && act.targetSec > 0, "acts[" + index + "]");
    });

    const scenes = Array.isArray(plan.scenes) ? plan.scenes : [];
    check(scenes.length === sceneIds.length, "scenes");
    scenes.forEach((scene, index) => {
      const path = "scenes[" + index + "]";
      if (!object(scene)) {
        check(false, path);
        return;
      }
      check(scene.sceneId === sceneIds[index] && scene.order === index + 1, path + ".sceneId/order");
      check(typeof scene.label === "string", path + ".label");
      check(acts.some(act => object(act) && act.id === scene.actId && Array.isArray(act.sceneIds) &&
        act.sceneIds.includes(scene.sceneId)), path + ".actId");
      for (const field of ["durationSec", "fileDurationSec"]) {
        check(Number.isFinite(scene[field]) && scene[field] > 0, path + "." + field);
      }
      check(typeof scene.versionId === "string" && scene.versionId.length > 0, path + ".versionId");
      if (scene.trim !== undefined) {
        const out = scene.trim?.outSec ?? scene.fileDurationSec;
        check(object(scene.trim) && within(scene.trim.inSec, 0, out) &&
          out > scene.trim.inSec && within(out, 0, scene.fileDurationSec), path + ".trim");
      }
      check(Array.isArray(scene.cues), path + ".cues");
      if (!Array.isArray(scene.cues)) return;
      const ids = new Set();
      scene.cues.forEach((cue, cueIndex) => {
        const cuePath = path + ".cues[" + cueIndex + "]";
        checkStyle(cue, presets, cuePath, errors);
        if (!object(cue)) return;
        const prefix = scene.sceneId + "-c";
        check(typeof cue.id === "string" && cue.id.startsWith(prefix) &&
          /^[1-9]\d*$/.test(cue.id.slice(prefix.length)) && !ids.has(cue.id), cuePath + ".id");
        ids.add(cue.id);
        check(roles.includes(cue.role), cuePath + ".role");
        check(typeof cue.text === "string", cuePath + ".text");
        const validTime = within(cue.startSec, 0, scene.fileDurationSec) &&
          within(cue.endSec, 0, scene.fileDurationSec) && cue.endSec > cue.startSec;
        check(validTime, cuePath + ".timing");
        if (validTime && Math.round((cue.endSec - cue.startSec) * 1000) < 800) {
          warnings.push(cuePath + " is shorter than 0.8 seconds");
        }
        if (typeof cue.text === "string" && cue.text.split(/\r\n?|\n/).length > 2) {
          warnings.push(cuePath + " has more than two lines");
        }
      });
    });
    return { ok: errors.length === 0, errors, warnings };
  }

  function assertValid(plan) {
    const result = validate(plan);
    if (!result.ok) throw Object.assign(new Error(result.errors.join("\n")), result, { plan });
    return plan;
  }

  // Node tests can inject the parsed seed via await loadSeed(seedObject).
  async function loadSeed(seedObject) {
    if (seedObject !== undefined) seedPromise = Promise.resolve(clone(assertValid(seedObject)));
    if (!seedPromise) {
      seedPromise = root.fetch("data/subtitle-plan.seed.json").then(response => {
        if (!response.ok) throw new Error("Could not load subtitle seed: " + response.status);
        return response.json();
      }).then(assertValid).catch(error => {
        seedPromise = undefined;
        throw error;
      });
    }
    return clone(await seedPromise);
  }

  function read(key) {
    if (memory.has(key)) return memory.get(key);
    try {
      return root.localStorage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }

  function write(key, value) {
    try {
      if (root.localStorage) {
        root.localStorage.setItem(key, value);
        memory.delete(key);
        return true;
      }
    } catch {
      // Keep the current session usable if storage is disabled or full.
    }
    memory.set(key, value);
    return false;
  }

  // Fit an older plan (for example one saved before scenes were added) onto the
  // current scene list. Scenes keep their saved cues; missing scenes come from base.
  function migrate(saved, base) {
    if (validate(saved).ok) return saved;
    if (!object(saved) || !Array.isArray(saved.scenes) || !validate(base).ok) return null;
    const next = clone(base);
    for (const key of ["tone", "defaults", "fontPresets"]) {
      if (saved[key] === undefined) continue;
      const trial = { ...next, [key]: clone(saved[key]) };
      if (validate(trial).ok) next[key] = trial[key];
    }
    next.scenes = next.scenes.map((scene) => {
      const old = saved.scenes.find((item) => object(item) && item.sceneId === scene.sceneId);
      if (!old) return scene;
      const merged = { ...clone(old), sceneId: scene.sceneId, order: scene.order, actId: scene.actId };
      const trial = { ...next, scenes: next.scenes.map((item) => item.sceneId === scene.sceneId ? merged : item) };
      return validate(trial).ok ? merged : scene;
    });
    if (typeof saved.updatedAt === "string" && /T.*\+09:00$/.test(saved.updatedAt)) next.updatedAt = saved.updatedAt;
    return validate(next).ok ? next : null;
  }

  async function load() {
    const saved = read(STORAGE_KEY);
    if (saved === null) return loadSeed();
    const parsed = JSON.parse(saved);
    if (validate(parsed).ok) return parsed;
    const fitted = migrate(parsed, await loadSeed());
    if (!fitted) throw Object.assign(new Error("Saved plan does not fit the scene list"), validate(parsed));
    return fitted;
  }

  function save(plan, { backup = false } = {}) {
    assertValid(plan);
    const updatedAt = new Date(Date.now() + 9 * 3600000).toISOString().replace("Z", "+09:00");
    const snapshot = JSON.stringify({ ...plan, updatedAt });
    const current = read(STORAGE_KEY);
    if (backup && current !== null) write(BACKUP_KEY, current);
    const persisted = write(STORAGE_KEY, snapshot);
    plan.updatedAt = updatedAt;
    return { persisted, updatedAt };
  }

  async function resetToSeed() {
    const plan = await loadSeed();
    save(plan, { backup: true });
    return plan;
  }

  const getScene = (plan, sceneId) => plan.scenes.find(scene => scene.sceneId === sceneId);

  function requireScene(plan, sceneId) {
    const scene = getScene(plan, sceneId);
    if (!scene) throw new RangeError("Unknown scene: " + sceneId);
    return scene;
  }

  function defaultCue(scene, role = "main", defaults) {
    const style = defaults?.[role];
    if (!roles.includes(role)) throw new RangeError("Unknown subtitle role: " + role);
    let index = 1;
    const usedIds = new Set(scene.cues.map(cue => cue.id));
    while (usedIds.has(scene.sceneId + "-c" + index)) index++;
    return {
      id: scene.sceneId + "-c" + index,
      role,
      text: "",
      startSec: 0,
      endSec: Math.min(3, scene.fileDurationSec),
      fontPreset: role === "titleCard" ? "serif" : "gothic",
      fontSizePx1080: { main: 44, sub: 30, titleCard: 64 }[role],
      color: "#FFFFFF",
      outlineColor: "#000000",
      outlinePx: 2,
      shadowPx: 2,
      box: { enabled: false, color: "#000000", opacity: 0.55, padPx: 16 },
      positionPreset: role === "titleCard" ? "topLeft" : "bottom",
      xPercent: role === "titleCard" ? 6 : 50,
      yPercent: role === "titleCard" ? 10 : 88,
      align: role === "titleCard" ? "left" : "center",
      anchorV: role === "titleCard" ? "top" : "bottom",
      inFadeSec: role === "titleCard" ? 0.4 : 0.2,
      outFadeSec: role === "titleCard" ? 0.4 : 0.2,
      ...(style ? clone(style) : {}),
    };
  }

  function upsertCue(plan, sceneId, cue) {
    const scene = requireScene(plan, sceneId);
    const index = scene.cues.findIndex(item => item.id === cue.id);
    const previous = scene.cues[index];
    const next = { ...previous, ...clone(cue) };
    if (previous?.box && cue.box) next.box = { ...previous.box, ...next.box };
    if (index < 0) scene.cues.push(next);
    else scene.cues[index] = next;
    return next;
  }

  function addCue(plan, sceneId, role = "main") {
    const scene = requireScene(plan, sceneId);
    return upsertCue(plan, sceneId, defaultCue(scene, role, plan.defaults));
  }

  function deleteCue(plan, sceneId, cueId) {
    const scene = requireScene(plan, sceneId);
    const index = scene.cues.findIndex(cue => cue.id === cueId);
    if (index < 0) return false;
    scene.cues.splice(index, 1);
    return true;
  }

  function updateCue(plan, sceneId, cueId, patch) {
    if (!requireScene(plan, sceneId).cues.some(cue => cue.id === cueId)) {
      throw new RangeError("Unknown cue: " + cueId);
    }
    return upsertCue(plan, sceneId, { ...patch, id: cueId });
  }

  function duplicateCue(plan, sceneId, cueId) {
    const scene = requireScene(plan, sceneId);
    const cue = scene.cues.find(item => item.id === cueId);
    if (!cue) throw new RangeError("Unknown cue: " + cueId);
    return upsertCue(plan, sceneId, { ...cue, id: defaultCue(scene).id });
  }

  root.SubtitlePlan = {
    SCHEMA_VERSION, STORAGE_KEY, BACKUP_KEY, SCENE_IDS: sceneIds.slice(), loadSeed, load, save, resetToSeed,
    validate, assertValid, migrate, read, write, getScene, upsertCue, addCue, deleteCue, duplicateCue, updateCue,
    defaultCue, clone,
  };
})(globalThis);
