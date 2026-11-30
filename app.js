import { uploadVideoFile } from "./lib/blob-upload.js";
import { contentTypeForName, safeVideoFilename } from "./lib/paths.js";
import {
  COLOR_GRADE_LABELS,
  COLOR_GRADE_PRESETS,
  validateInstruction,
  validateThumbnail,
} from "./lib/validate.js";

const PASSCODE_KEY = "frame-review-editor-passcode";
const VOICE_UNAVAILABLE = "Voice input isn't available in this browser. Tap the text box and use the keyboard's microphone to dictate.";
const THUMB_W = 48;

const videoEl = document.getElementById("video");
const thumbVideo = document.getElementById("thumb-video");
const canvas = document.getElementById("overlay");
const ctx = canvas.getContext("2d");
const stageInner = document.getElementById("stage-inner");
const notesEl = document.getElementById("notes");
const errorsEl = document.getElementById("errors");
const regionStatus = document.getElementById("region-status");
const playBtn = document.getElementById("btn-play");
const timecodeEl = document.getElementById("timecode");
const frameLabel = document.getElementById("frame-label");
const timelineView = document.getElementById("timeline-view");
const timelineShift = document.getElementById("timeline-shift");
const filmstrip = document.getElementById("filmstrip");
const toolSheet = document.getElementById("tool-sheet");
const detailSheet = document.getElementById("detail-sheet");
const backdrop = document.getElementById("sheet-backdrop");
const clipMenu = document.getElementById("clip-menu");
const voiceStatus = document.getElementById("voice-status");

const state = {
  videos: [],
  current: null,
  fps: 30,
  duration: 0,
  frames: 1,
  tool: "point",
  color: "#ff3b30",
  drawing: [],
  draft: null,
  region: null,
  instructions: [],
  seeking: false,
  saving: false,
  passcodeRequired: false,
  authorized: true,
  drawingMode: false,
  sheetAction: "",
  trimIn: null,
  trimInTime: null,
  trimOut: null,
  trimOutTime: null,
  detailId: null,
  pxPerFrame: 8,
  thumbStep: 1,
  noteSource: "",
};

const SHEET_TITLES = {
  trim: "Trim",
  cut: "Cut",
  caption: "Caption",
  note: "Notes for Spielberg",
  zoom: "Zoom",
  color_grade: "Color grade",
  speed_change: "Speed change",
};

let toastTimer = 0;
let thumbToken = 0;
let drag = null;

function $(id) { return document.getElementById(id); }

function pad(n, w) {
  n = String(Math.floor(Math.abs(n)));
  return n.length >= w ? n : new Array(w - n.length + 1).join("0") + n;
}

function formatClock(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const cs = Math.round(sec * 100);
  const s = Math.floor(cs / 100);
  const m = Math.floor(s / 60);
  return `${pad(m, 2)}:${pad(s % 60, 2)}.${pad(cs % 100, 2)}`;
}

function currentFrame() {
  return Math.max(0, Math.round((videoEl.currentTime || 0) * state.fps));
}

function roundTime(frame) {
  const f = frame == null ? currentFrame() : frame;
  return Math.round((f / state.fps) * 1000) / 1000;
}

function updateReadout() {
  let frame = currentFrame();
  if (state.frames) frame = Math.min(frame, Math.max(0, state.frames - 1));
  timecodeEl.textContent = `${formatClock(videoEl.currentTime || 0)} / ${formatClock(state.duration || 0)}`;
  frameLabel.textContent = `frame ${frame}`;
  layoutTimeline();
}

function setRegionStatus() {
  if (state.region) {
    regionStatus.className = "";
    regionStatus.textContent = `Region: ${state.region.type} on frame ${currentFrame()}.`;
  } else {
    regionStatus.className = "missing";
    regionStatus.textContent = "No region yet — draw on the preview.";
  }
}

function resizeStage() {
  const vw = videoEl.videoWidth || 9;
  const vh = videoEl.videoHeight || 16;
  const stage = document.getElementById("stage").getBoundingClientRect();
  const maxW = Math.max(80, stage.width);
  const maxH = Math.max(80, stage.height);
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
  return {
    x: Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)),
    y: Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height)),
  };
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
  if (!state.drawingMode) return;
  ev.preventDefault();
  if (!videoEl.paused) videoEl.pause();
  const p = videoPointFromEvent(ev);
  if (!p) return;
  canvas.setPointerCapture(ev.pointerId);
  if (state.tool === "point") {
    commitShape({ type: "point", x: p.x, y: p.y });
    return;
  }
  if (state.tool === "freehand") state.draft = { type: "freehand", points: [p], color: state.color, stroke_width: 0.006 };
  else if (state.tool === "arrow") state.draft = { type: "arrow", x1: p.x, y1: p.y, x2: p.x, y2: p.y, color: state.color, stroke_width: 0.006 };
  else if (state.tool === "box") state.draft = { type: "box", x: p.x, y: p.y, w: 0, h: 0, _sx: p.x, _sy: p.y, color: state.color, stroke_width: 0.006 };
  else if (state.tool === "circle") state.draft = { type: "circle", cx: p.x, cy: p.y, rx: 0, ry: 0, color: state.color, stroke_width: 0.006 };
  redraw();
}, { passive: false });

