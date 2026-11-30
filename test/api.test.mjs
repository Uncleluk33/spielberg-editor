import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { uploadVideoFile } from "../lib/blob-upload.js";
import { startServer } from "../scripts/dev-server.mjs";

const exec = promisify(execFile);
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function payload(overrides = {}) {
  return {
    video: "sample.mp4",
    video_path: "videos/sample.mp4",
    frame: 3,
    timestamp_sec: 0.125,
    action: "caption",
    params: { text: "Hold", duration_sec: 1.25 },
    region: { type: "point", x: 0.4, y: 0.6 },
    drawing: [{ type: "point", x: 0.4, y: 0.6, color: "#ff3b30", stroke_width: 0.006 }],
    thumbnail_data_url: `data:image/png;base64,${PNG}`,
    ...overrides,
  };
}

async function jsonRequest(url, options = {}) {
  const res = await fetch(url, options);
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data };
}

test("local server stores videos, validates instructions, and serves byte ranges", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "frame-review-api-"));
  const previousPass = process.env.EDITOR_PASSCODE;
  const previousToken = process.env.BLOB_READ_WRITE_TOKEN;
  delete process.env.EDITOR_PASSCODE;
  delete process.env.BLOB_READ_WRITE_TOKEN;
  const server = await startServer({ localDir: dir });
  t.after(async () => {
    if (previousPass === undefined) delete process.env.EDITOR_PASSCODE;
    else process.env.EDITOR_PASSCODE = previousPass;
    if (previousToken === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
    else process.env.BLOB_READ_WRITE_TOKEN = previousToken;
    await server.close();
    await rm(dir, { recursive: true, force: true });
  });

  const videoPath = path.join(dir, "sample.mp4");
  await exec("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=24:duration=1",
    "-pix_fmt", "yuv420p", "-movflags", "+faststart", videoPath,
  ], { timeout: 20000 });
  const file = await readFile(videoPath);

  const empty = await jsonRequest(`${server.url}/api/videos`);
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.data.videos, []);

  const page = await fetch(`${server.url}/`);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, /manifest.webmanifest/);
  assert.equal(html.includes("serviceWorker"), false);
  assert.equal(html.includes("service-worker"), false);

  await uploadVideoFile({
    file,
    filename: "sample.mp4",
    contentType: "video/mp4",
    handleUploadUrl: `${server.url}/api/upload`,
  });

  const listed = await jsonRequest(`${server.url}/api/videos`);
  assert.equal(listed.data.videos.length, 1);
  assert.equal(listed.data.videos[0].name, "sample.mp4");
  assert.equal(listed.data.videos[0].path, "videos/sample.mp4");

  const meta = await jsonRequest(`${server.url}/api/meta?video=sample.mp4`);
  assert.equal(meta.status, 200);
  assert.ok(Math.abs(meta.data.fps - 24) < 0.01, `fps ${meta.data.fps}`);
  assert.equal(meta.data.width, 320);
  assert.equal(meta.data.height, 240);

  const ranged = await fetch(`${server.url}/api/file?path=${encodeURIComponent("videos/sample.mp4")}`, {
    headers: { Range: "bytes=0-15" },
  });
  assert.equal(ranged.status, 206);
  assert.match(ranged.headers.get("content-range") || "", /^bytes 0-15\//);
  assert.equal(ranged.headers.get("accept-ranges"), "bytes");
  const head = Buffer.from(await ranged.arrayBuffer());
  assert.equal(head.length, 16);
  assert.equal(head.subarray(4, 8).toString("latin1"), "ftyp");

  const bad = await jsonRequest(`${server.url}/api/instructions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload({ action: "cut", params: {}, region: null, thumbnail_data_url: "" })),
  });
  assert.equal(bad.status, 400);
  for (const key of ["params.end_frame", "params.end_timestamp_sec", "region", "thumbnail"]) {
    assert.ok(bad.data.missing.includes(key), key);
  }
  assert.equal(bad.data.instruction, undefined);
  const stillEmpty = await jsonRequest(`${server.url}/api/instructions?video=sample.mp4`);
  assert.deepEqual(stillEmpty.data.instructions, []);

  const badTrim = await jsonRequest(`${server.url}/api/instructions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload({
      action: "trim",
      params: { in_frame: 1, in_timestamp_sec: 0.042 },
      region: null,
      drawing: [],
    })),
  });
  assert.equal(badTrim.status, 400);
  assert.ok(badTrim.data.missing.includes("params.out_frame"));
  assert.equal(badTrim.data.missing.includes("region"), false);

  const trim = await jsonRequest(`${server.url}/api/instructions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload({
      action: "trim",
      frame: 1,
      timestamp_sec: 0.042,
      params: { in_frame: 1, in_timestamp_sec: 0.042, out_frame: 12, out_timestamp_sec: 0.5 },
      region: null,
      drawing: [],
      notes: "Trim the open",
    })),
  });
  assert.equal(trim.status, 201);
  assert.equal(trim.data.instruction.action, "trim");
  assert.equal(trim.data.instruction.params.out_frame, 12);
  assert.equal(trim.data.instruction.region, undefined);
  await jsonRequest(
    `${server.url}/api/instructions?video=sample.mp4&id=${trim.data.instruction.id}`,
    { method: "DELETE" },
  );

  const voiceNote = await jsonRequest(`${server.url}/api/instructions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload({
      action: "note",
      params: {},
      region: null,
      drawing: [],
      notes: "Spoken line",
      source: "voice",
    })),
  });
  assert.equal(voiceNote.status, 201);
  assert.equal(voiceNote.data.instruction.action, "note");
  assert.equal(voiceNote.data.instruction.source, "voice");
  await jsonRequest(
    `${server.url}/api/instructions?video=sample.mp4&id=${voiceNote.data.instruction.id}`,
    { method: "DELETE" },
  );

  const noteOnly = await jsonRequest(`${server.url}/api/instructions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload({
      action: "",
      params: {},
      region: null,
      drawing: [],
      notes: "  Hold the close-up  ",
    })),
  });
  assert.equal(noteOnly.status, 201);
  assert.equal(noteOnly.data.instruction.action, "note");
  assert.equal(noteOnly.data.instruction.notes, "Hold the close-up");
  const listedNotes = await jsonRequest(`${server.url}/api/instructions?video=sample.mp4`);
  assert.equal(listedNotes.data.instructions.length, 1);
  assert.equal(listedNotes.data.instructions[0].notes, "Hold the close-up");
  const deletedNote = await jsonRequest(
    `${server.url}/api/instructions?video=sample.mp4&id=${noteOnly.data.instruction.id}`,
    { method: "DELETE" },
  );
  assert.equal(deletedNote.status, 200);

  const saved = await jsonRequest(`${server.url}/api/instructions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload()),
  });
  assert.equal(saved.status, 201);
  assert.equal(saved.data.instruction.action, "caption");
  assert.equal(saved.data.instruction.params.text, "Hold");
  assert.equal(saved.data.instruction.params.duration_sec, 1.25);
  assert.deepEqual(Object.keys(saved.data.instruction.params).sort(), ["duration_sec", "text"]);
  assert.match(saved.data.instruction.created_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
  assert.match(saved.data.instruction.thumbnail_path, /^thumbs\/sample\.mp4_[0-9a-f]+\.png$/);
  const thumbStat = await stat(path.join(dir, saved.data.instruction.thumbnail_path));
  assert.ok(thumbStat.size > 8);

  const got = await jsonRequest(`${server.url}/api/instructions?video=sample.mp4`);
  assert.equal(got.data.instructions.length, 1);

  const removed = await jsonRequest(
    `${server.url}/api/instructions?video=sample.mp4&id=${saved.data.instruction.id}`,
    { method: "DELETE" },
  );
  assert.equal(removed.status, 200);
  const after = await jsonRequest(`${server.url}/api/instructions?video=sample.mp4`);
  assert.deepEqual(after.data.instructions, []);
  await assert.rejects(stat(path.join(dir, saved.data.instruction.thumbnail_path)));

  await jsonRequest(`${server.url}/api/instructions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload({ params: { text: "Again", duration_sec: 2 }, notes: "Make the dial pop." })),
  });

  const notReady = await jsonRequest(`${server.url}/api/ready?video=sample.mp4`);
  assert.equal(notReady.status, 200);
  assert.equal(notReady.data.ready, null);
  const marked = await jsonRequest(`${server.url}/api/ready?video=sample.mp4`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(marked.status, 200);
  assert.equal(marked.data.ready.video, "sample.mp4");
  assert.equal(marked.data.ready.instruction_count, 1);
  assert.match(marked.data.ready.sent_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
  assert.equal(marked.data.notified, false);
  assert.equal(marked.data.notify_error, undefined);

  const notifyUrl = "https://notify.test/hook";
  const notifySecret = "test-signing-secret";
  process.env.SPIELBERG_NOTIFY_URL = notifyUrl;
  process.env.SPIELBERG_NOTIFY_SIGNING_SECRET = notifySecret;
  const realFetch = globalThis.fetch;
  const notifyCalls = [];
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input && input.url;
    if (url === notifyUrl) {
      notifyCalls.push({ body: init.body, headers: init.headers });
      return new Response("ok", { status: 200 });
    }
    return realFetch(input, init);
  };
  try {
    const notified = await jsonRequest(`${server.url}/api/ready?video=sample.mp4`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(notified.status, 200);
    assert.equal(notified.data.notified, true);
    assert.equal(notifyCalls.length, 1);
    const raw = notifyCalls[0].body;
    const signature = notifyCalls[0].headers["X-Spielberg-Signature"];
    const match = /^t=(\d+),v1=([0-9a-f]+)$/.exec(signature || "");
    assert.ok(match, signature);
    const expected = createHmac("sha256", notifySecret).update(`${match[1]}.${raw}`).digest("hex");
    assert.equal(match[2], expected);
    const sent = JSON.parse(raw);
    assert.equal(sent.event, "clip_ready");
    assert.equal(sent.video, "sample.mp4");
    assert.equal(sent.video_path, "videos/sample.mp4");
    assert.equal(sent.instruction_count, 1);
    assert.equal(sent.instructions[0].notes, "Make the dial pop.");
    assert.equal(sent.instructions[0].thumbnail_data_url, undefined);
    notifyCalls.length = 0;
    globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input && input.url;
      if (url === notifyUrl) return new Response("nope", { status: 502 });
      return realFetch(input, init);
    };
    const failedNotify = await jsonRequest(`${server.url}/api/ready?video=sample.mp4`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(failedNotify.status, 200);
    assert.equal(failedNotify.data.notified, false);
    assert.equal(failedNotify.data.notify_error, "notify failed (502)");
    assert.ok(failedNotify.data.ready.sent_at);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.SPIELBERG_NOTIFY_URL;
    delete process.env.SPIELBERG_NOTIFY_SIGNING_SECRET;
  }

  globalThis.__spielbergTranscribe = async (audio, mediaType) => {
    assert.ok(audio.byteLength > 0);
    assert.equal(mediaType, "audio/mp4");
    return "hello from the mic";
  };
  try {
    const emptyAudio = await jsonRequest(`${server.url}/api/transcribe`, {
      method: "POST",
      headers: { "content-type": "audio/mp4", "content-length": "0" },
      body: new Uint8Array(),
    });
    assert.equal(emptyAudio.status, 400);
    assert.equal(emptyAudio.data.error, "No audio captured.");
    const transcribed = await jsonRequest(`${server.url}/api/transcribe`, {
      method: "POST",
      headers: { "content-type": "audio/mp4" },
      body: Uint8Array.from([1, 2, 3, 4]),
    });
    assert.equal(transcribed.status, 200);
    assert.equal(transcribed.data.ok, true);
    assert.equal(transcribed.data.text, "hello from the mic");
    globalThis.__spielbergTranscribe = async () => "";
    const blank = await jsonRequest(`${server.url}/api/transcribe`, {
      method: "POST",
      headers: { "content-type": "audio/webm" },
      body: Uint8Array.from([9]),
    });
    assert.equal(blank.status, 422);
    assert.equal(blank.data.error, "Transcription was empty.");
    globalThis.__spielbergTranscribe = async () => { throw new Error("gateway down"); };
    const broke = await jsonRequest(`${server.url}/api/transcribe`, {
      method: "POST",
      headers: { "content-type": "audio/webm" },
      body: Uint8Array.from([9]),
    });
    assert.equal(broke.status, 502);
    assert.equal(broke.data.error, "Transcription failed.");
    globalThis.__spielbergTranscribe = async () => {
      throw new Error("AI Gateway requires a valid credit card on file");
    };
    const unavailable = await jsonRequest(`${server.url}/api/transcribe`, {
      method: "POST",
      headers: { "content-type": "audio/webm" },
      body: Uint8Array.from([9]),
    });
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.data.error, "Transcription isn't available.");
  } finally {
    delete globalThis.__spielbergTranscribe;
  }

  const out = path.join(dir, "pulled");
  await exec("python3", [
    path.join(root, "scripts/pull_instructions.py"),
    "pull",
    "--base-url", server.url,
    "--out", out,
  ]);
  const pulled = JSON.parse(await readFile(path.join(out, "sample.mp4.json"), "utf8"));
  assert.equal(pulled.length, 1);
  assert.equal(pulled[0].params.text, "Again");
  assert.equal(pulled[0].notes, "Make the dial pop.");
  const readyFile = JSON.parse(await readFile(path.join(out, "ready", "sample.mp4.json"), "utf8"));
  assert.equal(readyFile.sent_at, marked.data.ready.sent_at);
  assert.equal(readyFile.instruction_count, 1);
  const thumbFile = path.join(out, pulled[0].thumbnail_path);
  const thumbBytes = await readFile(thumbFile);
  assert.equal(thumbBytes.subarray(0, 4).toString("latin1"), "\x89PNG");

  const uploadedName = path.join(dir, "second.mp4");
  await exec("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "color=c=black:s=64x64:r=30:d=0.2",
    "-pix_fmt", "yuv420p", uploadedName,
  ], { timeout: 20000 });
  await exec("python3", [
    path.join(root, "scripts/pull_instructions.py"),
    "upload",
    "--base-url", server.url,
    "--file", uploadedName,
  ]);
  const again = await jsonRequest(`${server.url}/api/videos`);
  assert.ok(again.data.videos.some((video) => video.name === "second.mp4"));

  process.env.EDITOR_PASSCODE = "secret-token";
  const locked = await jsonRequest(`${server.url}/api/auth`);
  assert.equal(locked.data.required, true);
  assert.equal(locked.data.authorized, false);
  const denied = await jsonRequest(`${server.url}/api/instructions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload()),
  });
  assert.equal(denied.status, 401);
  assert.equal(denied.data.passcode, true);
  globalThis.__spielbergTranscribe = async () => "should not run";
  const deniedMic = await jsonRequest(`${server.url}/api/transcribe`, {
    method: "POST",
    headers: { "content-type": "audio/mp4" },
    body: Uint8Array.from([1, 2, 3]),
  });
  delete globalThis.__spielbergTranscribe;
  assert.equal(deniedMic.status, 401);
  const openRead = await jsonRequest(`${server.url}/api/instructions?video=sample.mp4`);
  assert.equal(openRead.status, 200);
  const allowed = await jsonRequest(`${server.url}/api/instructions`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-editor-passcode": "secret-token" },
    body: JSON.stringify(payload({ params: { text: "Locked ok", duration_sec: 1 } })),
  });
  assert.equal(allowed.status, 201);
  const deniedEnv = { ...process.env };
  delete deniedEnv.EDITOR_PASSCODE;
  const uploadDenied = await exec("python3", [
    path.join(root, "scripts/pull_instructions.py"),
    "upload",
    "--base-url", server.url,
    "--file", uploadedName,
  ], { timeout: 20000, env: deniedEnv }).then(() => {
    throw new Error("upload should have failed");
  }, (error) => error);
  assert.match(String(uploadDenied.stderr || uploadDenied.message), /EDITOR_PASSCODE/);
  await exec("python3", [
    path.join(root, "scripts/pull_instructions.py"),
    "upload",
    "--base-url", server.url,
    "--file", uploadedName,
    "--passcode", "secret-token",
  ]);
  delete process.env.EDITOR_PASSCODE;
  const unlocked = await jsonRequest(`${server.url}/api/auth`);
  assert.equal(unlocked.data.required, false);
  assert.equal(unlocked.data.authorized, true);
});
