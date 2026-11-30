export const COLOR_GRADE_PRESETS = [
  "exposure_up",
  "exposure_down",
  "contrast_up",
  "contrast_down",
  "saturation_up",
  "saturation_down",
  "warmer",
  "cooler",
  "shadows_lift",
  "shadows_crush",
  "highlights_recover",
  "highlights_roll_off",
  "fade",
  "sharpen",
  "soften",
  "teal_orange",
  "black_and_white",
  "dial_pop",
];

export const COLOR_GRADE_LABELS = {
  exposure_up: "Exposure up",
  exposure_down: "Exposure down",
  contrast_up: "Contrast up",
  contrast_down: "Contrast down",
  saturation_up: "Saturation up",
  saturation_down: "Saturation down",
  warmer: "Warmer",
  cooler: "Cooler",
  shadows_lift: "Lift shadows",
  shadows_crush: "Crush shadows",
  highlights_recover: "Recover highlights",
  highlights_roll_off: "Roll off highlights",
  fade: "Fade",
  sharpen: "Sharpen",
  soften: "Soften",
  teal_orange: "Teal and orange",
  black_and_white: "Black and white",
  dial_pop: "Dial pop",
};

export const ACTIONS = {
  cut: ["end_frame", "end_timestamp_sec"],
  zoom: ["factor", "duration_sec"],
  caption: ["text", "duration_sec"],
  color_grade: ["preset"],
  speed_change: ["factor", "end_frame", "end_timestamp_sec"],
  trim: ["in_frame", "out_frame", "in_timestamp_sec", "out_timestamp_sec"],
};

export const NOTES_MAX_LENGTH = 2000;

export function cleanNotes(value) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, NOTES_MAX_LENGTH);
}

export const REGION_TYPES = ["point", "box", "circle", "arrow", "freehand"];

const THUMB_PREFIX = "data:image/png;base64,";

export function isNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function isWhole(value) {
  return isNumber(value) && Math.floor(value) === value;
}

function dedupe(items) {
  const out = [];
  for (const item of items) {
    if (!out.includes(item)) out.push(item);
  }
  return out;
}

export function safeBasename(name) {
  if (typeof name !== "string") return "";
  const base = name.replace(/\0/g, "").split(/[/\\]/).pop() || "";
  if (!base || base === "." || base === "..") return "";
  return base;
}

export function missingRegionFields(region) {
  const missing = [];
  if (!region || typeof region !== "object" || Array.isArray(region)) return ["region"];
  const rtype = region.type;
  if (!REGION_TYPES.includes(rtype)) return ["region.type"];

  function need(...keys) {
    for (const key of keys) {
      if (!isNumber(region[key])) missing.push(`region.${key}`);
    }
  }

  if (rtype === "point") {
    need("x", "y");
  } else if (rtype === "box") {
    need("x", "y", "w", "h");
    if (isNumber(region.w) && region.w <= 0) missing.push("region.w");
    if (isNumber(region.h) && region.h <= 0) missing.push("region.h");
  } else if (rtype === "circle") {
    need("cx", "cy", "rx", "ry");
    if (isNumber(region.rx) && region.rx <= 0) missing.push("region.rx");
    if (isNumber(region.ry) && region.ry <= 0) missing.push("region.ry");
  } else if (rtype === "arrow") {
    need("x1", "y1", "x2", "y2");
  } else if (rtype === "freehand") {
    const points = region.points;
    if (!Array.isArray(points) || points.length < 2) {
      missing.push("region.points");
    } else {
      for (let i = 0; i < points.length; i++) {
        const pt = points[i];
        if (!pt || typeof pt !== "object" || Array.isArray(pt) || !isNumber(pt.x) || !isNumber(pt.y)) {
          missing.push(`region.points[${i}]`);
          break;
        }
      }
    }
  }
  return missing;
}