canvas.addEventListener("pointermove", (ev) => {
  if (!state.draft) return;
  ev.preventDefault();
  const p = videoPointFromEvent(ev);
  if (!p) return;
  const draft = state.draft;
  if (draft.type === "freehand") draft.points.push(p);
  else if (draft.type === "arrow") { draft.x2 = p.x; draft.y2 = p.y; }
  else if (draft.type === "box") {
    const box = normalizeBox(draft._sx, draft._sy, p.x, p.y);
    draft.x = box.x; draft.y = box.y; draft.w = box.w; draft.h = box.h;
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
    if (draft.w <= 0 || draft.h <= 0) { state.draft = null; redraw(); return; }
  }
  if (draft.type === "circle" && (draft.rx <= 0 || draft.ry <= 0)) { state.draft = null; redraw(); return; }
  if (draft.type === "arrow" && draft.x1 === draft.x2 && draft.y1 === draft.y2) { state.draft = null; redraw(); return; }
  if (draft.type === "freehand" && (!draft.points || draft.points.length < 2)) { state.draft = null; redraw(); return; }
  commitShape(draft);
}

canvas.addEventListener("pointerup", finishDraft);
canvas.addEventListener("pointercancel", () => { state.draft = null; redraw(); });
canvas.addEventListener("touchmove", (ev) => { if (state.drawingMode) ev.preventDefault(); }, { passive: false });

document.querySelectorAll("[data-draw]").forEach((btn) => {
  btn.addEventListener("click", () => {
    state.tool = btn.getAttribute("data-draw");
    document.querySelectorAll("[data-draw]").forEach((other) => other.classList.toggle("active", other === btn));
  });
});
$("stroke-color").addEventListener("input", (ev) => { state.color = ev.target.value; });
$("btn-clear").addEventListener("click", () => {
  state.drawing = [];
  state.region = null;
  state.draft = null;
  redraw();
  setRegionStatus();
});
function undoStroke() {
  state.drawing.pop();
  state.region = state.drawing.length ? state.drawing[state.drawing.length - 1] : null;
  state.draft = null;
  redraw();
  setRegionStatus();
}
$("btn-undo").addEventListener("click", undoStroke);

function setDrawingMode(on) {
  state.drawingMode = on;
  document.body.classList.toggle("drawing", on);
  $("draw-bar").hidden = !on;
  $("btn-draw").textContent = on ? "Drawing" : "Draw";
  $("btn-draw").setAttribute("aria-pressed", on ? "true" : "false");
}
$("btn-draw").addEventListener("click", () => setDrawingMode(!state.drawingMode));
$("btn-draw-done").addEventListener("click", () => setDrawingMode(false));

function seekToFrame(frame) {
  if (!state.fps) return;
  if (frame < 0) frame = 0;
  const max = state.frames ? state.frames - 1 : frame;
  if (frame > max) frame = Math.max(0, max);
  state.seeking = true;
  videoEl.pause();
  const next = frame / state.fps;
  if (Math.abs((videoEl.currentTime || 0) - next) < 0.0001) {
    state.seeking = false;
    updateReadout();
    return;
  }
  videoEl.currentTime = next;
}

function step(delta) { seekToFrame(currentFrame() + delta); }
$("btn-prev").addEventListener("click", () => step(-1));
$("btn-next").addEventListener("click", () => step(1));
playBtn.addEventListener("click", () => {
  if (!state.current) return;
  if (videoEl.paused) videoEl.play();
  else videoEl.pause();
});
videoEl.addEventListener("play", () => { playBtn.textContent = "Pause"; playBtn.setAttribute("aria-label", "Pause"); });
videoEl.addEventListener("pause", () => { playBtn.textContent = "Play"; playBtn.setAttribute("aria-label", "Play"); });
videoEl.addEventListener("timeupdate", updateReadout);
videoEl.addEventListener("seeked", () => { state.seeking = false; updateReadout(); setRegionStatus(); });
videoEl.addEventListener("loadedmetadata", () => {
  if (videoEl.duration && isFinite(videoEl.duration)) {
    state.duration = videoEl.duration;
    if (!state.frames || state.frames < 2) state.frames = Math.max(1, Math.round(state.duration * state.fps));
  }
  resizeStage();
  updateReadout();
  buildFilmstrip();
});
videoEl.addEventListener("error", () => { frameLabel.textContent = "Could not load this video."; });
window.addEventListener("resize", () => { resizeStage(); layoutTimeline(); });
if (window.visualViewport) window.visualViewport.addEventListener("resize", resizeStage);

document.addEventListener("keydown", (ev) => {
  const tag = (ev.target && ev.target.tagName) || "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (ev.target && ev.target.isContentEditable)) return;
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
    undoStroke();
  }
});

function planThumbs() {
  const frames = Math.max(1, state.frames || 1);
  const maxThumbs = window.innerWidth < 800 ? 32 : 48;
  const step = Math.max(1, Math.ceil(frames / maxThumbs));
  const count = Math.ceil(frames / step);
  return { frames, step, count };
}

function layoutTimeline() {
  const plan = planThumbs();
  state.thumbStep = plan.step;
  state.pxPerFrame = THUMB_W / plan.step;
  const width = Math.max(timelineView.clientWidth, plan.count * THUMB_W);
  timelineShift.style.width = `${width}px`;
  filmstrip.style.width = `${plan.count * THUMB_W}px`;
  const x = timelineView.clientWidth / 2 - currentFrame() * state.pxPerFrame;
  timelineShift.style.transform = `translateX(${x}px)`;
  document.querySelectorAll(".pill").forEach((pill) => {
    const frame = Number(pill.getAttribute("data-frame")) || 0;
    pill.style.left = `${frame * state.pxPerFrame}px`;
  });
}

