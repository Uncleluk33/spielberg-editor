import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { probeVideo } from "../lib/video-meta.js";

const exec = promisify(execFile);

async function makeVideo(dir, name, { rate, size, faststart }) {
  const target = path.join(dir, name);
  const args = [
    "-y",
    "-f", "lavfi",
    "-i", `testsrc=size=${size}:rate=${rate}:duration=1`,
    "-pix_fmt", "yuv420p",
  ];
  if (faststart) args.push("-movflags", "+faststart");
  args.push(target);
  await exec("ffmpeg", args, { timeout: 20000 });
  return readFile(target);
}

function reader(buf) {
  return async (start, end) => buf.subarray(start, Math.min(buf.length, end + 1));
}

test("reads fps, size, and frame count from mp4 atoms", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "frame-review-meta-"));
  try {
    const fast = await makeVideo(dir, "fast.mp4", { rate: 24, size: "320x240", faststart: true });
    const slow = await makeVideo(dir, "end.mp4", { rate: 30, size: "160x120", faststart: false });
    const fastMeta = await probeVideo(reader(fast), fast.length);
    const endMeta = await probeVideo(reader(slow), slow.length);
    assert.equal(fastMeta.fps_source, "stts");
    assert.ok(Math.abs(fastMeta.fps - 24) < 0.01, `fps ${fastMeta.fps}`);
    assert.equal(fastMeta.width, 320);
    assert.equal(fastMeta.height, 240);
    assert.ok(fastMeta.nb_frames >= 24);
    assert.ok(fastMeta.duration > 0.9 && fastMeta.duration < 1.2);
    assert.equal(endMeta.fps_source, "stts");
    assert.ok(Math.abs(endMeta.fps - 30) < 0.01, `fps ${endMeta.fps}`);
    assert.equal(endMeta.width, 160);
    assert.equal(endMeta.height, 120);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
