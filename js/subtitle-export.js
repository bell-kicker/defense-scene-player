(function (root) {
  "use strict";

  const vertical = ["bottom", "middle", "top"];
  const horizontal = ["left", "center", "right"];
  const round = (value, places = 3) => Number(value.toFixed(places));
  const toMs = seconds => Math.round(seconds * 1000);

  function toJSON(plan, versionIdForScene = () => null) {
    const copy = root.SubtitlePlan.clone(root.SubtitlePlan.assertValid(plan));
    for (const scene of copy.scenes) {
      scene.versionId = versionIdForScene(scene.sceneId) ?? scene.versionId;
      scene.durationSec = round(scene.durationSec);
      scene.fileDurationSec = round(scene.fileDurationSec);
      if (scene.trim) {
        scene.trim.inSec = round(scene.trim.inSec);
        if (scene.trim.outSec != null) scene.trim.outSec = round(scene.trim.outSec);
      }
      for (const cue of scene.cues) {
        for (const field of ["startSec", "endSec", "inFadeSec", "outFadeSec"]) {
          cue[field] = round(cue[field]);
        }
      }
    }
    return JSON.stringify(root.SubtitlePlan.assertValid(copy), null, 2) + "\n";
  }

  function parseJSON(text) {
    return root.SubtitlePlan.assertValid(JSON.parse(text.replace(/^\uFEFF/, "")));
  }

  function events(plan, sceneId) {
    root.SubtitlePlan.assertValid(plan);
    const scene = root.SubtitlePlan.getScene(plan, sceneId);
    if (sceneId !== undefined && !scene) throw new RangeError("Unknown scene: " + sceneId);
    const output = [];
    let offset = 0;
    for (const item of scene ? [scene] : plan.scenes) {
      const start = scene ? 0 : toMs(item.trim?.inSec ?? 0);
      const end = toMs((scene ? undefined : item.trim?.outSec) ?? item.fileDurationSec);
      for (const cue of item.cues) {
        const from = Math.max(start, toMs(cue.startSec));
        const to = Math.min(end, toMs(cue.endSec));
        if (from < to) output.push({ cue, start: offset + from - start, end: offset + to - start });
      }
      offset += end - start;
    }
    return output.sort((first, second) => first.start - second.start);
  }

  function timestamp(units, ass) {
    const scale = ass ? 100 : 1000;
    const pad = (value, width = 2) => String(value).padStart(width, "0");
    const seconds = Math.floor(units / scale);
    return pad(Math.floor(seconds / 3600), ass ? 1 : 2) + ":" +
      pad(Math.floor(seconds / 60) % 60) + ":" + pad(seconds % 60) +
      (ass ? "." : ",") + pad(units % scale, ass ? 2 : 3);
  }

  function srt(plan, sceneId) {
    return events(plan, sceneId).map(({ cue, start, end }, index) =>
      [index + 1, timestamp(start, false) + " --> " + timestamp(end, false),
        cue.text.replace(/\r\n?/g, "\n"), ""].join("\n")).join("\n");
  }

  const hex = value => value.toString(16).padStart(2, "0").toUpperCase();
  const bgr = rgb => rgb.slice(1).match(/../g).reverse().join("").toUpperCase();
  const rgb = value => "#" + value.match(/../g).reverse().join("").toUpperCase();

  function assStyles(plan) {
    return Object.entries(plan.fontPresets).flatMap(([id, preset]) =>
      [false, true].map(box => "Style: " + [
        id + (box ? "Box" : ""), preset.assFontName, round(44 * preset.assSizeScale),
        "&H00FFFFFF", "&H00FFFFFF", "&H00000000", "&H80000000", preset.assBold,
        0, 0, 0, 100, 100, 0, 0, box ? 3 : 1, 2, box ? 0 : 2, 2, 0, 0, 54, 1,
      ].join(",")));
  }

  function escapeText(text) {
    return text.replace(/\\/g, "\\\u200B").replace(/[{}]/g, "\\$&").replace(/\r\n?|\n/g, "\\N");
  }

  function ass(plan, sceneId) {
    const timeline = events(plan, sceneId);
    const rows = [];
    for (const { cue, start, end } of timeline) {
      const preset = plan.fontPresets[cue.fontPreset];
      const alignment = vertical.indexOf(cue.anchorV) * 3 + horizontal.indexOf(cue.align) + 1;
      const x = Math.round(cue.xPercent * 19.2);
      const y = Math.round(cue.yPercent * 10.8);
      const placement = "\\an" + alignment + "\\pos(" + x + "," + y + ")" +
        "\\fs" + round(cue.fontSizePx1080 * preset.assSizeScale);
      const appearance = "\\1c&H" + bgr(cue.color) + "&\\3c&H" + bgr(cue.outlineColor) +
        "&\\bord" + cue.outlinePx + "\\shad" + cue.shadowPx + "\\4c&H000000&\\4a&H80&";
      const box = "\\1a&HFF&\\bord" + cue.box.padPx + "\\shad0\\3c&H" + bgr(cue.box.color) +
        "&\\3a&H" + hex(Math.round(255 * (1 - cue.box.opacity))) + "&";
      const fade = cue.inFadeSec || cue.outFadeSec
        ? "\\fad(" + toMs(cue.inFadeSec) + "," + toMs(cue.outFadeSec) + ")" : "";
      const from = Math.round(start / 10);
      const to = Math.max(from + 1, Math.round(end / 10));
      const text = escapeText(cue.text);
      for (const layer of cue.box.enabled ? [0, 1] : [1]) {
        const style = cue.fontPreset + (layer === 0 ? "Box" : "");
        const tags = placement + (layer === 0 ? box : appearance) + fade;
        const line = [layer, timestamp(from, true), timestamp(to, true), style,
          cue.id, 0, 0, 0, "", "{" + tags + "}" + text].join(",");
        rows.push({ from, layer, line: "Dialogue: " + line });
      }
    }
    rows.sort((first, second) => first.from - second.from || first.layer - second.layer);
    return [
      "[Script Info]", "ScriptType: v4.00+", "PlayResX: 1920", "PlayResY: 1080",
      "WrapStyle: 2", "ScaledBorderAndShadow: yes", "", "[V4+ Styles]",
      "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
      ...assStyles(plan), "", "[Events]",
      "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
      ...rows.map(row => row.line), "",
    ].join("\n");
  }

  function readTime(value, assTime) {
    const match = value.match(assTime
      ? /^(\d+):([0-5]\d):([0-5]\d)\.(\d{2})$/
      : /^(\d{2,}):([0-5]\d):([0-5]\d),(\d{3})$/);
    if (!match) throw new Error("Invalid subtitle timestamp: " + value);
    const [, hours, minutes, seconds, fraction] = match;
    return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds) +
      Number(fraction) / (assTime ? 100 : 1000);
  }

  function parseSRT(text) {
    const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
    if (!normalized) return [];
    return normalized.split(/\n[ \t]*\n/).map(block => {
      const [index, timing, ...lines] = block.split("\n");
      const match = timing?.match(/^(\S+)\s+-->\s+(\S+)(?:\s+.*)?$/);
      if (!/^\d+$/.test(index) || !match) throw new Error("Invalid SRT cue: " + index);
      const startSec = round(readTime(match[1], false));
      const endSec = round(readTime(match[2], false));
      if (startSec >= endSec) throw new Error("Invalid SRT cue range: " + index);
      return { startSec, endSec, text: lines.join("\n") };
    });
  }

  // Reads this exporter's event layout and supported overrides into cue patches.
  function parseASS(text, plan) {
    const patches = [];
    const boxes = new Map();
    const key = (id, start, end) => JSON.stringify([id, start, end]);
    for (const line of text.split(/\r\n?|\n/)) {
      if (!line.startsWith("Dialogue:")) continue;
      const fields = line.slice(9).trimStart().match(/^((?:[^,]*,){9})(.*)$/);
      if (!fields) throw new Error("Invalid ASS dialogue");
      const [layer, start, end, style, name] = fields[1].split(",");
      const fontPreset = layer === "0" && style.endsWith("Box") ? style.slice(0, -3) : style;
      const { assSizeScale = 1 } = plan?.fontPresets?.[fontPreset] ?? {};
      const [, tags = "", body = fields[2]] = fields[2].match(/^\{([^}]*)\}(.*)$/) ?? [];
      const tag = pattern => tags.match(pattern)?.slice(1) ?? [];
      const [alignment] = tag(/\\an([1-9])/);
      const [x, y] = tag(/\\pos\(([\d.]+),([\d.]+)\)/);
      const [size] = tag(/\\fs([\d.]+)/);
      const [primary] = tag(/\\1c&H([a-f\d]{6})&/i);
      const [outline] = tag(/\\3c&H([a-f\d]{6})&/i);
      const [border] = tag(/\\bord([\d.]+)/);
      const [shadow] = tag(/\\shad([\d.]+)/);
      const [alpha] = tag(/\\3a&H([a-f\d]{2})&/i);
      const [fadeIn, fadeOut] = tag(/\\fad\((\d+),(\d+)\)/);
      if (layer === "0" && style.endsWith("Box") && outline && alpha && border !== undefined) {
        boxes.set(key(name, start, end), {
          enabled: true, color: rgb(outline), opacity: round(1 - parseInt(alpha, 16) / 255),
          padPx: Number(border),
        });
        continue;
      }

      const cue = {
        ...(name ? { id: name } : {}),
        startSec: round(readTime(start, true)), endSec: round(readTime(end, true)),
        text: body.replace(/\\(N|{|}|\u200B)/g, (_, value) =>
          value === "N" ? "\n" : value === "\u200B" ? "\\" : value),
        fontPreset,
      };
      if (cue.startSec >= cue.endSec) throw new Error("Invalid ASS cue range");
      if (alignment) {
        cue.align = horizontal[(alignment - 1) % 3];
        cue.anchorV = vertical[Math.floor((alignment - 1) / 3)];
      }
      if (x !== undefined) Object.assign(cue, {
        positionPreset: "custom", xPercent: round(x / 19.2, 1), yPercent: round(y / 10.8, 1),
      });
      if (size !== undefined) cue.fontSizePx1080 = round(size / assSizeScale);
      if (primary) cue.color = rgb(primary);
      if (outline) cue.outlineColor = rgb(outline);
      if (border !== undefined) cue.outlinePx = Number(border);
      if (shadow !== undefined) cue.shadowPx = Number(shadow);
      cue.inFadeSec = Number(fadeIn ?? 0) / 1000;
      cue.outFadeSec = Number(fadeOut ?? 0) / 1000;
      patches.push({ cue, boxKey: key(name, start, end) });
    }
    return patches.map(({ cue, boxKey }) =>
      boxes.has(boxKey) ? { ...cue, box: boxes.get(boxKey) } : cue);
  }

  root.SubtitleExport = {
    toJSON, parseJSON,
    sceneToASS: (plan, sceneId) => ass(plan, sceneId),
    planToASS: plan => ass(plan),
    sceneToSRT: (plan, sceneId) => srt(plan, sceneId),
    planToSRT: plan => srt(plan),
    parseSRT, parseASS,
  };
})(globalThis);
