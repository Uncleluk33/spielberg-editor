import { uploadVideoFile } from "./lib/blob-upload.js";
import { contentTypeForName, safeVideoFilename } from "./lib/paths.js";
import {
  COLOR_GRADE_LABELS,
  COLOR_GRADE_PRESETS,
  validateInstruction,
  validateThumbnail,
} from "./lib/validate.js";

const PASSCODE_KEY = "frame-review-editor-passcode";

const videoEl = document.getElementById("video");
const canvas = document.getElementById("overlay");
const ctx = canvas.getContext("2d");
const stageInner = document.getElementById("stage-inner");
const selectEl = document.getElementById("video-select");
const scrubber = document.getElementById("scrubber");
const timecodeEl = document.getElementById("timecode");
const metaEl = document.getElementById("meta");
const paramsEl = document.getElementById("params");
const actionEl = document.getElementById("action");
const notesEl = document.getElementById("notes");
const errorsEl = document.getElementById("errors");
const listEl = document.getElementById("instruction-list");
const regionStatus = document.getElementById("region-status");
const playBtn = document.getElementById("btn-play");
const uploadInput = document.getElementById("upload");
const uploadStatus = document.getElementById("upload-status");
const passcodeDialog = document.getElementById("passcode-dialog");
const passcodeForm = document.getElementById("passcode-form");
const passcodeInput = document.getElementById("passcode-input");
const passcodeError = document.getElementById("passcode-error");

const state = {
  videos: [],
  current: null,
  fps: 30,
  duration: 0,
  frames: 0,
  tool: "point",
  color: "#ff3b30",
  drawing: [],
  draft: null,
  region: null,
  instructions: [],
  seeking: false,
  draggingScrubber: false,
  saving: false,
  passcodeRequired: false,
  authorized: true,
};

function $(id) { return document.getElementById(id); }

function pad(n, w) {
  n = String(Math.floor(Math.abs(n)));
  return n.length >= w ? n : new Array(w - n.length + 1).join("0") + n;
}

function formatTime(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const ms = Math.round(sec * 1000);
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  return `${pad(h, 2)}:${pad(m % 60, 2)}:${pad(s % 60, 2)}.${pad(ms % 1000, 3)}`;
}

function formatBytes(n) {
  if (!Number.isFinite(n)) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function currentFrame() {
  return Math.max(0, Math.round(videoEl.currentTime * state.fps));
}

function updateTimecode() {
  let frame = currentFrame();
  if (state.frames) frame = Math.min(frame, state.frames - 1);
  timecodeEl.textContent = `${formatTime(videoEl.currentTime)} · frame ${frame}`;
  if (!state.draggingScrubber && !state.seeking) scrubber.value = String(videoEl.currentTime || 0);
}

function setMeta() {
  const video = state.current;
  if (!video) {
    metaEl.textContent = "—";
    return;
  }
  const bits = [];
  if (video.width && video.height) bits.push(`${video.width}×${video.height}`);
  bits.push(`${Math.round(state.fps * 1000) / 1000} fps`);
  if (state.frames) bits.push(`${state.frames} frames`);
  bits.push(formatTime(state.duration));
  metaEl.textContent = bits.join(" · ");
}

function resizeStage() {
  const vw = videoEl.videoWidth || 16;
  const vh = videoEl.videoHeight || 9;
  const narrow = window.matchMedia("(max-width: 800px)").matches;
  const stage = stageInner.parentElement.getBoundingClientRect();
  const maxW = Math.max(160, narrow ? stage.width : Math.max(0, stage.width - 16));
  const maxH = narrow
    ? Math.max(160, Math.round(window.innerHeight * 0.42))
    : Math.max(160, stage.height - 16);
  let scale = Math.min(maxW / vw, maxH / vh);
  if (!isFinite(scale) || scale <= 0) scale = 0.1;
  stageInner.style.width = `${Math.round(vw * scale)}px`;
  stageInner.style.height = `${Math.round(vh * scale)}px`;
  canvas.width = vw;
  canvas.height = vh;
  redraw();
}

function videoPointFromEvent(ev) {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height || !canvas.width) return null;
  const x = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
  const y = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
  return { x, y };
}

