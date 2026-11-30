import assert from "node:assert/strict";
import test from "node:test";
import { formatIso } from "../lib/time.js";
import { decodeThumbnail } from "../lib/thumbnail.js";
import { validateInstruction, validateThumbnail } from "../lib/validate.js";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function base(overrides = {}) {
  return {
    video: "clip.mp4",
    video_path: "videos/clip.mp4",
    frame: 10,
    timestamp_sec: 0.417,
    action: "caption",
    params: { text: "  hello  ", duration_sec: 1.5 },
    region: { type: "point", x: 0.2, y: 0.3, color: "#ff3b30" },
    drawing: [{ type: "point", x: 0.2, y: 0.3, color: "#ff3b30", stroke_width: 0.006 }],
    thumbnail_data_url: `data:image/png;base64,${PNG}`,
    ...overrides,
  };
}

test("accepts a complete caption and trims text without adding fields", () => {
  const { missing, cleaned } = validateInstruction(base());
  assert.deepEqual(missing, []);
  assert.equal(cleaned.params.text, "hello");
  assert.equal(cleaned.params.duration_sec, 1.5);
  assert.deepEqual(Object.keys(cleaned.params).sort(), ["duration_sec", "text"]);
  assert.equal(cleaned.frame, 10);
  assert.equal(cleaned.timestamp_sec, 0.417);
  assert.equal(validateThumbnail(base().thumbnail_data_url), true);
  assert.ok(decodeThumbnail(base().thumbnail_data_url));
});

test("lists every missing field and does not invent defaults", () => {
  const { missing, cleaned } = validateInstruction({
    video: "",
    action: "zoom",
    params: {},
    region: null,
    drawing: "nope",
  });
  assert.ok(missing.includes("video"));
  assert.ok(missing.includes("frame"));
  assert.ok(missing.includes("timestamp_sec"));
  assert.ok(missing.includes("params.factor"));
  assert.ok(missing.includes("params.duration_sec"));
  assert.ok(missing.includes("region"));
  assert.ok(missing.includes("drawing"));
  assert.equal(cleaned.params.factor, undefined);
  assert.equal(cleaned.params.duration_sec, undefined);
  assert.equal(cleaned.params.preset, undefined);
});

test("rejects a zero factor, a bad preset, and an end that is not after the start", () => {
  const speed = validateInstruction(base({
    action: "speed_change",
    params: { factor: 0, end_frame: 10, end_timestamp_sec: 0.417 },
  }));
  assert.ok(speed.missing.includes("params.factor"));
  assert.ok(speed.missing.includes("params.end_frame"));
  assert.ok(speed.missing.includes("params.end_timestamp_sec"));

  const grade = validateInstruction(base({
    action: "color_grade",
    params: { preset: "cinematic" },
  }));
  assert.deepEqual(grade.missing, ["params.preset"]);
  assert.equal(grade.cleaned.params.preset, undefined);
});

test("checks region geometry and does not treat booleans as numbers", () => {
  const box = validateInstruction(base({
    region: { type: "box", x: 0, y: 0, w: 0, h: true },
    drawing: [{ type: "box", x: 0, y: 0, w: 0, h: 0.2 }],
  }));
  assert.ok(box.missing.includes("region.w"));
  assert.ok(box.missing.includes("region.h"));
  assert.ok(box.missing.includes("drawing[0]"));

  const hand = validateInstruction(base({
    region: { type: "freehand", points: [{ x: 0.1, y: 0.2 }] },
    drawing: [],
  }));
  assert.ok(hand.missing.includes("region.points"));

  const frame = validateInstruction(base({ frame: true, timestamp_sec: false }));
  assert.ok(frame.missing.includes("frame"));
  assert.ok(frame.missing.includes("timestamp_sec"));
});

test("created_at format uses an America/New_York offset", () => {
  const stamp = formatIso(new Date("2026-11-30T15:04:05Z"));
  assert.match(stamp, /^2026-11-30T\d{2}:\d{2}:\d{2}-0[45]:00$/);
  assert.equal(stamp.includes("T24"), false);
});

test("thumbnail checks reject non-png payloads", () => {
  assert.equal(validateThumbnail("data:image/jpeg;base64,aaaa"), false);
  assert.equal(validateThumbnail(""), false);
  assert.equal(decodeThumbnail("data:image/png;base64,AAAA"), null);
});

