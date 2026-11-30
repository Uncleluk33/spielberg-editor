import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { uploadVideoFile } from "../lib/blob-upload.js";

const exec = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function startFakeBlob() {
  const calls = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const body = await readBody(req);
    const record = {
      method: req.method,
      pathname: url.pathname,
      query: url.searchParams.get("pathname"),
      action: req.headers["x-mpu-action"] || "",
      store: req.headers["x-vercel-blob-store-id"] || "",
      access: req.headers["x-vercel-blob-access"] || "",
      contentType: req.headers["x-content-type"] || "",
      part: req.headers["x-mpu-part-number"] || "",
      bytes: body.length,
      body: body.length < 2000 ? body.toString("utf8") : "",
    };
    calls.push(record);
    res.setHeader("content-type", "application/json");
    if (url.pathname === "/api/upload") {
      const payload = JSON.parse(body.toString("utf8"));
      assert.equal(payload.type, "blob.generate-client-token");
      res.end(JSON.stringify({
        type: payload.type,
        clientToken: "vercel_blob_client_store123_abc",
      }));
      return;
    }
    if (req.headers["x-mpu-action"] === "create") {
      res.end(JSON.stringify({ key: "blob-key", uploadId: "up-1" }));
      return;
    }
    if (req.headers["x-mpu-action"] === "upload") {
      res.end(JSON.stringify({ etag: `etag-${req.headers["x-mpu-part-number"]}` }));
      return;
    }
    if (req.headers["x-mpu-action"] === "complete") {
      res.end(JSON.stringify({
        pathname: url.searchParams.get("pathname"),
        url: "https://example.public.blob.vercel-storage.com/videos/clip.mp4",
        contentType: "video/mp4",
      }));
      return;
    }
    if (req.method === "PUT" && url.pathname === "/") {
      res.end(JSON.stringify({
        pathname: url.searchParams.get("pathname"),
        url: "https://example.public.blob.vercel-storage.com/videos/small.mp4",
        contentType: "video/mp4",
      }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "not found" }));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      resolve({
        calls,
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done, fail) => server.close((error) => (error ? fail(error) : done()))),
      });
    });
  });
}

test("browser upload client uses a single PUT under one part and multipart above it", async () => {
  const fake = await startFakeBlob();
  const previous = process.env.VERCEL_BLOB_API_URL;
  process.env.VERCEL_BLOB_API_URL = fake.url;
  try {
    const small = new Uint8Array(100);
    await uploadVideoFile({
      file: small,
      filename: "small.mp4",
      contentType: "video/mp4",
      handleUploadUrl: `${fake.url}/api/upload`,
      partSize: 1000,
    });
    const big = new Uint8Array(2500);
    await uploadVideoFile({
      file: big,
      filename: "clip.mp4",
      contentType: "video/mp4",
      handleUploadUrl: `${fake.url}/api/upload`,
      partSize: 1000,
    });
    const puts = fake.calls.filter((call) => call.method === "PUT");
    assert.equal(puts.length, 1);
    assert.equal(puts[0].query, "videos/small.mp4");
    assert.equal(puts[0].store, "store123");
    assert.equal(puts[0].access, "public");
    assert.equal(puts[0].contentType, "video/mp4");
    assert.equal(puts[0].bytes, 100);
    const parts = fake.calls.filter((call) => call.action === "upload");
    assert.deepEqual(parts.map((part) => part.bytes), [1000, 1000, 500]);
    assert.deepEqual(parts.map((part) => part.part), ["1", "2", "3"]);
    const complete = fake.calls.find((call) => call.action === "complete");
    assert.deepEqual(JSON.parse(complete.body), [
      { partNumber: 1, etag: "etag-1" },
      { partNumber: 2, etag: "etag-2" },
      { partNumber: 3, etag: "etag-3" },
    ]);
  } finally {
    if (previous === undefined) delete process.env.VERCEL_BLOB_API_URL;
    else process.env.VERCEL_BLOB_API_URL = previous;
    await fake.close();
  }
});

test("pull script uploads multipart parts straight to the blob API", async () => {
  const fake = await startFakeBlob();
  const dir = await mkdtemp(path.join(tmpdir(), "frame-review-py-"));
  const file = path.join(dir, "clip.mp4");
  await writeFile(file, Buffer.alloc(2500, 7));
  try {
    await exec("python3", [
      path.join(root, "scripts/pull_instructions.py"),
      "upload",
      "--base-url", fake.url,
      "--file", file,
    ], {
      env: {
        ...process.env,
        VERCEL_BLOB_API_URL: fake.url,
        FRAME_REVIEW_PART_SIZE: "1000",
      },
      timeout: 20000,
    });
    const parts = fake.calls.filter((call) => call.action === "upload");
    assert.deepEqual(parts.map((part) => part.bytes), [1000, 1000, 500]);
    assert.ok(fake.calls.some((call) => call.action === "complete"));
    assert.equal(fake.calls.some((call) => call.method === "PUT"), false);
  } finally {
    await fake.close();
    await rm(dir, { recursive: true, force: true });
  }
});