function renderStripSlots(count) {
  filmstrip.innerHTML = "";
  for (let i = 0; i < count; i++) {
    const slot = document.createElement("div");
    slot.className = "thumb-slot";
    filmstrip.appendChild(slot);
  }
}

function seekThumb(video, time) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      video.removeEventListener("seeked", finish);
      resolve();
    };
    video.addEventListener("seeked", finish);
    try {
      if (Math.abs((video.currentTime || 0) - time) < 0.02) finish();
      else video.currentTime = time;
    } catch {
      finish();
    }
    setTimeout(finish, 700);
  });
}

async function buildFilmstrip() {
  const token = ++thumbToken;
  const plan = planThumbs();
  renderStripSlots(plan.count);
  layoutTimeline();
  if (!state.current || !videoEl.videoWidth) return;
  const src = videoEl.currentSrc || videoEl.src;
  if (!src) return;
  if (thumbVideo.src !== src) {
    thumbVideo.crossOrigin = videoEl.crossOrigin;
    thumbVideo.src = src;
    await new Promise((resolve) => {
      const ok = () => { thumbVideo.removeEventListener("loadeddata", ok); resolve(); };
      thumbVideo.addEventListener("loadeddata", ok);
      setTimeout(ok, 2500);
    });
  }
  if (token !== thumbToken) return;
  const aspect = (videoEl.videoHeight || 16) / (videoEl.videoWidth || 9);
  const h = Math.max(32, Math.round(THUMB_W * aspect));
  for (let i = 0; i < plan.count; i++) {
    if (token !== thumbToken) return;
    const frame = Math.min(plan.frames - 1, i * plan.step);
    await seekThumb(thumbVideo, frame / state.fps);
    if (token !== thumbToken) return;
    const shot = document.createElement("canvas");
    shot.width = THUMB_W;
    shot.height = h;
    try {
      shot.getContext("2d").drawImage(thumbVideo, 0, 0, THUMB_W, h);
      const img = document.createElement("img");
      img.alt = "";
      img.src = shot.toDataURL("image/jpeg", 0.62);
      const slot = filmstrip.children[i];
      if (slot) slot.replaceWith(img);
    } catch {
      /* a tainted frame stays a placeholder; scrubbing still works */
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

timelineView.addEventListener("pointerdown", (ev) => {
  if (ev.target.closest(".pill")) return;
  drag = { x: ev.clientX, frame: currentFrame() };
  timelineView.setPointerCapture(ev.pointerId);
  videoEl.pause();
});
timelineView.addEventListener("pointermove", (ev) => {
  if (!drag) return;
  const dx = ev.clientX - drag.x;
  seekToFrame(Math.round(drag.frame - dx / state.pxPerFrame));
});
function endDrag() { drag = null; }
timelineView.addEventListener("pointerup", endDrag);
timelineView.addEventListener("pointercancel", endDrag);

function laneOf(entry) {
  if (entry.action === "caption") return "caption";
  if (entry.action === "note") return "notes";
  return "edits";
}

function pillText(entry) {
  const params = entry.params || {};
  if (entry.action === "caption") return params.text || "Caption";
  if (entry.action === "note") return entry.notes || "Note";
  if (entry.action === "trim") return "Trim";
  if (entry.action === "cut") return "Cut";
  if (entry.action === "zoom") return "Zoom";
  if (entry.action === "color_grade") return "Color";
  if (entry.action === "speed_change") return "Speed";
  return entry.action || "Edit";
}

function actionLabel(entry) {
  const params = entry.params || {};
  if (entry.action === "cut") return `Cut → frame ${params.end_frame}`;
  if (entry.action === "zoom") return `Zoom ×${params.factor} for ${params.duration_sec}s`;
  if (entry.action === "caption") return `Caption “${params.text || ""}” (${params.duration_sec}s)`;
  if (entry.action === "color_grade") return `Color grade: ${COLOR_GRADE_LABELS[params.preset] || params.preset}`;
  if (entry.action === "speed_change") return `Speed ×${params.factor} → frame ${params.end_frame}`;
  if (entry.action === "note") return "Note";
  if (entry.action === "trim") return `Trim ${params.in_frame}–${params.out_frame}`;
  return entry.action;
}

function renderTracks() {
  ["caption", "notes", "edits"].forEach((name) => {
    const lane = document.getElementById(`lane-${name}`);
    lane.querySelectorAll(".pill").forEach((node) => node.remove());
  });
  state.instructions.forEach((entry) => {
    const lane = document.getElementById(`lane-${laneOf(entry)}`);
    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = "pill";
    pill.textContent = pillText(entry);
    pill.setAttribute("data-id", entry.id);
    pill.setAttribute("data-frame", String(entry.frame));
    pill.style.left = `${(Number(entry.frame) || 0) * state.pxPerFrame}px`;
    lane.appendChild(pill);
  });
}

timelineShift.addEventListener("click", (ev) => {
  const pill = ev.target.closest(".pill");
  if (!pill) return;
  ev.stopPropagation();
  const entry = state.instructions.find((item) => item.id === pill.getAttribute("data-id"));
  if (!entry) return;
  seekToFrame(Number(entry.frame) || 0);
  openDetail(entry);
});

function openDetail(entry) {
  state.detailId = entry.id;
  $("detail-title").textContent = actionLabel(entry);
  const lines = [
    `frame ${entry.frame} · ${formatClock(entry.timestamp_sec || 0)}`,
    entry.region && entry.region.type ? `region: ${entry.region.type}` : "",
    entry.notes ? entry.notes : "",
    entry.source === "voice" ? "Spoken note" : "",
  ].filter(Boolean);
  $("detail-body").textContent = lines.join("\n");
  closeSheet();
  detailSheet.hidden = false;
  backdrop.hidden = false;
}

function closeDetail() {
  detailSheet.hidden = true;
  if (toolSheet.hidden) backdrop.hidden = true;
  state.detailId = null;
}

function syncPair(frameId, timeId) {
  $(frameId).addEventListener("input", () => {
    const f = Number($(frameId).value);
    if ($(frameId).value !== "" && Number.isFinite(f)) $(timeId).value = String(roundTime(f));
  });
  $(timeId).addEventListener("input", () => {
    const t = Number($(timeId).value);
    if ($(timeId).value !== "" && Number.isFinite(t)) $(frameId).value = String(Math.round(t * state.fps));
  });
}
syncPair("p-end-frame", "p-end-time");
syncPair("s-end-frame", "s-end-time");
function markEnd(frameId, timeId) {
  const f = currentFrame();
  $(frameId).value = String(f);
  $(timeId).value = String(roundTime(f));
}
$("p-mark-end").addEventListener("click", () => markEnd("p-end-frame", "p-end-time"));
$("s-mark-end").addEventListener("click", () => markEnd("s-end-frame", "s-end-time"));

function renderTrim() {
  const inn = state.trimIn == null ? "—" : `frame ${state.trimIn} · ${formatClock(state.trimInTime || 0)}`;
  const out = state.trimOut == null ? "—" : `frame ${state.trimOut} · ${formatClock(state.trimOutTime || 0)}`;
  $("trim-readout").textContent = `In ${inn} · Out ${out}`;
}
$("trim-set-in").addEventListener("click", () => {
  state.trimIn = currentFrame();
  state.trimInTime = roundTime(state.trimIn);
  renderTrim();
});
$("trim-set-out").addEventListener("click", () => {
  state.trimOut = currentFrame();
  state.trimOutTime = roundTime(state.trimOut);
  renderTrim();
});

function filledNumber(id) {
  const el = $(id);
  if (!el || el.value === "") return undefined;
  const n = Number(el.value);
  return Number.isFinite(n) ? n : undefined;
}

function hideErrors() {
  errorsEl.classList.remove("show");
  errorsEl.innerHTML = "";
}
function describeMissing(key) {
  const labels = {
    action: "an action",
    region: "a target region (draw a shape or tap a point)",
    notes: "notes for Spielberg",
    source: "a voice source flag",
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
    "params.in_frame": "an in frame",
    "params.out_frame": "an out frame after the in frame",
    "params.in_timestamp_sec": "an in time",
    "params.out_timestamp_sec": "an out time after the in time",
    "network error": "a connection to the server",
  };
  return labels[key] || key.replace(/^params\./, "").replace(/_/g, " ");
}
function showErrors(missing) {
  errorsEl.innerHTML = `<strong>Cannot save. Missing:</strong><ul>${missing.map((key) => `<li><code>${escapeHtml(key)}</code> — ${escapeHtml(describeMissing(key))}</li>`).join("")}</ul>`;
  errorsEl.classList.add("show");
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
}

function regionPayload(shape) {
  if (!shape) return null;
  const out = { type: shape.type };
  if (shape.type === "point") { out.x = shape.x; out.y = shape.y; }
  else if (shape.type === "box") { out.x = shape.x; out.y = shape.y; out.w = shape.w; out.h = shape.h; }
  else if (shape.type === "circle") { out.cx = shape.cx; out.cy = shape.cy; out.rx = shape.rx; out.ry = shape.ry; }
  else if (shape.type === "arrow") { out.x1 = shape.x1; out.y1 = shape.y1; out.x2 = shape.x2; out.y2 = shape.y2; }
  else if (shape.type === "freehand") out.points = (shape.points || []).map((p) => ({ x: p.x, y: p.y }));
  else return null;
  if (shape.color) out.color = shape.color;
  if (shape.stroke_width) out.stroke_width = shape.stroke_width;
  return out;
}

function captureThumbnail() {
  if (!videoEl.videoWidth) return null;
  const scale = 180 / videoEl.videoWidth;
  const w = Math.max(1, Math.round(videoEl.videoWidth * scale));
  const h = Math.max(1, Math.round(videoEl.videoHeight * scale));
  const shot = document.createElement("canvas");
  shot.width = w;
  shot.height = h;
  const c = shot.getContext("2d");
  try { c.drawImage(videoEl, 0, 0, w, h); } catch { return null; }
  state.drawing.forEach((shape) => drawShape(c, shape, w, h));
  try { return shot.toDataURL("image/png"); } catch { return null; }
}

function buildPayload() {
  const action = state.sheetAction || "";
  const params = {};
  if (action === "cut") {
    const endFrame = filledNumber("p-end-frame");
    const endTime = filledNumber("p-end-time");
    if (endFrame !== undefined) params.end_frame = endFrame;
    if (endTime !== undefined) params.end_timestamp_sec = endTime;
  } else if (action === "speed_change") {
    const factor = filledNumber("s-factor");
    const endFrame = filledNumber("s-end-frame");
    const endTime = filledNumber("s-end-time");
    if (factor !== undefined) params.factor = factor;
    if (endFrame !== undefined) params.end_frame = endFrame;
    if (endTime !== undefined) params.end_timestamp_sec = endTime;
  } else if (action === "zoom") {
    const factor = filledNumber("z-factor");
    const duration = filledNumber("z-duration");
    if (factor !== undefined) params.factor = factor;
    if (duration !== undefined) params.duration_sec = duration;
  } else if (action === "caption") {
    const text = $("p-text") ? $("p-text").value.trim() : "";
    const duration = filledNumber("c-duration");
    if (text) params.text = text;
    if (duration !== undefined) params.duration_sec = duration;
  } else if (action === "color_grade") {
    const preset = $("p-preset") ? $("p-preset").value : "";
    if (preset) params.preset = preset;
  } else if (action === "trim") {
    if (state.trimIn != null) {
      params.in_frame = state.trimIn;
      params.in_timestamp_sec = state.trimInTime;
    }
    if (state.trimOut != null) {
      params.out_frame = state.trimOut;
      params.out_timestamp_sec = state.trimOutTime;
    }
  }
  const notes = notesEl && typeof notesEl.value === "string" ? notesEl.value : "";
  const resolvedAction = action || (notes.trim() ? "note" : "");
  let frame = state.current ? currentFrame() : undefined;
  let timestamp = state.current ? roundTime() : undefined;
  if (action === "trim" && state.trimIn != null) {
    frame = state.trimIn;
    timestamp = state.trimInTime;
  }
  const payload = {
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
  if (state.noteSource === "voice" && notes.trim()) payload.source = "voice";
  return payload;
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
  try { return await res.json(); } catch { return null; }
}

function openSheet(action) {
  void stopVoice();
  state.sheetAction = action === "note" ? "" : action;
  document.querySelectorAll("[data-panel]").forEach((panel) => {
    panel.hidden = panel.getAttribute("data-panel") !== action;
  });
  $("notes-label").textContent = action === "note" ? "Notes for Spielberg" : "Notes for Spielberg (optional)";
  regionStatus.hidden = action === "note" || action === "trim";
  $("sheet-title").textContent = SHEET_TITLES[action] || "Edit";
  hideErrors();
  closeDetail();
  $("more-menu").hidden = true;
  toolSheet.hidden = false;
  backdrop.hidden = false;
  document.querySelectorAll(".toolbar .tool").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-action") === action);
  });
}
function closeSheet() {
  toolSheet.hidden = true;
  if (detailSheet.hidden) backdrop.hidden = true;
  document.querySelectorAll(".toolbar .tool").forEach((btn) => btn.classList.remove("active"));
}
backdrop.addEventListener("click", () => { closeSheet(); closeDetail(); });
$("btn-back").addEventListener("click", () => {
  if (!toolSheet.hidden) { closeSheet(); return; }
  if (!detailSheet.hidden) { closeDetail(); return; }
  clipMenu.hidden = false;
});

document.querySelectorAll(".toolbar [data-action], #more-menu [data-action]").forEach((btn) => {
  btn.addEventListener("click", () => openSheet(btn.getAttribute("data-action")));
});
$("btn-more").addEventListener("click", (ev) => {
  ev.stopPropagation();
  $("more-menu").hidden = !$("more-menu").hidden;
});
document.addEventListener("click", (ev) => {
  if (!ev.target.closest("#btn-more") && !ev.target.closest("#more-menu")) $("more-menu").hidden = true;
});

$("btn-save").addEventListener("click", async () => {
  if (state.saving) return;
  hideErrors();
  if (state.passcodeRequired && !state.authorized) { openPasscode(); return; }
  await stopVoice();
  const payload = buildPayload();
  const result = validateInstruction(payload);
  const missing = result.missing.slice();
  if (!validateThumbnail(payload.thumbnail_data_url)) missing.push("thumbnail");
  if (missing.length) { showErrors(missing); return; }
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
    state.trimIn = null;
    state.trimInTime = null;
    state.trimOut = null;
    state.trimOutTime = null;
    state.noteSource = "";
    notesEl.value = "";
    ["p-text", "c-duration", "z-factor", "z-duration", "s-factor", "p-end-frame", "p-end-time", "s-end-frame", "s-end-time"].forEach((id) => {
      if ($(id)) $(id).value = "";
    });
    if ($("p-preset")) $("p-preset").value = "";
    renderTrim();
    redraw();
    setRegionStatus();
    closeSheet();
    loadInstructions();
  } catch {
    showErrors(["network error"]);
  } finally {
    state.saving = false;
    $("btn-save").disabled = false;
  }
});

async function loadInstructions() {
  if (!state.current) { state.instructions = []; renderTracks(); return; }
  try {
    const res = await fetch(`/api/instructions?video=${encodeURIComponent(state.current.name)}`);
    const data = await readResponse(res);
    state.instructions = (data && data.instructions) || [];
  } catch {
    state.instructions = [];
  }
  renderTracks();
  layoutTimeline();
}

$("detail-delete").addEventListener("click", async () => {
  if (!state.detailId || !state.current) return;
  if (state.passcodeRequired && !state.authorized) { openPasscode(); return; }
  try {
    const res = await fetch(`/api/instructions?video=${encodeURIComponent(state.current.name)}&id=${encodeURIComponent(state.detailId)}`, {
      method: "DELETE",
      headers: authHeaders(),
    });
    const data = await readResponse(res);
    if (needsPasscode(data, res.status)) return;
    closeDetail();
    loadInstructions();
  } catch {
    toast("Could not delete that instruction.");
  }
});

function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

$("btn-send").addEventListener("click", async () => {
  if (!state.current) { toast("Upload a clip first."); return; }
  if (state.passcodeRequired && !state.authorized) { openPasscode(); return; }
  try {
    const res = await fetch(`/api/ready?video=${encodeURIComponent(state.current.name)}`, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: "{}",
    });
    const data = await readResponse(res);
    if (needsPasscode(data, res.status)) return;
    if (!res.ok || !data || !data.ok) {
      toast((data && data.error) || "Could not mark this clip ready.");
      return;
    }
    if (data.notified) toast("Sent to Spielberg ✓");
    else if (data.notify_error) toast("Marked ready, but Spielberg couldn't be notified");
    else toast("Marked ready for Spielberg");
  } catch {
    toast("Could not mark this clip ready.");
  }
});