export function validateInstruction(body) {
  const missing = [];
  const cleaned = {};
  const source = body && typeof body === "object" && !Array.isArray(body) ? body : {};

  const video = source.video;
  const basename = safeBasename(video);
  if (typeof video !== "string" || !basename) missing.push("video");
  else cleaned.video = basename;

  if (typeof source.video_path === "string" && source.video_path) {
    cleaned.video_path = source.video_path;
  }

  const frame = source.frame;
  if (isWhole(frame) && frame >= 0) cleaned.frame = frame;
  else missing.push("frame");

  const ts = source.timestamp_sec;
  if (isNumber(ts) && ts >= 0) cleaned.timestamp_sec = Math.round(ts * 1000) / 1000;
  else missing.push("timestamp_sec");

  const notes = cleanNotes(source.notes);
  if (notes) cleaned.notes = notes;

  const rawSource = source.source;
  if (rawSource == null || rawSource === "") {
    /* omitted */
  } else if (rawSource === "voice" && notes) {
    cleaned.source = "voice";
  } else if (rawSource !== "voice") {
    missing.push("source");
  }

  const rawAction = source.action;
  const notesOnly = Boolean(notes) && (!rawAction || rawAction === "note");
  const action = notesOnly ? "note" : rawAction;
  if (notesOnly) cleaned.action = "note";
  else if (rawAction === "note") missing.push("notes");
  else if (!Object.prototype.hasOwnProperty.call(ACTIONS, action)) missing.push("action");
  else cleaned.action = action;

  const params = source.params;
  const cleanedParams = {};
  const temporalOnly = notesOnly || action === "trim";
  if (notesOnly) {
    cleaned.params = {};
  } else if (action === "trim") {
    if (!params || typeof params !== "object" || Array.isArray(params)) {
      missing.push("params.in_frame", "params.out_frame", "params.in_timestamp_sec", "params.out_timestamp_sec");
    } else {
      const inFrame = params.in_frame;
      const outFrame = params.out_frame;
      const inTime = params.in_timestamp_sec;
      const outTime = params.out_timestamp_sec;
      if (isWhole(inFrame) && inFrame >= 0) cleanedParams.in_frame = inFrame;
      else missing.push("params.in_frame");
      if (isWhole(outFrame) && outFrame >= 0) cleanedParams.out_frame = outFrame;
      else missing.push("params.out_frame");
      if (isNumber(inTime) && inTime >= 0) cleanedParams.in_timestamp_sec = Math.round(inTime * 1000) / 1000;
      else missing.push("params.in_timestamp_sec");
      if (isNumber(outTime) && outTime >= 0) cleanedParams.out_timestamp_sec = Math.round(outTime * 1000) / 1000;
      else missing.push("params.out_timestamp_sec");
      if (
        Object.prototype.hasOwnProperty.call(cleanedParams, "in_frame") &&
        Object.prototype.hasOwnProperty.call(cleanedParams, "out_frame") &&
        cleanedParams.out_frame <= cleanedParams.in_frame
      ) {
        missing.push("params.out_frame");
      }
      if (
        Object.prototype.hasOwnProperty.call(cleanedParams, "in_timestamp_sec") &&
        Object.prototype.hasOwnProperty.call(cleanedParams, "out_timestamp_sec") &&
        cleanedParams.out_timestamp_sec <= cleanedParams.in_timestamp_sec
      ) {
        missing.push("params.out_timestamp_sec");
      }
    }
    cleaned.params = cleanedParams;
  } else if (!params || typeof params !== "object" || Array.isArray(params)) {
    if (Object.prototype.hasOwnProperty.call(ACTIONS, action)) {
      for (const key of ACTIONS[action]) missing.push(`params.${key}`);
    } else missing.push("params");
  } else if (Object.prototype.hasOwnProperty.call(ACTIONS, action)) {
    const required = ACTIONS[action];
    if (required.includes("end_frame")) {
      const ef = params.end_frame;
      if (isWhole(ef) && ef >= 0) cleanedParams.end_frame = ef;
      else missing.push("params.end_frame");
    }
    if (required.includes("end_timestamp_sec")) {
      const et = params.end_timestamp_sec;
      if (isNumber(et) && et >= 0) cleanedParams.end_timestamp_sec = Math.round(et * 1000) / 1000;
      else missing.push("params.end_timestamp_sec");
    }
    if (required.includes("factor")) {
      const fac = params.factor;
      if (isNumber(fac) && fac > 0) cleanedParams.factor = fac;
      else missing.push("params.factor");
    }
    if (required.includes("duration_sec")) {
      const dur = params.duration_sec;
      if (isNumber(dur) && dur > 0) cleanedParams.duration_sec = dur;
      else missing.push("params.duration_sec");
    }
    if (required.includes("text")) {
      const text = params.text;
      if (typeof text === "string" && text.trim()) cleanedParams.text = text.trim();
      else missing.push("params.text");
    }
    if (required.includes("preset")) {
      const preset = params.preset;
      if (COLOR_GRADE_PRESETS.includes(preset)) cleanedParams.preset = preset;
      else missing.push("params.preset");
    }
    if (
      Object.prototype.hasOwnProperty.call(cleanedParams, "end_frame") &&
      Object.prototype.hasOwnProperty.call(cleaned, "frame") &&
      cleanedParams.end_frame <= cleaned.frame
    ) {
      missing.push("params.end_frame");
    }
    if (
      Object.prototype.hasOwnProperty.call(cleanedParams, "end_timestamp_sec") &&
      Object.prototype.hasOwnProperty.call(cleaned, "timestamp_sec") &&
      cleanedParams.end_timestamp_sec <= cleaned.timestamp_sec
    ) {
      missing.push("params.end_timestamp_sec");
    }
    cleaned.params = cleanedParams;
  } else {
    cleaned.params = {};
  }

  if (temporalOnly) {
    if (source.region != null && source.region !== "") {
      const regionMissing = missingRegionFields(source.region);
      missing.push(...regionMissing);
      if (regionMissing.length === 0) cleaned.region = source.region;
    }
  } else {
    const regionMissing = missingRegionFields(source.region);
    missing.push(...regionMissing);
    if (regionMissing.length === 0) cleaned.region = source.region;
  }

  const drawing = source.drawing;
  if (temporalOnly && (drawing == null || drawing === "")) {
    cleaned.drawing = [];
  } else if (!Array.isArray(drawing)) missing.push("drawing");
  else {
    const cleanDrawing = [];
    drawing.forEach((shape, i) => {
      const errs = missingRegionFields(shape);
      if (errs.length) missing.push(`drawing[${i}]`);
      else {
        const item = { ...shape };
        if (typeof shape.color === "string") item.color = shape.color;
        if (isNumber(shape.stroke_width)) item.stroke_width = shape.stroke_width;
        cleanDrawing.push(item);
      }
    });
    cleaned.drawing = cleanDrawing;
  }

  return { missing: dedupe(missing), cleaned };
}

export function validateThumbnail(dataUrl) {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith(THUMB_PREFIX)) return false;
  const b64 = dataUrl.slice(THUMB_PREFIX.length);
  if (!b64 || b64.length > 2_800_000) return false;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return false;
  const bytes = Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);
  if (bytes <= 0 || bytes > 2_000_000) return false;
  return true;
}
