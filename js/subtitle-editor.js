(function () {
  "use strict";

  const Plan = globalThis.SubtitlePlan;
  const Exp = globalThis.SubtitleExport;
  const Sync = globalThis.SubtitleSync;
  const $ = (id) => document.getElementById(id);

  /* ---------- tabs ---------- */
  const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
  const panels = { player: $("panel-player"), editor: $("panel-editor") };
  let current = "player";

  function showTab(name, focus) {
    if (name === current) {
      if (focus) $("tab-" + name).focus();
      return;
    }
    const from = current;
    current = name;
    tabs.forEach((tab) => {
      const on = tab.id === "tab-" + name;
      tab.setAttribute("aria-selected", on ? "true" : "false");
      tab.tabIndex = on ? 0 : -1;
    });
    panels.player.hidden = name !== "player";
    panels.editor.hidden = name !== "editor";
    if (focus) $("tab-" + name).focus();
    document.dispatchEvent(new CustomEvent("tabchange", { detail: { from, to: name } }));
    window.dispatchEvent(new Event("resize"));
  }

  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => showTab(tab.id.replace("tab-", "")));
    tab.addEventListener("keydown", (event) => {
      let next = -1;
      if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
      else if (event.key === "ArrowLeft") next = (index + tabs.length - 1) % tabs.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = tabs.length - 1;
      if (next < 0) return;
      event.preventDefault();
      showTab(tabs[next].id.replace("tab-", ""), true);
    });
  });
  $("play-all").addEventListener("click", () => showTab("player"), true);
  document.querySelector(".skip").addEventListener("click", () => showTab("player"));

  if (!Plan || !Exp) return;

  /* ---------- constants ---------- */
  const PRESET_POS = {
    topLeft: [6, 10, "left", "top"], top: [50, 10, "center", "top"], topRight: [94, 10, "right", "top"],
    left: [6, 50, "left", "middle"], center: [50, 50, "center", "middle"], right: [94, 50, "right", "middle"],
    bottomLeft: [6, 88, "left", "bottom"], bottom: [50, 88, "center", "bottom"], bottomRight: [94, 88, "right", "bottom"],
  };
  const PRESET_LABEL = {
    topLeft: "좌상", top: "상", topRight: "우상", left: "좌", center: "중앙", right: "우",
    bottomLeft: "좌하", bottom: "하", bottomRight: "우하",
  };
  const FONT_LABEL = { gothic: "고딕", gothicBold: "고딕 굵게", serif: "명조", batang: "바탕" };
  const ROLE_LABEL = { main: "본문", sub: "보조", titleCard: "타이틀" };
  const SAVE_DELAY = 350;

  /* ---------- state ---------- */
  const video = $("ed-video");
  const frame = $("ed-frame");
  const overlay = $("ed-overlay");
  const seek = $("ed-seek");
  const timeOut = $("ed-time");
  const playBtn = $("ed-play");
  const strip = $("ed-strip");
  const verSel = $("ed-version");
  const side = $("ed-side");
  const tools = $("ed-tools");

  let plan = null;
  let sceneId = null;
  let cueId = null;
  let activated = false;
  let raf = 0;
  let saveTimer = 0;
  let pendingSeek = null;
  let savedLabel = null;
  const els = {};
  const inputs = [];
  const cueNodes = new Map();

  const round = (v, p = 2) => Number(Number(v).toFixed(p));
  const manifest = () => (globalThis.DefensePlayer && globalThis.DefensePlayer.manifest()) || null;
  const mScene = (id) => ((manifest() && manifest().scenes) || []).find((s) => s.id === id) || null;
  const pScene = () => Plan.getScene(plan, sceneId);
  const pCue = () => (pScene() ? pScene().cues.find((c) => c.id === cueId) || null : null);
  const fileDur = () => (pScene() ? pScene().fileDurationSec : 0);
  const dur = () => (Number.isFinite(video.duration) && video.duration > 0 ? video.duration : fileDur());

  function fmt(sec) {
    const s = Math.max(0, sec || 0);
    return Math.floor(s / 60) + ":" + (s % 60).toFixed(1).padStart(4, "0");
  }

  /* ---------- saving ---------- */
  function setSaved(text) {
    if (els.saved) els.saved.textContent = text;
  }
  function scheduleSave() {
    setSaved("저장 중");
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(flushSave, SAVE_DELAY);
  }
  function flushSave(opts) {
    window.clearTimeout(saveTimer);
    saveTimer = 0;
    try {
      const res = Plan.save(plan, opts);
      setSaved((res.persisted ? "저장됨 " : "임시 저장 ") + res.updatedAt.slice(11, 16));
      if (Sync) Sync.changed(plan);
    } catch (err) {
      setSaved("저장 실패");
    }
  }
  const SYNC_LABEL = {
    saving: "GitHub 저장 중",
    ok: "GitHub 저장됨 ",
    remote: "GitHub 저장본 ",
    local: "이 기기에만 저장됨 · 토큰 입력 필요 ",
    fail: "GitHub 저장 실패 · 이 기기에 보관 ",
  };
  window.addEventListener("subtitle-sync-status", (event) => {
    const d = event.detail || {};
    if (!SYNC_LABEL[d.state]) return;
    const at = d.state === "saving" ? "" : (d.at || "").slice(11, 16);
    setSaved(SYNC_LABEL[d.state] + at);
    if (els.saved) els.saved.dataset.sync = d.state;
  });
  window.addEventListener("pagehide", () => { if (saveTimer) flushSave(); });

  /* ---------- video / overlay ---------- */
  function contentBox() {
    const W = frame.clientWidth;
    const H = frame.clientHeight;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh || !W || !H) return { x: 0, y: 0, w: W, h: H };
    const a = vw / vh;
    let w = W;
    let h = W / a;
    if (h > H) { h = H; w = H * a; }
    return { x: (W - w) / 2, y: (H - h) / 2, w, h };
  }

  function layoutOverlay() {
    const b = contentBox();
    overlay.style.left = b.x + "px";
    overlay.style.top = b.y + "px";
    overlay.style.width = b.w + "px";
    overlay.style.height = b.h + "px";
    return b;
  }

  function cueStyle(el, cue, scale) {
    const p = plan.fontPresets[cue.fontPreset] || {};
    const fam = p.family ? '"' + p.family + '", ' : "";
    const s = el.style;
    s.fontFamily = fam + '"Pretendard", "Noto Sans KR", sans-serif';
    s.fontWeight = String(p.weight || 500);
    s.fontSize = cue.fontSizePx1080 * scale + "px";
    s.color = cue.color;
    s.textAlign = cue.align;
    s.left = cue.xPercent + "%";
    s.top = cue.yPercent + "%";
    const tx = { left: "0", center: "-50%", right: "-100%" }[cue.align];
    const ty = { top: "0", middle: "-50%", bottom: "-100%" }[cue.anchorV];
    s.transform = "translate(" + tx + "," + ty + ")";
    s.webkitTextStroke = cue.outlinePx > 0 ? cue.outlinePx * 2 * scale + "px " + cue.outlineColor : "0";
    s.textShadow = cue.shadowPx > 0
      ? cue.shadowPx * scale + "px " + cue.shadowPx * scale + "px 0 rgba(0,0,0,0.5)" : "none";
    if (cue.box.enabled) {
      const hex = cue.box.color.slice(1);
      const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(",");
      s.background = "rgba(" + rgb + "," + cue.box.opacity + ")";
      s.padding = cue.box.padPx * scale + "px";
    } else {
      s.background = "none";
      s.padding = "0";
    }
  }

  function renderOverlay(force) {
    if (!plan || !pScene()) return;
    const b = layoutOverlay();
    const scale = b.h / 1080;
    const t = video.currentTime || 0;
    const playing = !video.paused && !video.ended;
    const active = pScene().cues.filter((c) => c.startSec <= t && t < c.endSec);
    const keep = new Set(active.map((c) => c.id));
    cueNodes.forEach((node, id) => {
      if (!keep.has(id)) { node.remove(); cueNodes.delete(id); }
    });
    active.forEach((cue) => {
      let node = cueNodes.get(cue.id);
      if (!node) {
        node = document.createElement("div");
        node.className = "ed-cue";
        node.tabIndex = 0;
        node.dataset.cue = cue.id;
        overlay.append(node);
        cueNodes.set(cue.id, node);
      }
      const sig = JSON.stringify(cue) + "|" + scale.toFixed(4);
      if (force || node._sig !== sig) {
        node._sig = sig;
        node.textContent = cue.text;
        cueStyle(node, cue, scale);
        node.setAttribute("aria-label", ROLE_LABEL[cue.role] + " " + cue.text);
      }
      let alpha = 1;
      if (playing) {
        if (cue.inFadeSec > 0) alpha = Math.min(alpha, (t - cue.startSec) / cue.inFadeSec);
        if (cue.outFadeSec > 0) alpha = Math.min(alpha, (cue.endSec - t) / cue.outFadeSec);
      }
      node.style.opacity = String(Math.max(0, Math.min(1, alpha)));
      node.classList.toggle("is-sel", cue.id === cueId);
      node.classList.toggle("is-still", !playing);
    });
  }

  function syncTransport() {
    const d = dur();
    seek.max = String(d || 1);
    if (document.activeElement !== seek) seek.value = String(video.currentTime || 0);
    timeOut.textContent = fmt(video.currentTime) + " / " + fmt(d);
  }

  function tick() {
    renderOverlay(false);
    syncTransport();
    raf = video.paused ? 0 : window.requestAnimationFrame(tick);
  }
  function refreshStill() {
    if (!raf) { renderOverlay(false); syncTransport(); }
  }

  video.addEventListener("play", () => {
    playBtn.textContent = "일시정지";
    if (globalThis.DefensePlayer) globalThis.DefensePlayer.stop(video, true);
    if (!raf) raf = window.requestAnimationFrame(tick);
  });
  video.addEventListener("pause", () => {
    playBtn.textContent = "재생";
    window.cancelAnimationFrame(raf);
    raf = 0;
    renderOverlay(false);
    syncTransport();
  });
  video.addEventListener("ended", () => { playBtn.textContent = "재생"; });
  ["seeked", "timeupdate", "durationchange"].forEach((n) => video.addEventListener(n, refreshStill));
  video.addEventListener("loadedmetadata", () => {
    if (pendingSeek !== null) {
      try { video.currentTime = Math.min(pendingSeek, Math.max(0, dur() - 0.05)); } catch (e) { /* ignore */ }
      pendingSeek = null;
    }
    renderStrip();
    renderOverlay(true);
    syncTransport();
  });
  video.addEventListener("error", () => { renderOverlay(true); });
  if (window.ResizeObserver) new ResizeObserver(() => renderOverlay(true)).observe(frame);
  else window.addEventListener("resize", () => renderOverlay(true));

  playBtn.addEventListener("click", () => {
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  });
  seek.addEventListener("input", () => {
    video.currentTime = parseFloat(seek.value) || 0;
    refreshStill();
  });
  frame.addEventListener("click", (event) => {
    if (event.target === frame || event.target === video) playBtn.click();
  });

  function seekTo(sec) {
    const t = Math.max(0, Math.min(sec, Math.max(0, dur() - 0.02)));
    if (video.readyState >= 1) {
      video.currentTime = t;
      pendingSeek = null;
    } else {
      pendingSeek = t;
    }
  }

  function loadVideo(scene, versionId) {
    const versions = scene && scene.status === "ok" ? scene.versions : [];
    const preferred = versions.length ? globalThis.DefenseBaseline?.resolve(scene) : null;
    const pick = versions.find((v) => v.id === versionId) || preferred || versions[0] || null;
    globalThis.DefenseVersionStrip.fill(verSel, scene, pick && pick.id);
    applyVersion(pick);
  }
  function applyVersion(version) {
    if (!version) {
      video.pause();
      video.removeAttribute("src");
      video.removeAttribute("data-src");
      video.poster = "";
      video.load();
      return;
    }
    if (video.getAttribute("data-src") === version.src) return;
    const wasPlaying = !video.paused;
    const t = video.currentTime;
    video.pause();
    video.poster = version.poster || "";
    video.setAttribute("data-src", version.src);
    video.src = version.src;
    video.load();
    if (pendingSeek === null && t > 0) pendingSeek = t;
    if (wasPlaying) video.addEventListener("loadedmetadata", () => video.play().catch(() => {}), { once: true });
  }
  verSel.addEventListener("change", () => {
    const scene = mScene(sceneId);
    const v = scene && scene.versions.find((x) => x.id === verSel.value);
    if (v) applyVersion(v);
  });

  /* ---------- drag on the video ---------- */
  let drag = null;
  overlay.addEventListener("pointerdown", (event) => {
    const node = event.target.closest(".ed-cue");
    if (!node) return;
    selectCue(node.dataset.cue, { seek: false });
    const cue = pCue();
    if (!cue) return;
    const b = contentBox();
    drag = { id: cue.id, px: event.clientX, py: event.clientY, x: cue.xPercent, y: cue.yPercent, w: b.w, h: b.h };
    node.setPointerCapture(event.pointerId);
    node.focus({ preventScroll: true });
    event.preventDefault();
  });
  overlay.addEventListener("pointermove", (event) => {
    if (!drag || !drag.w || !drag.h) return;
    let x = drag.x + ((event.clientX - drag.px) / drag.w) * 100;
    let y = drag.y + ((event.clientY - drag.py) / drag.h) * 100;
    x = Math.max(0, Math.min(100, round(x, 1)));
    y = Math.max(0, Math.min(100, round(y, 1)));
    if (Math.abs(x - 50) < 1) x = 50;
    commit({ xPercent: x, yPercent: y, positionPreset: "custom" });
  });
  const endDrag = () => { drag = null; };
  overlay.addEventListener("pointerup", endDrag);
  overlay.addEventListener("pointercancel", endDrag);
  overlay.addEventListener("keydown", (event) => {
    const node = event.target.closest(".ed-cue");
    const step = event.shiftKey ? 5 : 0.5;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
    if (!node || !d) return;
    event.preventDefault();
    selectCue(node.dataset.cue, { seek: false });
    const cue = pCue();
    commit({
      xPercent: Math.max(0, Math.min(100, round(cue.xPercent + d[0], 1))),
      yPercent: Math.max(0, Math.min(100, round(cue.yPercent + d[1], 1))),
      positionPreset: "custom",
    });
  });

  /* ---------- editing ---------- */
  function commit(patch) {
    const scene = pScene();
    const index = scene ? scene.cues.findIndex((c) => c.id === cueId) : -1;
    if (index < 0) return false;
    const prev = Plan.clone(scene.cues[index]);
    Plan.updateCue(plan, sceneId, cueId, patch);
    if (!Plan.validate(plan).ok) {
      scene.cues[index] = prev;
      return false;
    }
    scheduleSave();
    renderOverlay(true);
    renderList();
    renderStrip();
    refreshForm();
    return true;
  }

  function getPath(obj, path) {
    return path.split(".").reduce((o, k) => (o == null ? o : o[k]), obj);
  }
  function patchFor(path, value) {
    const keys = path.split(".");
    return keys.reduceRight((acc, k) => ({ [k]: acc }), value);
  }

  function refreshForm() {
    const cue = pCue();
    els.fields.disabled = !cue;
    const d = fileDur();
    inputs.forEach((el) => {
      if (el.dataset.max === "dur") el.max = String(d);
      if (!cue || el === document.activeElement) return;
      const v = getPath(cue, el.dataset.path);
      if (el.type === "checkbox") el.checked = !!v;
      else el.value = el.dataset.round ? String(round(v, Number(el.dataset.round))) : String(v);
      el.removeAttribute("aria-invalid");
    });
    els.presets.forEach((b) => b.setAttribute("aria-pressed", cue && cue.positionPreset === b.dataset.preset ? "true" : "false"));
    els.dup.disabled = els.del.disabled = !cue;
  }

  function onField(el) {
    const cue = pCue();
    if (!cue) return;
    const path = el.dataset.path;
    let value;
    if (el.type === "checkbox") value = el.checked;
    else if (el.type === "number" || el.type === "range") {
      value = parseFloat(el.value);
      if (!Number.isFinite(value)) { el.setAttribute("aria-invalid", "true"); return; }
    } else value = el.value;
    let patch = patchFor(path, value);
    if (path === "xPercent" || path === "yPercent") patch.positionPreset = "custom";
    if (path === "startSec" && value >= cue.endSec) patch.endSec = round(Math.min(fileDur(), value + 0.8), 2);
    const ok = commit(patch);
    if (ok) {
      el.removeAttribute("aria-invalid");
      inputs.forEach((o) => { if (o !== el && o.dataset.path === path && o !== document.activeElement) o.value = el.value; });
    } else el.setAttribute("aria-invalid", "true");
  }

  function applyPreset(key) {
    const p = PRESET_POS[key];
    commit({ positionPreset: key, xPercent: p[0], yPercent: p[1], align: p[2], anchorV: p[3] });
  }

  /* ---------- form construction ---------- */
  function el(tag, attrs, ...kids) {
    const node = document.createElement(tag);
    Object.entries(attrs || {}).forEach(([k, v]) => {
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else node.setAttribute(k, v);
    });
    kids.forEach((k) => node.append(k));
    return node;
  }

  let uid = 0;
  function reg(input, path, extra) {
    input.dataset.path = path;
    Object.assign(input.dataset, extra || {});
    input.id = input.id || "f" + ++uid;
    input.addEventListener(input.type === "checkbox" || input.tagName === "SELECT" ? "change" : "input", () => onField(input));
    inputs.push(input);
    return input;
  }
  function num(path, min, max, step, rnd) {
    const i = el("input", { type: "number", min, max, step });
    return reg(i, path, { round: rnd === undefined ? 2 : rnd });
  }
  function rng(path, min, max, step, label, maxDur) {
    const i = el("input", { type: "range", min, max, step, "aria-label": label });
    return reg(i, path, Object.assign({ round: 2 }, maxDur ? { max: "dur" } : {}));
  }
  function field(label, input, cls) {
    const wrap = el("label", { class: "f" + (cls ? " " + cls : "") }, el("span", { text: label }), input);
    return wrap;
  }
  function pair(label, path, min, max, step, rnd, maxDur, nowBtn) {
    const n = num(path, min, max, step, rnd);
    if (maxDur) n.dataset.max = "dur";
    const r = rng(path, min, max, step, label + " 슬라이더", maxDur);
    const lab = el("label", { class: "f", for: n.id }, el("span", { text: label }));
    const box = el("div", { class: "f wide" });
    const top = el("div", { class: "pair" }, lab, n);
    box.append(top);
    box.append(r);
    if (nowBtn) {
      const b = el("button", { class: "btn", type: "button", text: "현재" });
      b.addEventListener("click", () => {
        n.value = String(round(video.currentTime, 2));
        onField(n);
      });
      top.style.gridTemplateColumns = "84px minmax(0, 1fr) auto";
      top.append(b);
    }
    return box;
  }
  function select(path, options, label) {
    const s = el("select", { "aria-label": label });
    options.forEach(([v, t]) => s.append(el("option", { value: v, text: t })));
    return reg(s, path);
  }
  function fontOptions() {
    return Object.keys(plan.fontPresets).map((id) => [id, FONT_LABEL[id] || plan.fontPresets[id].family]);
  }

  function buildSide() {
    side.replaceChildren();
    inputs.length = 0;

    // scene row
    els.scene = el("select", { id: "ed-scene", "aria-label": "씬" });
    els.prev = el("button", { class: "btn", type: "button", text: "이전" });
    els.next = el("button", { class: "btn", type: "button", text: "다음" });
    els.prev.addEventListener("click", () => stepScene(-1));
    els.next.addEventListener("click", () => stepScene(1));
    els.scene.addEventListener("change", () => selectScene(els.scene.value));
    side.append(el("label", { class: "f", for: "ed-scene" }, el("span", { text: "씬" })),
      el("div", { class: "ed-row" }, els.prev, els.scene, els.next));

    // cue list
    els.list = el("ul", { class: "ed-list", "aria-label": "큐" });
    els.role = el("select", { "aria-label": "새 큐 구분" });
    Object.entries(ROLE_LABEL).forEach(([v, t]) => els.role.append(el("option", { value: v, text: t })));
    els.add = el("button", { class: "btn btn-primary", type: "button", text: "큐 추가" });
    els.dup = el("button", { class: "btn", type: "button", text: "복제" });
    els.del = el("button", { class: "btn", type: "button", text: "삭제" });
    els.add.addEventListener("click", addCue);
    els.dup.addEventListener("click", dupCue);
    els.del.addEventListener("click", delCue);
    side.append(el("div", { class: "f", style: "margin-top:16px" }, el("span", { text: "큐" })),
      els.list, el("div", { class: "ed-cuebar" }, els.role, els.add, els.dup, els.del));

    // fields
    els.fields = el("fieldset", { style: "display:contents;border:0;padding:0;margin:0" });

    const text = el("textarea", { rows: "2", "aria-label": "문구" });
    reg(text, "text");
    const roleSel = select("role", Object.entries(ROLE_LABEL), "구분");
    const g1 = el("fieldset", {}, el("legend", { text: "문구" }),
      el("div", { class: "ed-grid" }, field("문구", text, "wide"), field("구분", roleSel)));

    const g2 = el("fieldset", {}, el("legend", { text: "시간" }),
      el("div", { class: "ed-grid" },
        pair("시작", "startSec", 0, 1, 0.05, 2, true, true),
        pair("종료", "endSec", 0, 1, 0.05, 2, true, true)));

    els.font = select("fontPreset", fontOptions(), "글꼴");
    const align = select("align", [["left", "왼쪽"], ["center", "가운데"], ["right", "오른쪽"]], "정렬");
    const g3 = el("fieldset", {}, el("legend", { text: "글자" }),
      el("div", { class: "ed-grid" },
        field("글꼴", els.font), field("정렬", align),
        pair("크기", "fontSizePx1080", 20, 140, 1, 0),
        field("색", reg(el("input", { type: "color" }), "color")),
        field("윤곽 색", reg(el("input", { type: "color" }), "outlineColor")),
        field("윤곽", num("outlinePx", 0, 8, 0.5, 1)),
        field("그림자", num("shadowPx", 0, 8, 0.5, 1))));

    els.presets = [];
    const presetGrid = el("div", { class: "ed-presets", role: "group", "aria-label": "위치" });
    Object.keys(PRESET_POS).forEach((key) => {
      const b = el("button", { type: "button", "aria-label": PRESET_LABEL[key], title: PRESET_LABEL[key], "aria-pressed": "false", text: "●" });
      b.dataset.preset = key;
      b.addEventListener("click", () => applyPreset(key));
      els.presets.push(b);
      presetGrid.append(b);
    });
    const anchorV = select("anchorV", [["top", "위"], ["middle", "가운데"], ["bottom", "아래"]], "세로 기준");
    const g4 = el("fieldset", {}, el("legend", { text: "위치" }),
      el("div", { class: "ed-grid" },
        el("div", { class: "f" }, el("span", { text: "위치" }), presetGrid),
        field("세로 기준", anchorV),
        pair("X %", "xPercent", 0, 100, 0.1, 1),
        pair("Y %", "yPercent", 0, 100, 0.1, 1)));

    const boxOn = reg(el("input", { type: "checkbox" }), "box.enabled");
    const g5 = el("fieldset", {}, el("legend", { text: "배경" }),
      el("div", { class: "ed-grid" },
        el("label", { class: "f chk" }, boxOn, el("span", { text: "배경" })),
        field("배경 색", reg(el("input", { type: "color" }), "box.color")),
        pair("불투명도", "box.opacity", 0, 1, 0.05, 2),
        field("여백", num("box.padPx", 0, 80, 1, 0))));

    const g6 = el("fieldset", {}, el("legend", { text: "페이드" }),
      el("div", { class: "ed-grid" },
        field("등장", num("inFadeSec", 0, 1, 0.05, 2)),
        field("퇴장", num("outFadeSec", 0, 1, 0.05, 2))));

    els.fields.append(g1, g2, g3, g4, g5, g6);
    side.append(els.fields);
  }

  function buildTools() {
    tools.replaceChildren();
    const mk = (text, fn) => {
      const b = el("button", { class: "btn", type: "button", text });
      b.addEventListener("click", fn);
      tools.append(b);
      return b;
    };
    mk("JSON 보내기", () => {
      const json = Exp.toJSON(plan, (id) => globalThis.DefenseBaseline?.versionIdForExport(mScene(id)));
      download("subtitle-plan.json", json, "application/json");
    });
    mk("씬 ASS", () => download(sceneId + ".ass", Exp.sceneToASS(plan, sceneId), "text/plain"));
    mk("씬 SRT", () => download(sceneId + ".srt", Exp.sceneToSRT(plan, sceneId), "text/plain"));
    mk("전체 ASS", () => download("defense-promo.ass", Exp.planToASS(plan), "text/plain"));
    mk("전체 SRT", () => download("defense-promo.srt", Exp.planToSRT(plan), "text/plain"));
    const file = el("input", { type: "file", accept: ".json,.ass,.srt,application/json,text/plain", hidden: "", "aria-label": "가져오기" });
    file.addEventListener("change", async () => {
      const f = file.files && file.files[0];
      file.value = "";
      if (f) await importFile(f);
    });
    mk("가져오기", () => file.click());
    if (Sync) {
      mk("GitHub 저장", () => {
        if (saveTimer) flushSave();
        else Sync.changed(plan);
        Sync.save();
      });
    }
    mk("씬 초기화", resetScene);
    mk("전체 초기화", resetAll);
    els.saved = el("span", { class: "ed-saved", role: "status", "aria-live": "polite" });
    tools.append(file, els.saved);
  }

  /* ---------- lists ---------- */
  function renderList() {
    const scene = pScene();
    els.list.replaceChildren();
    if (!scene) return;
    scene.cues.forEach((cue, i) => {
      const b = el("button", { class: "ed-item", type: "button" },
        el("span", { class: "n", text: String(i + 1) }),
        el("span", { class: "t", text: fmt(cue.startSec) + "–" + fmt(cue.endSec) }),
        el("span", { class: "x", text: cue.text.replace(/\s*\n\s*/g, " ") || ROLE_LABEL[cue.role] }));
      if (cue.id === cueId) b.setAttribute("aria-current", "true");
      b.addEventListener("click", () => selectCue(cue.id, { seek: true }));
      els.list.append(el("li", {}, b));
    });
  }

  function renderStrip() {
    strip.replaceChildren();
    const scene = pScene();
    const d = dur();
    if (!scene || !d) return;
    scene.cues.forEach((cue, i) => {
      const b = el("button", { type: "button", "aria-label": "큐 " + (i + 1), title: String(i + 1) });
      b.style.left = (cue.startSec / d) * 100 + "%";
      b.style.width = Math.max(0.5, ((cue.endSec - cue.startSec) / d) * 100) + "%";
      if (cue.id === cueId) b.className = "is-sel";
      b.addEventListener("click", () => selectCue(cue.id, { seek: true }));
      strip.append(b);
    });
  }

  function selectCue(id, opts) {
    cueId = id;
    const cue = pCue();
    renderList();
    renderStrip();
    refreshForm();
    if (cue && opts && opts.seek) {
      video.pause();
      seekTo(cue.startSec);
    }
    renderOverlay(true);
    syncTransport();
  }

  function fillScenePicker() {
    els.scene.replaceChildren();
    plan.scenes.forEach((s) => els.scene.append(el("option", { value: s.sceneId, text: s.sceneId + " · " + s.label })));
    els.scene.value = sceneId;
  }

  function selectScene(id, versionId) {
    if (!Plan.getScene(plan, id)) return;
    sceneId = id;
    els.scene.value = id;
    const scene = pScene();
    cueId = scene.cues.length ? scene.cues[0].id : null;
    cueNodes.forEach((n) => n.remove());
    cueNodes.clear();
    video.pause();
    pendingSeek = scene.cues.length ? scene.cues[0].startSec : 0;
    loadVideo(mScene(id), versionId);
    renderList();
    renderStrip();
    refreshForm();
    renderOverlay(true);
    syncTransport();
  }
  function stepScene(delta) {
    const i = plan.scenes.findIndex((s) => s.sceneId === sceneId);
    const next = plan.scenes[i + delta];
    if (next) selectScene(next.sceneId);
  }

  /* ---------- cue actions ---------- */
  function addCue() {
    const cue = Plan.addCue(plan, sceneId, els.role.value);
    const d = fileDur();
    const start = Math.max(0, Math.min(round(video.currentTime || 0, 1), d - 0.8));
    Plan.updateCue(plan, sceneId, cue.id, { startSec: start, endSec: round(Math.min(d, start + 3), 2) });
    if (!Plan.validate(plan).ok) Plan.deleteCue(plan, sceneId, cue.id);
    else {
      cueId = cue.id;
      scheduleSave();
    }
    renderList();
    renderStrip();
    refreshForm();
    renderOverlay(true);
    if (cueId === cue.id && inputs[0]) inputs[0].focus();
  }
  function dupCue() {
    if (!cueId) return;
    const copy = Plan.duplicateCue(plan, sceneId, cueId);
    cueId = copy.id;
    scheduleSave();
    selectCue(copy.id, { seek: false });
  }
  function delCue() {
    const scene = pScene();
    if (!cueId || !scene) return;
    const i = scene.cues.findIndex((c) => c.id === cueId);
    Plan.deleteCue(plan, sceneId, cueId);
    const next = scene.cues[Math.min(i, scene.cues.length - 1)];
    cueId = next ? next.id : null;
    scheduleSave();
    selectCue(cueId, { seek: false });
  }

  /* ---------- export / import ---------- */
  function download(name, content, type) {
    const blob = new Blob([content], { type: type + ";charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = el("a", { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  function adopt(next, keepScene) {
    plan = next;
    buildSide();
    fillScenePicker();
    const id = keepScene && Plan.getScene(plan, sceneId) ? sceneId : plan.scenes[0].sceneId;
    const vid = verSel.value;
    selectScene(id, keepScene ? vid : undefined);
  }

  async function importFile(file) {
    try {
      const text = await file.text();
      const ext = (file.name.split(".").pop() || "").toLowerCase();
      if (ext === "json") {
        const next = Exp.parseJSON(text);
        flushSaveOf(next);
        adopt(next, true);
      } else if (ext === "ass" || ext === "srt") {
        const next = Plan.clone(plan);
        const scene = Plan.getScene(next, sceneId);
        const patches = ext === "ass" ? Exp.parseASS(text, next) : Exp.parseSRT(text);
        const d = scene.fileDurationSec;
        patches.forEach((patch, index) => {
          const p = Object.assign({}, patch);
          p.startSec = Math.min(p.startSec, d);
          p.endSec = Math.min(p.endSec, d);
          let target = p.id && scene.cues.find((c) => c.id === p.id);
          if (!target && ext === "srt") target = scene.cues[index];
          delete p.id;
          if (!target) target = Plan.addCue(next, sceneId, "main");
          Plan.updateCue(next, sceneId, target.id, p);
        });
        Plan.assertValid(next);
        flushSaveOf(next);
        adopt(next, true);
      } else throw new Error("형식");
      setSaved("가져옴");
    } catch (err) {
      setSaved("가져오기 실패");
    }
  }
  function flushSaveOf(next) {
    const res = Plan.save(next, { backup: true });
    setSaved((res.persisted ? "저장됨 " : "임시 저장 ") + res.updatedAt.slice(11, 16));
    if (Sync) Sync.changed(next);
  }

  async function resetScene() {
    if (!window.confirm("이 씬을 초기화할까요?")) return;
    try {
      const seed = await Plan.loadSeed();
      pScene().cues = Plan.getScene(seed, sceneId).cues;
      flushSave({ backup: true });
      selectScene(sceneId, verSel.value);
    } catch (err) {
      setSaved("초기화 실패");
    }
  }
  async function resetAll() {
    if (!window.confirm("전체를 초기화할까요?")) return;
    try {
      const next = await Plan.resetToSeed();
      adopt(next, true);
      setSaved("저장됨 " + next.updatedAt.slice(11, 16));
      if (Sync) Sync.changed(next);
    } catch (err) {
      setSaved("초기화 실패");
    }
  }

  /* ---------- sync with player tab ---------- */
  document.addEventListener("tabchange", (event) => {
    const P = globalThis.DefensePlayer;
    if (event.detail.to === "editor") {
      if (P) P.stop(null, true);
      activate();
    } else {
      video.pause();
      if (P && plan && sceneId) P.select(sceneId, verSel.value);
    }
  });

  window.addEventListener("defense:manifest", () => {
    if (!plan || !activated) return;
    loadVideo(mScene(sceneId), verSel.value);
    renderOverlay(true);
  });

  function activate() {
    if (!plan) { activated = false; pendingActivate = true; return; }
    const P = globalThis.DefensePlayer;
    const id = (P && P.activeId()) || sceneId || plan.scenes[0].sceneId;
    const vid = P && P.activeId() === id ? P.activeVersionId() : undefined;
    if (!activated || id !== sceneId) selectScene(id, vid);
    else loadVideo(mScene(sceneId), vid || verSel.value);
    activated = true;
    renderOverlay(true);
    syncTransport();
  }
  let pendingActivate = false;

  /* ---------- init ---------- */
  buildTools();
  (async function init() {
    try {
      plan = Sync ? await Sync.loadInitial() : await Plan.load();
    } catch (err) {
      try { plan = await Plan.load(); } catch (e) { plan = await Plan.loadSeed(); }
    }
    sceneId = plan.scenes[0].sceneId;
    buildSide();
    fillScenePicker();
    const st = Sync && Sync.getStatus();
    if (st && SYNC_LABEL[st.state]) {
      setSaved(SYNC_LABEL[st.state] + (st.state === "saving" ? "" : (st.at || "").slice(11, 16)));
    } else {
      let stored = false;
      try { stored = globalThis.localStorage.getItem(Plan.STORAGE_KEY) !== null; } catch (e) { /* storage off */ }
      if (stored) setSaved("저장됨 " + plan.updatedAt.slice(11, 16));
    }
    if (current === "editor" || pendingActivate) activate();
  })();
})();
