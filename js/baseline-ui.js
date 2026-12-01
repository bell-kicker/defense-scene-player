(function (root) {
  "use strict";

  const box = document.getElementById("bl-tools");
  const input = document.getElementById("bl-token");
  const clear = document.getElementById("bl-token-clear");
  const status = document.getElementById("bl-status");
  const Save = root.DefenseBaselineSave;
  if (!box || !input || !clear || !status || !Save) return;

  function hasToken() {
    try { return !!Save.getToken(); } catch (err) { return false; }
  }

  function syncToken() {
    box.classList.toggle("has-token", hasToken());
    input.placeholder = hasToken() ? "••••••••" : "";
  }

  function syncStatus(value) {
    status.dataset.state = value || "idle";
  }

  function commit() {
    const value = input.value.trim();
    if (!value) return;
    Save.setToken(value);
    input.value = "";
    syncToken();
    Save.save();
  }

  input.addEventListener("change", commit);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); commit(); }
  });
  clear.addEventListener("click", () => {
    Save.clearToken();
    input.value = "";
    syncToken();
    syncStatus(Save.getStatus());
  });
  root.addEventListener("defense-baseline-save-status", (event) => {
    syncStatus(event.detail && event.detail.status);
  });

  syncToken();
  syncStatus(Save.getStatus());
})(globalThis);