const RECORD_LIMIT_MS = 120000;
const MIC_PERMISSION = "Microphone permission was denied. On iPhone, open Settings > Safari > Microphone, or tap aA > Website Settings.";
const SpeechApi = window.SpeechRecognition || window.webkitSpeechRecognition;

let voiceMode = "";
let recorder = null;
let recordChunks = [];
let recordStream = null;
let recordDiscard = false;
let recordStopResolve = null;
let recordLimitTimer = 0;
let recordTickTimer = 0;
let recordStartedAt = 0;
let speechRec = null;

function showVoiceMessage(text) {
  voiceStatus.hidden = false;
  voiceStatus.textContent = text;
}

function clearVoiceMessage() {
  voiceStatus.hidden = true;
  voiceStatus.textContent = "";
}

function setMicLive(on) {
  ["btn-mic", "btn-mic-notes"].forEach((id) => {
    const btn = $(id);
    if (!btn) return;
    btn.classList.toggle("live", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
  });
}

function recordClock(ms) {
  const seconds = Math.min(120, Math.max(0, Math.floor(ms / 1000)));
  return `${Math.floor(seconds / 60)}:${pad(seconds % 60, 2)}`;
}

function canRecord() {
  return typeof MediaRecorder !== "undefined"
    && navigator.mediaDevices
    && typeof navigator.mediaDevices.getUserMedia === "function";
}

function pickRecorderMime() {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return "";
  const types = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"];
  return types.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

function clearRecordTimers() {
  clearTimeout(recordLimitTimer);
  clearInterval(recordTickTimer);
  recordLimitTimer = 0;
  recordTickTimer = 0;
}

function releaseRecordStream() {
  if (recordStream) recordStream.getTracks().forEach((track) => track.stop());
  recordStream = null;
}

function appendTranscript(text) {
  const spoken = String(text || "").replace(/\s+/g, " ").trim();
  if (!spoken) return false;
  const existing = (notesEl.value || "").trim();
  notesEl.value = existing ? `${existing} ${spoken}` : spoken;
  state.noteSource = "voice";
  return true;
}

function stopVoice(options = {}) {
  if (voiceMode === "record") return stopRecording(options);
  if (voiceMode === "speech") {
    stopSpeech();
    return Promise.resolve();
  }
  return Promise.resolve();
}

function stopRecording({ discard = false } = {}) {
  recordDiscard = discard;
  clearRecordTimers();
  if (!recorder || recorder.state === "inactive") {
    releaseRecordStream();
    recorder = null;
    voiceMode = "";
    setMicLive(false);
    return Promise.resolve();
  }
  const pending = new Promise((resolve) => { recordStopResolve = resolve; });
  try {
    recorder.stop();
  } catch {
    releaseRecordStream();
    recorder = null;
    voiceMode = "";
    setMicLive(false);
    if (recordStopResolve) recordStopResolve();
    recordStopResolve = null;
    if (!discard) showVoiceMessage("No audio captured.");
  }
  return pending;
}

async function finishRecording(mime) {
  const chunks = recordChunks;
  const discard = recordDiscard;
  recordChunks = [];
  recordDiscard = false;
  releaseRecordStream();
  recorder = null;
  voiceMode = "";
  setMicLive(false);
  const resolve = recordStopResolve;
  recordStopResolve = null;
  try {
    if (discard) return;
    const blob = new Blob(chunks, { type: mime || "audio/webm" });
    if (!blob.size) {
      showVoiceMessage("No audio captured.");
      return;
    }
    showVoiceMessage("Transcribing…");
    let res;
    try {
      res = await fetch("/api/transcribe", {
        method: "POST",
        headers: authHeaders({ "Content-Type": blob.type || mime || "application/octet-stream" }),
        body: blob,
      });
    } catch {
      showVoiceMessage("Transcription failed.");
      return;
    }
    const data = await readResponse(res);
    if (needsPasscode(data, res.status)) {
      showVoiceMessage("Enter the editor passcode, then try the microphone again.");
      return;
    }
    if (!res.ok || !data || !data.ok) {
      showVoiceMessage((data && data.error) || "Transcription failed.");
      return;
    }
    if (!appendTranscript(data.text)) showVoiceMessage("Transcription was empty.");
    else clearVoiceMessage();
  } finally {
    if (resolve) resolve();
  }
}

async function startRecording() {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    const name = error && error.name;
    if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") {
      showVoiceMessage(MIC_PERMISSION);
    } else {
      showVoiceMessage(VOICE_UNAVAILABLE);
    }
    return;
  }
  const mime = pickRecorderMime();
  let rec;
  try {
    rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
  } catch {
    stream.getTracks().forEach((track) => track.stop());
    showVoiceMessage(VOICE_UNAVAILABLE);
    return;
  }
  recordChunks = [];
  recordDiscard = false;
  recordStream = stream;
  recorder = rec;
  voiceMode = "record";
  rec.ondataavailable = (event) => {
    if (event.data && event.data.size) recordChunks.push(event.data);
  };
  rec.onerror = () => {
    showVoiceMessage("Transcription failed.");
  };
  rec.onstop = () => { void finishRecording(rec.mimeType || mime || "audio/webm"); };
  try {
    rec.start();
  } catch {
    releaseRecordStream();
    recorder = null;
    voiceMode = "";
    showVoiceMessage(VOICE_UNAVAILABLE);
    return;
  }
  recordStartedAt = Date.now();
  setMicLive(true);
  showVoiceMessage(`Recording… tap to stop ${recordClock(0)}`);
  recordTickTimer = setInterval(() => {
    const elapsed = Date.now() - recordStartedAt;
    if (voiceMode === "record") showVoiceMessage(`Recording… tap to stop ${recordClock(elapsed)}`);
  }, 250);
  recordLimitTimer = setTimeout(() => { void stopRecording(); }, RECORD_LIMIT_MS);
}

