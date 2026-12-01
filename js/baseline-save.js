(function (root) {
  "use strict";

  const TOKEN_KEY = "defensePromo.baseline.githubToken.v1";
  const FILE_URL = "https://api.github.com/repos/bell-kicker/defense-scene-player/contents/data/baseline.json";
  const BRANCH = "main";
  const MAX_RETRIES = 2;
  let timer;
  let inFlight;
  let saveRequested = false;
  let status = "idle";

  function getToken() {
    try {
      return root.localStorage.getItem(TOKEN_KEY) || "";
    } catch {
      return "";
    }
  }

  function clearToken() {
    try {
      root.localStorage.removeItem(TOKEN_KEY);
    } catch {
      // Storage may be unavailable.
    }
  }

  function setToken(value) {
    const token = typeof value === "string" ? value.trim() : "";
    if (!token) return clearToken();
    try {
      root.localStorage.setItem(TOKEN_KEY, token);
    } catch {
      // The save flow reports a failure if no token can be read.
    }
  }

  function setStatus(next) {
    status = next;
    root.dispatchEvent(new root.CustomEvent("defense-baseline-save-status", { detail: { status } }));
    return status;
  }

  function encode(json) {
    const bytes = new root.TextEncoder().encode(JSON.stringify(json, null, 2) + "\n");
    return root.btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
  }

  function decode(content) {
    const bytes = Uint8Array.from(root.atob(content), (character) => character.charCodeAt(0));
    return JSON.parse(new root.TextDecoder("utf-8", { fatal: true }).decode(bytes));
  }

  async function isConflict(response) {
    if (response.status === 409 || response.status === 422) return true;
    if (response.status !== 400) return false;
    const error = await response.json().catch(() => null);
    return typeof error?.message === "string" && /\bsha\b/i.test(error.message);
  }

  async function writePending(baseline, token) {
    const headers = {
      Authorization: "Bearer " + token,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
      const current = await root.fetch(FILE_URL + "?ref=" + BRANCH, { headers, cache: "no-store" });
      let sha;
      let remote = { schemaVersion: 1, scenes: {} };
      if (current.ok) {
        const entry = await current.json();
        if (!entry.sha || entry.encoding !== "base64" || typeof entry.content !== "string") return "fail";
        sha = entry.sha;
        remote = decode(entry.content);
        if (remote?.schemaVersion !== 1 || !remote.scenes || typeof remote.scenes !== "object"
            || Array.isArray(remote.scenes)) return "fail";
      } else if (current.status !== 404) {
        return "fail";
      }

      const json = baseline.toFileJSON(remote);
      const body = { message: "기준 영상 선택 저장", content: encode(json), branch: BRANCH };
      if (sha) body.sha = sha;
      const result = await root.fetch(FILE_URL, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (result.ok) {
        baseline.applyFile(json);
        baseline.clearPendingIfMatchesFile();
        return "ok";
      }
      if (attempt === MAX_RETRIES || !(await isConflict(result))) return "fail";
    }
  }

  async function runSave() {
    const baseline = root.DefenseBaseline;
    if (!baseline || !Object.keys(baseline.getPending()).length) return status;
    const token = getToken();
    if (!token) return setStatus("fail");
    setStatus("saving");
    try {
      return setStatus(await writePending(baseline, token));
    } catch {
      return setStatus("fail");
    }
  }

  function save() {
    root.clearTimeout(timer);
    if (inFlight) {
      saveRequested = true;
      return inFlight;
    }
    inFlight = Promise.resolve().then(runSave).finally(() => {
      inFlight = undefined;
      if (saveRequested) {
        saveRequested = false;
        schedule();
      }
    });
    return inFlight;
  }

  function schedule() {
    root.clearTimeout(timer);
    timer = root.setTimeout(save, 1000);
  }

  root.addEventListener("online", () => {
    if (Object.keys(root.DefenseBaseline?.getPending() || {}).length) schedule();
  });
  root.DefenseBaselineSave = { getToken, setToken, clearToken, schedule, save, getStatus: () => status };
})(globalThis);