function drawShape(c, shape, w, h) {
  const color = shape.color || "#ff3b30";
  const sw = (shape.stroke_width || 0.006) * Math.min(w, h);
  c.save();
  c.strokeStyle = color;
  c.fillStyle = color;
  c.lineWidth = Math.max(1, sw);
  c.lineCap = "round";
  c.lineJoin = "round";
  if (shape.type === "point") {
    const px = shape.x * w;
    const py = shape.y * h;
    c.beginPath();
    c.arc(px, py, Math.max(3, sw * 1.4), 0, Math.PI * 2);
    c.fill();
    c.beginPath();
    c.moveTo(px - sw * 4, py);
    c.lineTo(px + sw * 4, py);
    c.moveTo(px, py - sw * 4);
    c.lineTo(px, py + sw * 4);
    c.stroke();
  } else if (shape.type === "box") {
    c.strokeRect(shape.x * w, shape.y * h, shape.w * w, shape.h * h);
  } else if (shape.type === "circle") {
    c.beginPath();
    c.ellipse(shape.cx * w, shape.cy * h, shape.rx * w, shape.ry * h, 0, 0, Math.PI * 2);
    c.stroke();
  } else if (shape.type === "arrow") {
    const x1 = shape.x1 * w;
    const y1 = shape.y1 * h;
    const x2 = shape.x2 * w;
    const y2 = shape.y2 * h;
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const head = Math.max(10, sw * 5);
    c.beginPath();
    c.moveTo(x1, y1);
    c.lineTo(x2, y2);
    c.stroke();
    c.beginPath();
    c.moveTo(x2, y2);
    c.lineTo(x2 - head * Math.cos(angle - 0.4), y2 - head * Math.sin(angle - 0.4));
    c.lineTo(x2 - head * Math.cos(angle + 0.4), y2 - head * Math.sin(angle + 0.4));
    c.closePath();
    c.fill();
  } else if (shape.type === "freehand" && shape.points && shape.points.length) {
    c.beginPath();
    c.moveTo(shape.points[0].x * w, shape.points[0].y * h);
    for (let i = 1; i < shape.points.length; i++) c.lineTo(shape.points[i].x * w, shape.points[i].y * h);
    c.stroke();
  }
  c.restore();
}

function redraw() {
  if (!canvas.width) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  state.drawing.forEach((shape) => drawShape(ctx, shape, canvas.width, canvas.height));
  if (state.draft) drawShape(ctx, state.draft, canvas.width, canvas.height);
}

function setRegionStatus() {
  if (state.region) {
    regionStatus.className = "";
    regionStatus.textContent = `Region: ${state.region.type} on frame ${currentFrame()}.`;
  } else {
    regionStatus.className = "missing";
    regionStatus.textContent = "No region yet — tap a point or draw a shape.";
  }
}

function commitShape(shape) {
  if (!shape) return;
  shape.color = state.color;
  shape.stroke_width = 0.006;
  state.drawing.push(shape);
  state.region = shape;
  state.draft = null;
  redraw();
  setRegionStatus();
}