test("notes are optional, trimmed, and capped at 2000 characters", () => {
  const none = validateInstruction(base());
  assert.deepEqual(none.missing, []);
  assert.equal(Object.prototype.hasOwnProperty.call(none.cleaned, "notes"), false);

  const blank = validateInstruction(base({ notes: "   " }));
  assert.deepEqual(blank.missing, []);
  assert.equal(Object.prototype.hasOwnProperty.call(blank.cleaned, "notes"), false);

  const trimmed = validateInstruction(base({ notes: "  Hold this beat  " }));
  assert.deepEqual(trimmed.missing, []);
  assert.equal(trimmed.cleaned.notes, "Hold this beat");

  const long = "x".repeat(2500);
  const capped = validateInstruction(base({ notes: `  ${long}  ` }));
  assert.deepEqual(capped.missing, []);
  assert.equal(capped.cleaned.notes.length, 2000);
  assert.equal(capped.cleaned.notes, "x".repeat(2000));
});

test("a notes-only instruction does not need an action or region", () => {
  const { missing, cleaned } = validateInstruction({
    video: "clip.mp4",
    frame: 10,
    timestamp_sec: 0.417,
    notes: "  Just tell Spielberg this  ",
  });
  assert.deepEqual(missing, []);
  assert.equal(cleaned.action, "note");
  assert.equal(cleaned.notes, "Just tell Spielberg this");
  assert.deepEqual(cleaned.params, {});
  assert.deepEqual(cleaned.drawing, []);
  assert.equal(Object.prototype.hasOwnProperty.call(cleaned, "region"), false);

  const explicit = validateInstruction(base({
    action: "note",
    params: {},
    region: null,
    drawing: [],
    notes: "Typed note",
  }));
  assert.deepEqual(explicit.missing, []);
  assert.equal(explicit.cleaned.action, "note");
  assert.equal(explicit.cleaned.notes, "Typed note");

  const emptyNote = validateInstruction(base({
    action: "note",
    params: {},
    region: null,
    drawing: [],
    notes: "  ",
  }));
  assert.ok(emptyNote.missing.includes("notes"));

  const stillNeedsAction = validateInstruction(base({
    action: "cut",
    params: {},
    region: null,
    notes: "Please cut this",
  }));
  assert.ok(stillNeedsAction.missing.includes("params.end_frame"));
  assert.ok(stillNeedsAction.missing.includes("params.end_timestamp_sec"));
  assert.ok(stillNeedsAction.missing.includes("region"));
  assert.equal(stillNeedsAction.cleaned.notes, "Please cut this");
});

test("trim needs an in and out and does not require a region", () => {
  const missingTrim = validateInstruction({
    video: "clip.mp4",
    frame: 4,
    timestamp_sec: 0.167,
    action: "trim",
    params: { in_frame: 4 },
    region: null,
    drawing: [],
  });
  assert.ok(missingTrim.missing.includes("params.out_frame"));
  assert.ok(missingTrim.missing.includes("params.in_timestamp_sec"));
  assert.ok(missingTrim.missing.includes("params.out_timestamp_sec"));
  assert.equal(missingTrim.missing.includes("region"), false);
  assert.equal(missingTrim.cleaned.params.in_frame, 4);
  assert.equal(Object.prototype.hasOwnProperty.call(missingTrim.cleaned.params, "out_frame"), false);

  const backwards = validateInstruction({
    video: "clip.mp4",
    frame: 8,
    timestamp_sec: 0.3,
    action: "trim",
    params: { in_frame: 8, in_timestamp_sec: 0.3, out_frame: 8, out_timestamp_sec: 0.3 },
    drawing: [],
  });
  assert.ok(backwards.missing.includes("params.out_frame"));
  assert.ok(backwards.missing.includes("params.out_timestamp_sec"));

  const ok = validateInstruction({
    video: "clip.mp4",
    frame: 2,
    timestamp_sec: 0.083,
    action: "trim",
    params: { in_frame: 2, in_timestamp_sec: 0.083, out_frame: 10, out_timestamp_sec: 0.417 },
    notes: "  keep the middle  ",
    drawing: [],
  });
  assert.deepEqual(ok.missing, []);
  assert.equal(ok.cleaned.action, "trim");
  assert.equal(ok.cleaned.params.out_frame, 10);
  assert.equal(ok.cleaned.notes, "keep the middle");
  assert.equal(Object.prototype.hasOwnProperty.call(ok.cleaned, "region"), false);
  assert.deepEqual(ok.cleaned.drawing, []);
});

test("source voice is optional and only accepted with notes", () => {
  const typed = validateInstruction(base());
  assert.equal(Object.prototype.hasOwnProperty.call(typed.cleaned, "source"), false);

  const voice = validateInstruction(base({ notes: " Hold this ", source: "voice" }));
  assert.deepEqual(voice.missing, []);
  assert.equal(voice.cleaned.source, "voice");
  assert.equal(voice.cleaned.notes, "Hold this");

  const voiceWithoutNotes = validateInstruction(base({ source: "voice" }));
  assert.equal(voiceWithoutNotes.missing.includes("source"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(voiceWithoutNotes.cleaned, "source"), false);

  const bad = validateInstruction(base({ notes: "hello", source: "typed" }));
  assert.ok(bad.missing.includes("source"));
});
