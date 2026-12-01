(function (root) {
  "use strict";

  const STORAGE_KEY = "defensePromo.baseline.pending.v1";
  const isMap = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  const selectionMap = (value) => Object.fromEntries(isMap(value)
    ? Object.entries(value).filter(([id, versionId]) => id && typeof versionId === "string" && versionId)
    : []);
  const fileScenes = (json) => selectionMap(json && json.schemaVersion === 1 ? json.scenes : null);
  const lookup = (map, key) => Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;

  let pending = {};
  let file = { schemaVersion: 1, scenes: {} };
  let fileRevision = 0;

  try {
    pending = selectionMap(JSON.parse(root.localStorage.getItem(STORAGE_KEY)));
  } catch {
    // Storage may be unavailable or contain invalid JSON.
  }

  function persistPending() {
    try {
      if (Object.keys(pending).length) root.localStorage.setItem(STORAGE_KEY, JSON.stringify(pending));
      else root.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Keep the selection in memory when storage is unavailable.
    }
  }

  function applyFile(json) {
    file = { schemaVersion: 1, scenes: fileScenes(json) };
    fileRevision += 1;
  }

  async function loadFrom(url = "data/baseline.json") {
    const revision = fileRevision;
    let json;
    try {
      const response = await root.fetch(url, { cache: "no-store" });
      if (response.ok) json = await response.json();
    } catch {
      // Use the first version as the default when the file cannot be read.
    }
    if (revision === fileRevision) applyFile(json);
  }

  function resolve(scene) {
    const versions = scene && scene.versions;
    if (!Array.isArray(versions) || !versions.length) return null;
    return versions.find((version) => version.id === lookup(pending, scene.id))
      || versions.find((version) => version.id === lookup(file.scenes, scene.id))
      || versions[0];
  }

  function resolveId(scene) {
    return resolve(scene)?.id ?? null;
  }

  function setBaseline(scene, versionId) {
    if (!scene?.id || !versionId || !scene.versions?.some((version) => version.id === versionId)
        || versionId === resolveId(scene)) return;
    pending = { ...pending, [scene.id]: versionId };
    persistPending();
    root.dispatchEvent(new root.CustomEvent("defense-baseline-change", {
      detail: { sceneId: scene.id, versionId },
    }));
    root.DefenseBaselineSave?.schedule();
  }

  function clearPendingIfMatchesFile() {
    for (const [sceneId, versionId] of Object.entries(pending)) {
      if (lookup(file.scenes, sceneId) === versionId) delete pending[sceneId];
    }
    persistPending();
  }

  function toFileJSON(base = file) {
    const updatedAt = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().replace("Z", "+09:00");
    return { schemaVersion: 1, updatedAt, scenes: { ...fileScenes(base), ...pending } };
  }

  root.DefenseBaseline = {
    loadFrom, resolve, resolveId, setBaseline, getPending: () => ({ ...pending }),
    clearPendingIfMatchesFile, toFileJSON, applyFile, versionIdForExport: resolveId,
  };
})(globalThis);