function normalizeBox(x1, y1, x2, y2) {
  return { type: "box", x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
}

canvas.addEventListener("pointerdown", (ev) => {
  ev.preventDefault();
  if (videoEl.paused === false) videoEl.pause();
  const p = videoPointFromEvent(ev);
  if (!p) return;
  canvas.setPointerCapture(ev.pointerId);
  if (state.tool === "point") {
    commitShape({ type: "point", x: p.x, y: p.y });
    return;
  }
  if (state.tool === "freehand") {
    state.draft = { type: "freehand", points: [{ x: p.x, y: p.y }], color: state.color, stroke_width: 0.006 };
  } else if (state.tool === "arrow") {
    state.draft = { type: "arrow", x1: p.x, y1: p.y, x2: p.x, y2: p.y, color: state.color, stroke_width: 0.006 };
  } else if (state.tool === "box") {
    state.draft = { type: "box", x: p.x, y: p.y, w: 0, h: 0, _sx: p.x, _sy: p.y, color: state.color, stroke_width: 0.006 };
  } else if (state.tool === "circle") {
    state.draft = { type: "circle", cx: p.x, cy: p.y, rx: 0, ry: 0, color: state.color, stroke_width: 0.006 };
  }
  redraw();
}, { passive: false });

canvas.addEventListener("pointermove", (ev) => {
  if (!state.draft) return;
  ev.preventDefault();
  const p = videoPointFromEvent(ev);
  if (!p) return;
  const draft = state.draft;
  if (draft.type === "freehand") draft.points.push({ x: p.x, y: p.y });
  else if (draft.type === "arrow") {
    draft.x2 = p.x;
    draft.y2 = p.y;
  } else if (draft.type === "box") {
    const box = normalizeBox(draft._sx, draft._sy, p.x, p.y);
    draft.x = box.x;
    draft.y = box.y;
    draft.w = box.w;
    draft.h = box.h;
  } else if (draft.type === "circle") {
    draft.rx = Math.abs(p.x - draft.cx);
    draft.ry = Math.abs(p.y - draft.cy);
  }
  redraw();
}, { passive: false });

function finishDraft() {
  const draft = state.draft;
  if (!draft) return;
  if (draft.type === "box") {
    delete draft._sx;
    delete draft._sy;
    if (draft.w <= 0 || draft.h <= 0) {
      state.draft = null;
      redraw();
      return;
    }
  }
  if (draft.type === "circle" && (draft.rx <= 0 || draft.ry <= 0)) {
    state.draft = null;
    redraw();
    return;
  }
  if (draft.type === "arrow" && draft.x1 === draft.x2 && draft.y1 === draft.y2) {
    state.draft = null;
    redraw();
    return;
  }
  if (draft.type === "freehand" && (!draft.points || draft.points.length < 2)) {
    state.draft = null;
    redraw();
    return;
  }
  commitShape(draft);
}

canvas.addEventListener("pointerup", finishDraft);
canvas.addEventListener("pointercancel", () => {
  state.draft = null;
  redraw();
});
canvas.addEventListener("touchmove", (ev) => {
  ev.preventDefault();
}, { passive: false });

document.querySelectorAll("[data-tool]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.tool = btn.getAttribute("data-tool");
    document.querySelectorAll("[data-tool]").forEach((other) => {
      other.classList.toggle("active", other === btn);
    });
  });
});

$("stroke-color").addEventListener("input", (ev) => {
  state.color = ev.target.value;
});

$("btn-undo").addEventListener("click", () => {
  state.drawing.pop();
  state.region = state.drawing.length ? state.drawing[state.drawing.length - 1] : null;
  state.draft = null;
  redraw();
  setRegionStatus();
});

$("btn-clear").addEventListener("click", () => {
  state.drawing = [];
  state.region = null;
  state.draft = null;
  redraw();
  setRegionStatus();
});

function seekToFrame(frame) {
  if (!state.fps) return;
  if (frame < 0) frame = 0;
  if (state.frames) frame = Math.min(frame, state.frames - 1);
  state.seeking = true;
  videoEl.pause();
  videoEl.currentTime = frame / state.fps;
}

function step(delta) {
  seekToFrame(currentFrame() + delta);
}

$("btn-prev").addEventListener("click", () => step(-1));
$("btn-next").addEventListener("click", () => step(1));
playBtn.addEventListener("click", () => {
  if (videoEl.paused) videoEl.play();
  else videoEl.pause();
});

videoEl.addEventListener("play", () => { playBtn.textContent = "Pause"; });
videoEl.addEventListener("pause", () => { playBtn.textContent = "Play"; });
videoEl.addEventListener("timeupdate", updateTimecode);
videoEl.addEventListener("seeked", () => {
  state.seeking = false;
  updateTimecode();
  setRegionStatus();
});
videoEl.addEventListener("loadedmetadata", () => {
  if (videoEl.duration && isFinite(videoEl.duration)) {
    state.duration = videoEl.duration;
    if (!state.frames) state.frames = Math.max(1, Math.round(state.duration * state.fps));
  }
  if (state.current) {
    if (!state.current.width) state.current.width = videoEl.videoWidth;
    if (!state.current.height) state.current.height = videoEl.videoHeight;
  }
  scrubber.max = String(state.duration || videoEl.duration || 0);
  scrubber.step = String(1 / state.fps);
  resizeStage();
  setMeta();
  updateTimecode();
});
videoEl.addEventListener("error", () => {
  metaEl.textContent = "Could not load this video in the browser.";
});