function speechErrorText(code) {
  if (code === "not-allowed" || code === "service-not-allowed") return MIC_PERMISSION;
  if (code === "no-speech" || code === "audio-capture") return "No audio captured.";
  if (!code) return VOICE_UNAVAILABLE;
  return `Voice input failed (${code}). ${VOICE_UNAVAILABLE}`;
}

function stopSpeech() {
  voiceMode = "";
  setMicLive(false);
  if (!speechRec) return;
  try { speechRec.abort(); } catch { /* already finished */ }
  speechRec = null;
}

function startSpeechFallback() {
  if (!SpeechApi) {
    showVoiceMessage(VOICE_UNAVAILABLE);
    return;
  }
  const rec = new SpeechApi();
  rec.lang = "en-US";
  rec.interimResults = true;
  rec.continuous = false;
  const base = notesEl.value || "";
  rec.onresult = (event) => {
    let finalText = "";
    let interim = "";
    for (let i = 0; i < event.results.length; i++) {
      const text = event.results[i][0] ? event.results[i][0].transcript : "";
      if (event.results[i].isFinal) finalText += text;
      else interim += text;
    }
    const spoken = `${finalText}${interim}`.replace(/\s+/g, " ").trim();
    const prefix = base.trim();
    notesEl.value = [prefix, spoken].filter(Boolean).join(" ");
    if (spoken) state.noteSource = "voice";
  };
  rec.onerror = (event) => {
    showVoiceMessage(speechErrorText(event && event.error));
    voiceMode = "";
    setMicLive(false);
  };
  rec.onend = () => {
    if (voiceMode === "speech") {
      voiceMode = "";
      setMicLive(false);
    }
  };
  speechRec = rec;
  voiceMode = "speech";
  try {
    rec.start();
    setMicLive(true);
    showVoiceMessage("Listening… tap to stop.");
  } catch (error) {
    speechRec = null;
    voiceMode = "";
    showVoiceMessage(speechErrorText(error && error.name));
  }
}

