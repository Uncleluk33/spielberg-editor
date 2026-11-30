import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { notifyClipReady, signNotifyBody } from "../lib/notify.js";

test("notify signature matches the raw JSON bytes", async () => {
  const secret = "top-secret";
  const payload = {
    event: "clip_ready",
    video: "clip.mp4",
    video_path: "videos/clip.mp4",
    sent_at: "2026-11-30T12:00:00-05:00",
    instruction_count: 0,
    instructions: [],
  };
  const raw = JSON.stringify(payload);
  const now = 1_700_000_000_000;
  let seen = null;
  const result = await notifyClipReady(payload, {
    url: "https://notify.test/hook",
    secret,
    now: () => now,
    fetchImpl: async (url, init) => {
      seen = { url, body: init.body, signature: init.headers["X-Spielberg-Signature"] };
      return new Response("ok", { status: 200 });
    },
  });
  assert.equal(result.notified, true);
  assert.equal(seen.body, raw);
  const t = Math.floor(now / 1000);
  const expected = createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex");
  assert.equal(seen.signature, signNotifyBody(secret, raw, t));
  assert.equal(seen.signature, `t=${t},v1=${expected}`);
});

test("notify is skipped when the env vars are missing and does not throw on failure", async () => {
  const skipped = await notifyClipReady({ event: "clip_ready" }, { url: "", secret: "" });
  assert.deepEqual(skipped, { notified: false });

  const failed = await notifyClipReady({ event: "clip_ready" }, {
    url: "https://notify.test/hook",
    secret: "secret",
    fetchImpl: async () => { throw new Error("network down"); },
  });
  assert.equal(failed.notified, false);
  assert.equal(failed.notify_error, "notify failed");
  assert.equal(JSON.stringify(failed).includes("secret"), false);
  assert.equal(JSON.stringify(failed).includes("notify.test"), false);
});