scrubber.addEventListener("pointerdown", () => { state.draggingScrubber = true; });
scrubber.addEventListener("pointerup", () => { state.draggingScrubber = false; });
scrubber.addEventListener("input", () => {
  videoEl.pause();
  videoEl.currentTime = Number(scrubber.value);
  updateTimecode();
});

window.addEventListener("resize", resizeStage);
if (window.visualViewport) window.visualViewport.addEventListener("resize", resizeStage);

document.addEventListener("keydown", (ev) => {
  const tag = (ev.target && ev.target.tagName) || "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  if (ev.code === "Space") {
    ev.preventDefault();
    if (videoEl.paused) videoEl.play();
    else videoEl.pause();
  } else if (ev.key === "ArrowLeft" || ev.key === ",") {
    ev.preventDefault();
    step(-1);
  } else if (ev.key === "ArrowRight" || ev.key === ".") {
    ev.preventDefault();
    step(1);
  } else if (ev.key === "z" || ev.key === "Z") {
    ev.preventDefault();
    $("btn-undo").click();
  }
});

function paramFields(action) {
  paramsEl.innerHTML = "";
  if (!action) return;
  function field(html) {
    const wrap = document.createElement("div");
    wrap.innerHTML = html;
    paramsEl.appendChild(wrap.firstElementChild || wrap);
  }
  if (action === "cut" || action === "speed_change") {
    if (action === "speed_change") {
      field('<label class="field"><span>Speed factor (required)</span><input id="p-factor" type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="e.g. 0.5 or 2"></label>');
    }
    field('<div class="row"><label class="field"><span>End frame (required)</span><input id="p-end-frame" type="number" min="0" step="1" inputmode="numeric"></label><label class="field"><span>End time, seconds (required)</span><input id="p-end-time" type="number" min="0" step="0.001" inputmode="decimal"></label></div>');
    field('<button type="button" id="p-mark-end">Set end to current frame</button>');
    $("p-end-frame").addEventListener("input", () => {
      const f = Number($("p-end-frame").value);
      if (Number.isFinite(f) && $("p-end-frame").value !== "") {
        $("p-end-time").value = String(Math.round((f / state.fps) * 1000) / 1000);
      }
    });
    $("p-end-time").addEventListener("input", () => {
      const t = Number($("p-end-time").value);
      if (Number.isFinite(t) && $("p-end-time").value !== "") {
        $("p-end-frame").value = String(Math.round(t * state.fps));
      }
    });
    $("p-mark-end").addEventListener("click", () => {
      const f = currentFrame();
      $("p-end-frame").value = String(f);
      $("p-end-time").value = String(Math.round((f / state.fps) * 1000) / 1000);
    });
  } else if (action === "zoom") {
    field('<label class="field"><span>Zoom factor (required)</span><input id="p-factor" type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="e.g. 1.5"></label>');
    field('<label class="field"><span>Duration, seconds (required)</span><input id="p-duration" type="number" min="0.001" step="0.001" inputmode="decimal"></label>');
  } else if (action === "caption") {
    field('<label class="field"><span>Caption text (required; the only text field)</span><textarea id="p-text" placeholder="Caption on this frame"></textarea></label>');
    field('<label class="field"><span>Duration, seconds (required)</span><input id="p-duration" type="number" min="0.001" step="0.001" inputmode="decimal"></label>');
  } else if (action === "color_grade") {
    const opts = ['<option value="">Select a preset…</option>'].concat(
      COLOR_GRADE_PRESETS.map((preset) => `<option value="${preset}">${COLOR_GRADE_LABELS[preset]}</option>`),
    ).join("");
    field(`<label class="field"><span>Preset / adjustment (required)</span><select id="p-preset" class="field">${opts}</select></label>`);
  }
}