function startVoice() {
  if (canRecord()) {
    void startRecording();
    return;
  }
  startSpeechFallback();
}

$("btn-mic-notes").addEventListener("click", () => {
  if (voiceMode) void stopVoice();
  else startVoice();
});
$("btn-mic").addEventListener("click", () => {
  if (voiceMode) {
    void stopVoice();
    return;
  }
  openSheet("note");
  startVoice();
});

function optionLabel(video) {
  const when = String(video.uploaded_at || "").replace("T", " ").replace(/:\d{2}(?:[+-]\d{2}:\d{2}|Z)$/, "");
  const size = video.size < 1024 * 1024 ? `${(video.size / 1024).toFixed(1)} KB` : `${(video.size / (1024 * 1024)).toFixed(1)} MB`;
  return `${video.name} · ${size} · ${when}`;
}

function renderMenu() {
  const list = $("video-list");
  if (!state.videos.length) {
    list.innerHTML = '<p class="hint">No videos yet.</p>';
    return;
  }
  list.innerHTML = state.videos.map((video) => {
    const current = state.current && state.current.path === video.path ? " current" : "";
    return `<button type="button" class="clip${current}" data-path="${escapeHtml(video.path)}">${escapeHtml(optionLabel(video))}</button>`;
  }).join("");
}

