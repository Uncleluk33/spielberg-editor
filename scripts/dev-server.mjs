import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as authApi from "../api/auth.js";
import * as videosApi from "../api/videos.js";
import * as instructionsApi from "../api/instructions.js";
import * as uploadApi from "../api/upload.js";
import * as metaApi from "../api/meta.js";
import * as fileApi from "../api/file.js";
import * as localPutApi from "../api/local-put.js";
import * as readyApi from "../api/ready.js";
import * as transcribeApi from "../api/transcribe.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const routes = {
  "/api/auth": authApi,
  "/api/videos": videosApi,
  "/api/instructions": instructionsApi,
  "/api/upload": uploadApi,
  "/api/meta": metaApi,
  "/api/file": fileApi,
  "/api/local-put": localPutApi,
  "/api/ready": readyApi,
  "/api/transcribe": transcribeApi,
};

const staticTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

const staticFiles = new Set([
  "index.html",
  "app.js",
  "app.css",
  "manifest.webmanifest",
  "lib/validate.js",
  "lib/blob-upload.js",
  "lib/paths.js",
]);

function contentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return staticTypes[ext] || "application/octet-stream";
}

function allowedStatic(rel) {
  if (staticFiles.has(rel)) return true;
  return rel.startsWith("icons/") && rel.endsWith(".png") && !rel.includes("..");
}

async function toRequest(req) {
  const host = req.headers.host || "127.0.0.1";
  const url = `http://${host}${req.url}`;
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value == null) continue;
    if (Array.isArray(value)) value.forEach((item) => headers.append(key, item));
    else headers.set(key, value);
  }
  const init = { method: req.method, headers };
  if (req.method !== "GET" && req.method !== "HEAD") init.body = body;
  return new Request(url, init);
}

async function send(res, response) {
  res.statusCode = response.status;
  response.headers.forEach((value, key) => {
    res.setHeader(key, value);
  });
  if (response.body == null) {
    res.end();
    return;
  }
  const buf = Buffer.from(await response.arrayBuffer());
  res.end(buf);
}

async function handle(req, res) {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  const pathname = decodeURIComponent(url.pathname);
  const route = routes[pathname];
  if (route) {
    const method = req.method || "GET";
    const handler = route[method];
    if (typeof handler !== "function") {
      res.statusCode = 405;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ ok: false, error: "method not allowed" }));
      return;
    }
    const request = await toRequest(req);
    const response = await handler(request);
    await send(res, response);
    return;
  }
  let rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  if (!allowedStatic(rel)) {
    res.statusCode = 404;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ ok: false, error: "not found" }));
    return;
  }
  const full = path.resolve(root, rel);
  if (full !== root && !full.startsWith(root + path.sep)) {
    res.statusCode = 404;
    res.end();
    return;
  }
  try {
    const data = await readFile(full);
    res.statusCode = 200;
    res.setHeader("content-type", contentType(full));
    res.setHeader("cache-control", "no-store");
    res.end(data);
  } catch {
    res.statusCode = 404;
    res.end();
  }
}

export function startServer({ port = 0, host = "127.0.0.1", localDir } = {}) {
  if (localDir) process.env.BLOB_LOCAL_DIR = localDir;
  else if (!process.env.BLOB_READ_WRITE_TOKEN && !process.env.BLOB_LOCAL_DIR) {
    process.env.BLOB_LOCAL_DIR = path.join(root, ".blob-local");
  }
  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      res.statusCode = 500;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : "server error" }));
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const address = server.address();
      const bound = typeof address === "object" && address ? address.port : port;
      resolve({
        server,
        port: bound,
        url: `http://${host}:${bound}`,
        close: () => new Promise((done, fail) => server.close((error) => (error ? fail(error) : done()))),
      });
    });
  });
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  const argPort = process.argv.find((arg) => arg.startsWith("--port="));
  const port = argPort ? Number(argPort.slice("--port=".length)) : Number(process.env.PORT || 8787);
  startServer({ port, host: "0.0.0.0" }).then(({ url }) => {
    console.log(`Frame review at ${url}/`);
    console.log(`Storage: ${process.env.BLOB_READ_WRITE_TOKEN ? "Vercel Blob" : process.env.BLOB_LOCAL_DIR}`);
  });
}