actionEl.addEventListener("change", () => {
  paramFields(actionEl.value);
  hideErrors();
});

function hideErrors() {
  errorsEl.classList.remove("show");
  errorsEl.innerHTML = "";
}

function describeMissing(key) {
  const labels = {
    action: "an action",
    region: "a target region (draw a shape or tap a point)",
    "region.type": "a valid region type",
    drawing: "a drawing list",
    thumbnail: "a frame thumbnail",
    video: "a video",
    frame: "a frame number",
    timestamp_sec: "a timestamp",
    "params.end_frame": "an end frame after the start frame",
    "params.end_timestamp_sec": "an end time after the start time",
    "params.factor": "a factor greater than 0",
    "params.duration_sec": "a duration in seconds greater than 0",
    "params.text": "caption text",
    "params.preset": "a color-grade preset from the list",
    body: "a JSON body",
    "network error": "a connection to the server",
  };
  return labels[key] || key.replace(/^params\./, "").replace(/_/g, " ");
}

function showErrors(missing) {
  const items = missing.map((key) => `<li><code>${escapeHtml(key)}</code> — ${escapeHtml(describeMissing(key))}</li>`);
  errorsEl.innerHTML = `<strong>Cannot save. Missing:</strong><ul>${items.join("")}</ul>`;
  errorsEl.classList.add("show");
}

function filledNumber(id) {
  const el = $(id);
  if (!el || el.value === "") return undefined;
  const n = Number(el.value);
  return Number.isFinite(n) ? n : undefined;
}

function regionPayload(shape) {
  if (!shape) return null;
  const out = { type: shape.type };
  if (shape.type === "point") {
    out.x = shape.x;
    out.y = shape.y;
  } else if (shape.type === "box") {
    out.x = shape.x;
    out.y = shape.y;
    out.w = shape.w;
    out.h = shape.h;
  } else if (shape.type === "circle") {
    out.cx = shape.cx;
    out.cy = shape.cy;
    out.rx = shape.rx;
    out.ry = shape.ry;
  } else if (shape.type === "arrow") {
    out.x1 = shape.x1;
    out.y1 = shape.y1;
    out.x2 = shape.x2;
    out.y2 = shape.y2;
  } else if (shape.type === "freehand") {
    out.points = (shape.points || []).map((p) => ({ x: p.x, y: p.y }));
  } else return null;
  if (shape.color) out.color = shape.color;
  if (shape.stroke_width) out.stroke_width = shape.stroke_width;
  return out;
}

function captureThumbnail() {
  if (!videoEl.videoWidth) return null;
  const maxW = 180;
  const scale = maxW / videoEl.videoWidth;
  const w = Math.max(1, Math.round(videoEl.videoWidth * scale));
  const h = Math.max(1, Math.round(videoEl.videoHeight * scale));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const cctx = c.getContext("2d");
  try {
    cctx.drawImage(videoEl, 0, 0, w, h);
  } catch {
    return null;
  }
  state.drawing.forEach((shape) => drawShape(cctx, shape, w, h));
  try {
    return c.toDataURL("image/png");
  } catch {
    return null;
  }
}

function buildPayload() {
  const action = actionEl.value;
  const params = {};
  if (action === "cut" || action === "speed_change") {
    if (action === "speed_change") {
      const factor = filledNumber("p-factor");
      if (factor !== undefined) params.factor = factor;
    }
    const endFrame = filledNumber("p-end-frame");
    const endTime = filledNumber("p-end-time");
    if (endFrame !== undefined) params.end_frame = endFrame;
    if (endTime !== undefined) params.end_timestamp_sec = endTime;
  } else if (action === "zoom" || action === "caption") {
    if (action === "zoom") {
      const factor = filledNumber("p-factor");
      if (factor !== undefined) params.factor = factor;
    }
    if (action === "caption") {
      const text = $("p-text") ? $("p-text").value.trim() : "";
      if (text) params.text = text;
    }
    const duration = filledNumber("p-duration");
    if (duration !== undefined) params.duration_sec = duration;
  } else if (action === "color_grade") {
    const preset = $("p-preset") ? $("p-preset").value : "";
    if (preset) params.preset = preset;
  }
  const frame = state.current ? currentFrame() : undefined;
  const timestamp = state.current ? Math.round((currentFrame() / state.fps) * 1000) / 1000 : undefined;
  const notes = notesEl && typeof notesEl.value === "string" ? notesEl.value : "";
  const resolvedAction = action || (notes.trim() ? "note" : action);
  return {
    video: state.current ? state.current.name : "",
    video_path: state.current ? state.current.path : "",
    frame,
    timestamp_sec: timestamp,
    action: resolvedAction,
    params,
    region: regionPayload(state.region),
    drawing: state.drawing.map(regionPayload).filter(Boolean),
    notes,
    thumbnail_data_url: captureThumbnail(),
  };
}