function loadVideo(item) {
  void stopVoice({ discard: true });
  state.current = item;
  state.drawing = [];
  state.region = null;
  state.draft = null;
  state.instructions = [];
  state.duration = 0;
  state.frames = 1;
  state.fps = 30;
  thumbToken += 1;
  $("empty-video").hidden = true;
  const src = new URL(item.url, window.location.href);
  const cross = src.origin !== window.location.origin;
  if (cross) {
    videoEl.crossOrigin = "anonymous";
    thumbVideo.crossOrigin = "anonymous";
  } else {
    videoEl.removeAttribute("crossorigin");
    thumbVideo.removeAttribute("crossorigin");
  }
  videoEl.src = src.href;
  videoEl.load();
  const qs = `?video=${encodeURIComponent(item.name)}`;
  if (window.location.search !== qs) history.replaceState(null, "", qs);
  fetch(`/api/meta?video=${encodeURIComponent(item.name)}`)
    .then((res) => res.json())
    .then((meta) => {
      if (!state.current || state.current.path !== item.path) return;
      state.fps = meta && meta.fps ? meta.fps : 30;
      if (meta && meta.duration) state.duration = meta.duration;
      state.frames = meta && meta.nb_frames ? meta.nb_frames : Math.max(1, Math.round((state.duration || 0) * state.fps));
      updateReadout();
      buildFilmstrip();
    })
    .catch(() => { state.fps = 30; updateReadout(); });
  loadInstructions();
  setRegionStatus();
  redraw();
  renderMenu();
  clipMenu.hidden = true;
}

