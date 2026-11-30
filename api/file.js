import { open } from "node:fs/promises";
import { json } from "../lib/http.js";
import { contentTypeForName, isServedFilePath } from "../lib/paths.js";
import { openLocalFile, statBlob, storeMode } from "../lib/store.js";

function bytesResponse(body, status, headers) {
  return new Response(body, { status, headers });
}

export async function GET(request) {
  const url = new URL(request.url);
  const pathname = url.searchParams.get("path") || "";
  if (!isServedFilePath(pathname)) return json(404, { ok: false, error: "not found" });
  if (storeMode() === "unconfigured") {
    return json(503, { ok: false, error: "Blob store is not connected. Set BLOB_READ_WRITE_TOKEN." });
  }
  if (storeMode() === "blob") {
    const info = await statBlob(pathname);
    if (!info || !info.url) return json(404, { ok: false, error: "not found" });
    return Response.redirect(info.url, 302);
  }
  const opened = await openLocalFile(pathname);
  if (!opened) return json(404, { ok: false, error: "not found" });
  const size = opened.info.size;
  const type = contentTypeForName(pathname);
  const range = request.headers.get("range");
  let start = 0;
  let end = size > 0 ? size - 1 : 0;
  let status = 200;
  if (range && range.startsWith("bytes=") && size > 0) {
    const spec = range.slice(6).split(",")[0].trim();
    const [left, right] = spec.split("-");
    try {
      if (left === "" && right) {
        const suffix = Number(right);
        if (!Number.isFinite(suffix)) throw new Error("bad range");
        start = Math.max(size - suffix, 0);
      } else {
        start = Number(left);
        end = right ? Number(right) : size - 1;
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || start >= size) {
        return bytesResponse(null, 416, {
          "content-range": `bytes */${size}`,
          "accept-ranges": "bytes",
        });
      }
      end = Math.min(end, size - 1);
      status = 206;
    } catch {
      start = 0;
      end = size - 1;
      status = 200;
    }
  }
  const length = size === 0 ? 0 : end - start + 1;
  const fh = await open(opened.full, "r");
  try {
    const buf = Buffer.alloc(length);
    if (length) await fh.read(buf, 0, length, start);
    const headers = {
      "content-type": type,
      "content-length": String(length),
      "accept-ranges": "bytes",
      "cache-control": pathname.startsWith("thumbs/") ? "public, max-age=31536000, immutable" : "public, max-age=60",
    };
    if (status === 206) headers["content-range"] = `bytes ${start}-${end}/${size}`;
    return bytesResponse(new Uint8Array(buf), status, headers);
  } finally {
    await fh.close();
  }
}

export async function HEAD(request) {
  const response = await GET(request);
  return new Response(null, { status: response.status, headers: response.headers });
}