function authHeaders(extra) {
  const headers = { ...(extra || {}) };
  const code = localStorage.getItem(PASSCODE_KEY) || "";
  if (code) headers["X-Editor-Passcode"] = code;
  return headers;
}

function needsPasscode(data, status) {
  if (status === 401 || (data && data.passcode)) {
    state.authorized = false;
    updateLock();
    openPasscode();
    return true;
  }
  return false;
}

async function readResponse(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

$("btn-save").addEventListener("click", async () => {
  if (state.saving) return;
  hideErrors();
  if (state.passcodeRequired && !state.authorized) {
    openPasscode();
    return;
  }
  const payload = buildPayload();
  const result = validateInstruction(payload);
  const missing = result.missing.slice();
  if (!validateThumbnail(payload.thumbnail_data_url)) missing.push("thumbnail");
  if (missing.length) {
    showErrors(missing);
    return;
  }
  state.saving = true;
  $("btn-save").disabled = true;
  try {
    const res = await fetch("/api/instructions", {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(payload),
    });
    const data = await readResponse(res);
    if (needsPasscode(data, res.status)) return;
    if (!data || !data.ok) {
      showErrors((data && data.missing) || ["save failed"]);
      return;
    }
    state.drawing = [];
    state.region = null;
    state.draft = null;
    redraw();
    setRegionStatus();
    actionEl.value = "";
    paramFields("");
    if (notesEl) notesEl.value = "";
    loadInstructions();
  } catch {
    showErrors(["network error"]);
  } finally {
    state.saving = false;
    $("btn-save").disabled = false;
  }
});

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[ch]);
}

function actionLabel(entry) {
  const params = entry.params || {};
  if (entry.action === "cut") return `Cut → frame ${params.end_frame} (${formatTime(params.end_timestamp_sec)})`;
  if (entry.action === "zoom") return `Zoom ×${params.factor} for ${params.duration_sec}s`;
  if (entry.action === "caption") return `Caption “${params.text || ""}” (${params.duration_sec}s)`;
  if (entry.action === "color_grade") return `Color grade: ${COLOR_GRADE_LABELS[params.preset] || params.preset}`;
  if (entry.action === "speed_change") return `Speed ×${params.factor} → frame ${params.end_frame}`;
  if (entry.action === "note") return "Note";
  return entry.action;
}

function renderList() {
  if (!state.instructions.length) {
    listEl.innerHTML = '<div class="empty">None yet.</div>';
    return;
  }
  listEl.innerHTML = state.instructions.map((entry) => {
    const thumb = entry.thumbnail_path ? `/api/file?path=${encodeURIComponent(entry.thumbnail_path)}` : "";
    const regionType = entry.region && entry.region.type ? entry.region.type : "none";
    return `<div class="item" data-id="${escapeHtml(entry.id)}" data-frame="${entry.frame}">` +
      (thumb ? `<img alt="" src="${escapeHtml(thumb)}">` : '<div class="thumb-missing"></div>') +
      `<div class="info"><strong>${escapeHtml(actionLabel(entry))}</strong>` +
      `<span>frame ${entry.frame} · ${formatTime(entry.timestamp_sec)} · region: ${escapeHtml(regionType)}</span>` +
      (entry.notes ? `<span class="notes">${escapeHtml(entry.notes)}</span>` : "") +
      `</div>` +
      `<button type="button" class="danger" data-delete="${escapeHtml(entry.id)}">Delete</button></div>`;
  }).join("");
}

