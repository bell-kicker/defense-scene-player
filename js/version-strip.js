(function (root) {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const CHECK_PATH = "M3.5 8.5l3 3 6-7";

  function checkIcon() {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("class", "vcard-check");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", CHECK_PATH);
    svg.append(path);
    return svg;
  }

  function mark(strip) {
    strip.querySelectorAll(".vcard").forEach((btn) => {
      const on = btn.dataset.version === strip._value;
      btn.classList.toggle("is-selected", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  // Make a container behave like a <select>: .value, .disabled, "change" event.
  function init(strip) {
    if (strip._vstrip) return strip;
    strip._vstrip = true;
    strip._value = "";
    strip._sceneId = "";
    strip.classList.add("vstrip");
    strip.setAttribute("role", "group");
    Object.defineProperty(strip, "value", {
      get() { return strip._value; },
      set(next) {
        strip._value = String(next || "");
        mark(strip);
        const sel = strip.querySelector(".vcard.is-selected");
        if (sel && strip.scrollWidth > strip.clientWidth) {
          const left = sel.offsetLeft - (strip.clientWidth - sel.offsetWidth) / 2;
          strip.scrollLeft = Math.max(0, left);
        }
      },
    });
    Object.defineProperty(strip, "disabled", {
      get() { return strip.hidden; },
      set(flag) { strip.hidden = !!flag; },
    });
    strip.addEventListener("click", (event) => {
      const btn = event.target.closest(".vcard");
      if (!btn || !strip.contains(btn)) return;
      const versionId = btn.dataset.version;
      if (strip._scene && root.DefenseBaseline) {
        root.DefenseBaseline.setBaseline(strip._scene, versionId);
      }
      // Re-tapping the selected card keeps it and still re-shows it.
      strip._value = versionId;
      mark(strip);
      strip.dispatchEvent(new Event("change"));
    });
    root.addEventListener("defense-baseline-change", (event) => {
      const d = event.detail || {};
      if (d.sceneId === strip._sceneId && d.versionId && strip._value !== d.versionId &&
          strip.querySelector('.vcard[data-version="' + CSS.escape(d.versionId) + '"]')) {
        strip.value = d.versionId;
      }
    });
    return strip;
  }

  function fill(strip, scene, selectedId) {
    init(strip);
    strip.replaceChildren();
    const versions = scene && scene.status === "ok" && scene.versions ? scene.versions : [];
    strip._scene = scene || null;
    strip._sceneId = scene ? scene.id : "";
    strip.setAttribute("aria-label", scene ? scene.id : "");
    strip.disabled = !versions.length;
    versions.forEach((version) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "vcard";
      btn.dataset.version = version.id;
      const thumb = document.createElement("span");
      thumb.className = "vcard-thumb";
      if (version.poster) {
        const img = document.createElement("img");
        img.alt = "";
        img.loading = "lazy";
        img.decoding = "async";
        img.draggable = false;
        img.src = version.poster;
        thumb.append(img);
      }
      thumb.append(checkIcon());
      const label = document.createElement("span");
      label.className = "vcard-label";
      label.textContent = version.label;
      btn.append(thumb, label);
      strip.append(btn);
    });
    const pick = versions.find((v) => v.id === selectedId) || versions[0];
    strip.value = pick ? pick.id : "";
    return strip;
  }

  root.DefenseVersionStrip = { init, fill };
})(globalThis);