async function loadVideoList(preferred) {
  try {
    const res = await fetch("/api/videos");
    const data = await readResponse(res);
    if (!res.ok) {
      $("empty-video").hidden = false;
      $("empty-video").textContent = (data && data.error) || "Could not load the video list.";
      return;
    }
    state.videos = (data && data.videos) || [];
    renderMenu();
    if (!state.videos.length) {
      $("empty-video").hidden = false;
      state.current = null;
      return;
    }
    const wanted = preferred || new URLSearchParams(window.location.search).get("video") || "";
    const match = wanted
      ? state.videos.find((video) => video.path === wanted || video.name === wanted)
      : state.videos[0];
    loadVideo(match || state.videos[0]);
  } catch {
    $("empty-video").hidden = false;
    $("empty-video").textContent = "Could not load the video list.";
  }
}

$("video-list").addEventListener("click", (ev) => {
  const btn = ev.target.closest("[data-path]");
  if (!btn) return;
  const item = state.videos.find((video) => video.path === btn.getAttribute("data-path"));
  if (item) loadVideo(item);
});
$("menu-close").addEventListener("click", () => { clipMenu.hidden = true; });

const uploadInput = $("upload");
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
  const status = $("upload-status");
  if (!filename) { status.textContent = "Upload an mp4, mov, m4v, or webm."; return; }
  if (state.passcodeRequired && !state.authorized) { openPasscode(); return; }
  status.textContent = "Starting upload…";
  uploadInput.disabled = true;
  try {
    await uploadVideoFile({
      file,
      filename,
      contentType: contentTypeForName(filename),
      handleUploadUrl: new URL("/api/upload", window.location.href).href,
      headers: authHeaders(),
      onProgress(progress) { status.textContent = `Uploading ${filename}… ${Math.round(progress.percentage)}%`; },
    });
    status.textContent = `Uploaded ${filename}.`;
    await loadVideoList(filename);
  } catch (error) {
    if (needsPasscode(error && error.body, error && error.status)) {
      status.textContent = "Enter the editor passcode, then upload again.";
      return;
    }
    status.textContent = (error && error.message) || "Upload failed.";
  } finally {
    uploadInput.disabled = false;
  }
});

function updateLock() {
  $("btn-unlock").hidden = !state.passcodeRequired || state.authorized;
  $("btn-lock").hidden = !state.passcodeRequired || !state.authorized;
}
function openPasscode() {
  $("passcode-error").textContent = "";
  $("passcode-dialog").hidden = false;
  $("passcode-input").focus();
}
$("btn-unlock").addEventListener("click", openPasscode);
$("btn-lock").addEventListener("click", () => {
  localStorage.removeItem(PASSCODE_KEY);
  state.authorized = false;
  updateLock();
});
$("passcode-cancel").addEventListener("click", () => { $("passcode-dialog").hidden = true; });
$("passcode-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const code = $("passcode-input").value;
  try {
    const res = await fetch("/api/auth", { headers: { "X-Editor-Passcode": code } });
    const data = await readResponse(res);
    if (!data || !data.authorized) {
      $("passcode-error").textContent = "That passcode is not right.";
      return;
    }
    localStorage.setItem(PASSCODE_KEY, code);
    state.passcodeRequired = Boolean(data.required);
    state.authorized = true;
    $("passcode-input").value = "";
    $("passcode-dialog").hidden = true;
    updateLock();
  } catch {
    $("passcode-error").textContent = "Could not check the passcode.";
  }
});

const preset = $("p-preset");
preset.innerHTML = '<option value="">Select a preset…</option>' + COLOR_GRADE_PRESETS.map((name) => `<option value="${name}">${COLOR_GRADE_LABELS[name]}</option>`).join("");
renderTrim();
setRegionStatus();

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