listEl.addEventListener("click", async (ev) => {
  const del = ev.target.closest("[data-delete]");
  if (del) {
    ev.preventDefault();
    ev.stopPropagation();
    if (state.passcodeRequired && !state.authorized) {
      openPasscode();
      return;
    }
    const id = del.getAttribute("data-delete");
    const videoName = state.current && state.current.name;
    try {
      const res = await fetch(`/api/instructions?video=${encodeURIComponent(videoName)}&id=${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: authHeaders(),
      });
      const data = await readResponse(res);
      if (needsPasscode(data, res.status)) return;
      if (!res.ok) {
        showErrors((data && data.missing) || [data && data.error ? data.error : "delete failed"]);
        return;
      }
      loadInstructions();
    } catch {
      showErrors(["network error"]);
    }
    return;
  }
  const item = ev.target.closest(".item");
  if (!item) return;
  seekToFrame(Number(item.getAttribute("data-frame")));
});

async function loadInstructions() {
  if (!state.current) return;
  try {
    const res = await fetch(`/api/instructions?video=${encodeURIComponent(state.current.name)}`);
    const data = await readResponse(res);
    state.instructions = (data && data.instructions) || [];
    renderList();
  } catch {
    state.instructions = [];
    renderList();
  }
}

function queryVideo() {
  const q = new URLSearchParams(window.location.search);
  return q.get("video") || q.get("path") || "";
}

function optionLabel(video) {
  const when = String(video.uploaded_at || "")
    .replace("T", " ")
    .replace(/:\d{2}(?:[+-]\d{2}:\d{2}|Z)$/, "");
  return `${video.name} · ${formatBytes(video.size)} · ${when}`;
}

function loadVideo(item) {
  state.current = item;
  state.drawing = [];
  state.region = null;
  state.draft = null;
  state.duration = 0;
  state.frames = 0;
  state.fps = 30;
  hideErrors();
  const src = new URL(item.url, window.location.href);
  if (src.origin !== window.location.origin) videoEl.crossOrigin = "anonymous";
  else videoEl.removeAttribute("crossorigin");
  videoEl.src = src.href;
  videoEl.load();
  fetch(`/api/meta?video=${encodeURIComponent(item.name)}`)
    .then((res) => res.json())
    .then((meta) => {
      if (!state.current || state.current.path !== item.path) return;
      state.fps = meta && meta.fps ? meta.fps : 30;
      state.duration = (meta && meta.duration) || state.duration || 0;
      state.frames = meta && meta.nb_frames
        ? meta.nb_frames
        : (state.duration ? Math.round(state.duration * state.fps) : 0);
      state.current = Object.assign({}, item, {
        width: meta && meta.width,
        height: meta && meta.height,
        fps: state.fps,
      });
      if (videoEl.videoWidth && !state.current.width) state.current.width = videoEl.videoWidth;
      if (videoEl.videoHeight && !state.current.height) state.current.height = videoEl.videoHeight;
      setMeta();
      scrubber.max = String(state.duration || videoEl.duration || 0);
      scrubber.step = String(1 / state.fps);
      updateTimecode();
      resizeStage();
    })
    .catch(() => {
      state.fps = 30;
      setMeta();
    });
  const qs = `?video=${encodeURIComponent(item.name)}`;
  if (window.location.search !== qs) history.replaceState(null, "", qs);
  if (selectEl.value !== item.path) selectEl.value = item.path;
  loadInstructions();
  setRegionStatus();
  redraw();
}

function renderVideoSelect(preferred) {
  selectEl.innerHTML = "";
  if (!state.videos.length) {
    metaEl.textContent = "No videos yet. Upload an mp4, mov, m4v, or webm.";
    videoEl.removeAttribute("src");
    state.current = null;
    return;
  }
  state.videos.forEach((video) => {
    const opt = document.createElement("option");
    opt.value = video.path;
    opt.textContent = optionLabel(video);
    selectEl.appendChild(opt);
  });
  const wanted = preferred || queryVideo();
  const match = wanted
    ? state.videos.find((video) => video.path === wanted || video.name === wanted || video.path.endsWith(wanted))
    : null;
  loadVideo(match || state.videos[0]);
}

async function loadVideoList(preferred) {
  try {
    const res = await fetch("/api/videos");
    const data = await readResponse(res);
    if (!res.ok) {
      metaEl.textContent = (data && data.error) || "Could not load the video list.";
      return;
    }
    state.videos = (data && data.videos) || [];
    renderVideoSelect(preferred);
  } catch {
    metaEl.textContent = "Could not load the video list.";
  }
}

selectEl.addEventListener("change", () => {
  const item = state.videos.find((video) => video.path === selectEl.value);
  if (item) loadVideo(item);
});

function updateLock() {
  const unlock = $("btn-unlock");
  const lock = $("btn-lock");
  unlock.hidden = !state.passcodeRequired || state.authorized;
  lock.hidden = !state.passcodeRequired || !state.authorized;
}

function openPasscode() {
  passcodeError.textContent = "";
  passcodeDialog.hidden = false;
  passcodeInput.focus();
}

function closePasscode() {
  passcodeDialog.hidden = true;
  passcodeError.textContent = "";
}

$("btn-unlock").addEventListener("click", openPasscode);
$("btn-lock").addEventListener("click", () => {
  localStorage.removeItem(PASSCODE_KEY);
  state.authorized = false;
  updateLock();
});
$("passcode-cancel").addEventListener("click", closePasscode);
passcodeForm.addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const code = passcodeInput.value;
  passcodeError.textContent = "";
  try {
    const res = await fetch("/api/auth", { headers: { "X-Editor-Passcode": code } });
    const data = await readResponse(res);
    if (!data || !data.authorized) {
      passcodeError.textContent = "That passcode is not right.";
      return;
    }
    localStorage.setItem(PASSCODE_KEY, code);
    state.passcodeRequired = Boolean(data.required);
    state.authorized = true;
    passcodeInput.value = "";
    closePasscode();
    updateLock();
  } catch {
    passcodeError.textContent = "Could not check the passcode.";
  }
});

uploadInput.addEventListener("click", (ev) => {
  if (state.passcodeRequired && !state.authorized) {
    ev.preventDefault();
    openPasscode();
  }
});

uploadInput.addEventListener("change", async () => {
  const file = uploadInput.files && uploadInput.files[0];
  uploadInput.value = "";
  if (!file) return;
  const filename = safeVideoFilename(file.name);
  if (!filename) {
    uploadStatus.textContent = "Upload an mp4, mov, m4v, or webm.";
    return;
  }
  if (state.passcodeRequired && !state.authorized) {
    openPasscode();
    return;
  }
  uploadStatus.textContent = "Starting upload…";
  uploadInput.disabled = true;
  try {
    await uploadVideoFile({
      file,
      filename,
      contentType: contentTypeForName(filename),
      handleUploadUrl: new URL("/api/upload", window.location.href).href,
      headers: authHeaders(),
      onProgress(progress) {
        uploadStatus.textContent = `Uploading ${filename}… ${Math.round(progress.percentage)}%`;
      },
    });
    uploadStatus.textContent = `Uploaded ${filename}.`;
    await loadVideoList(filename);
  } catch (error) {
    if (needsPasscode(error && error.body, error && error.status)) {
      uploadStatus.textContent = "Enter the editor passcode, then upload again.";
      return;
    }
    uploadStatus.textContent = (error && error.message) || "Upload failed.";
  } finally {
    uploadInput.disabled = false;
  }
});

async function boot() {
  try {
    const res = await fetch("/api/auth", { headers: authHeaders() });
    const data = await readResponse(res);
    state.passcodeRequired = Boolean(data && data.required);
    state.authorized = Boolean(data && data.authorized);
    if (state.passcodeRequired && !state.authorized && localStorage.getItem(PASSCODE_KEY)) {
      localStorage.removeItem(PASSCODE_KEY);
    }
  } catch {
    state.passcodeRequired = false;
    state.authorized = true;
  }
  updateLock();
  await loadVideoList();
  resizeStage();
}

boot();
