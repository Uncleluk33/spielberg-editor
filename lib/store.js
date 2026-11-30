import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { contentTypeForName } from "./paths.js";

export class PreconditionError extends Error {
  constructor() {
    super("Precondition failed");
    this.name = "PreconditionError";
    this.code = "precondition";
  }
}

export function storeMode() {
  if (process.env.BLOB_READ_WRITE_TOKEN && process.env.BLOB_READ_WRITE_TOKEN.trim()) return "blob";
  if (process.env.BLOB_LOCAL_DIR && process.env.BLOB_LOCAL_DIR.trim()) return "local";
  return "unconfigured";
}

export function assertConfigured() {
  const mode = storeMode();
  if (mode === "unconfigured") {
    const error = new Error("Blob store is not connected. Set BLOB_READ_WRITE_TOKEN.");
    error.code = "unconfigured";
    throw error;
  }
  return mode;
}

function localRoot() {
  const root = process.env.BLOB_LOCAL_DIR;
  if (!root || !root.trim()) throw new Error("BLOB_LOCAL_DIR is not set");
  return path.resolve(root);
}

function localFull(pathname) {
  if (typeof pathname !== "string" || !pathname || pathname.startsWith("/") || pathname.includes("..") || pathname.includes("\\")) {
    throw new Error("Invalid pathname");
  }
  const root = localRoot();
  const full = path.resolve(root, pathname);
  if (full !== root && !full.startsWith(root + path.sep)) throw new Error("Invalid pathname");
  return full;
}

function localUrl(pathname) {
  return `/api/file?path=${encodeURIComponent(pathname)}`;
}

function localEtag(st) {
  return `${st.mtimeMs}-${st.size}`;
}

function isNotFound(error) {
  if (!error) return false;
  if (error.name === "BlobNotFoundError") return true;
  if (error.code === "ENOENT") return true;
  return /not found/i.test(error.message || "");
}

function isPrecondition(error) {
  if (!error) return false;
  if (error instanceof PreconditionError || error.name === "BlobPreconditionFailedError") return true;
  return /precondition failed/i.test(error.message || "");
}

async function blobSdk() {
  return import("@vercel/blob");
}

export async function statBlob(pathname) {
  assertConfigured();
  if (storeMode() === "local") {
    try {
      const st = await stat(localFull(pathname));
      if (!st.isFile()) return null;
      return {
        pathname,
        size: st.size,
        uploadedAt: new Date(st.mtimeMs),
        etag: localEtag(st),
        url: localUrl(pathname),
        contentType: contentTypeForName(pathname),
      };
    } catch (error) {
      if (error && error.code === "ENOENT") return null;
      throw error;
    }
  }
  const { head } = await blobSdk();
  try {
    const result = await head(pathname);
    return {
      pathname: result.pathname,
      size: result.size,
      uploadedAt: result.uploadedAt,
      etag: result.etag,
      url: result.url,
      contentType: result.contentType,
    };
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

export async function getBytes(pathname) {
  assertConfigured();
  if (storeMode() === "local") {
    const info = await statBlob(pathname);
    if (!info) return null;
    const bytes = await readFile(localFull(pathname));
    return { ...info, bytes };
  }
  const { get } = await blobSdk();
  const result = await get(pathname, { access: "public", useCache: false });
  if (!result || result.statusCode !== 200 || !result.stream) return null;
  const bytes = Buffer.from(await new Response(result.stream).arrayBuffer());
  return {
    pathname: result.blob.pathname,
    size: result.blob.size,
    uploadedAt: result.blob.uploadedAt,
    etag: result.blob.etag,
    url: result.blob.url,
    contentType: result.blob.contentType,
    bytes,
  };
}

export async function getJson(pathname) {
  const got = await getBytes(pathname);
  if (!got) return null;
  let data;
  try {
    data = JSON.parse(got.bytes.toString("utf8"));
  } catch {
    const error = new Error(`Could not parse JSON at ${pathname}`);
    error.code = "bad_json";
    throw error;
  }
  return { data, etag: got.etag, url: got.url };
}

async function atomicWrite(full, bytes) {
  const root = localRoot();
  const tmpDir = path.join(root, ".tmp");
  await mkdir(tmpDir, { recursive: true });
  await mkdir(path.dirname(full), { recursive: true });
  const tmp = path.join(tmpDir, `${path.basename(full)}-${randomBytes(6).toString("hex")}`);
  await writeFile(tmp, bytes);
  await rename(tmp, full);
}

export async function putBytes(pathname, bytes, options = {}) {
  assertConfigured();
  const contentType = options.contentType || contentTypeForName(pathname);
  const cacheControlMaxAge = options.cacheControlMaxAge ?? 0;
  const body = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (storeMode() === "local") {
    const full = localFull(pathname);
    let current = null;
    try {
      current = await stat(full);
      if (!current.isFile()) current = null;
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error;
    }
    const etag = current ? localEtag(current) : null;
    if (options.ifMatch !== undefined && options.ifMatch !== etag) throw new PreconditionError();
    await atomicWrite(full, body);
    const st = await stat(full);
    return {
      pathname,
      url: localUrl(pathname),
      etag: localEtag(st),
      size: st.size,
      contentType,
    };
  }
  const { put } = await blobSdk();
  try {
    const result = await put(pathname, body, {
      access: "public",
      contentType,
      addRandomSuffix: false,
      allowOverwrite: true,
      cacheControlMaxAge,
      ...(options.ifMatch ? { ifMatch: options.ifMatch } : {}),
    });
    return result;
  } catch (error) {
    if (isPrecondition(error)) throw new PreconditionError();
    throw error;
  }
}

export async function putJson(pathname, data, options = {}) {
  const text = `${JSON.stringify(data, null, 2)}\n`;
  return putBytes(pathname, Buffer.from(text, "utf8"), {
    contentType: "application/json; charset=utf-8",
    cacheControlMaxAge: 0,
    ...options,
  });
}

export async function removeBlob(pathname) {
  assertConfigured();
  if (storeMode() === "local") {
    await rm(localFull(pathname), { force: true });
    return;
  }
  const { del } = await blobSdk();
  try {
    await del(pathname);
  } catch (error) {
    if (isNotFound(error)) return;
    throw error;
  }
}

export async function listPrefix(prefix) {
  assertConfigured();
  if (storeMode() === "local") {
    const folder = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
    let names = [];
    try {
      names = await readdir(localFull(folder));
    } catch (error) {
      if (error && error.code === "ENOENT") return [];
      throw error;
    }
    const out = [];
    for (const name of names) {
      if (name.startsWith(".")) continue;
      const info = await statBlob(`${folder}/${name}`);
      if (info) out.push(info);
    }
    return out;
  }
  const { list } = await blobSdk();
  const all = [];
  let cursor;
  do {
    const res = await list({ prefix, cursor, limit: 1000 });
    for (const blob of res.blobs) {
      all.push({
        pathname: blob.pathname,
        url: blob.url,
        size: blob.size,
        uploadedAt: blob.uploadedAt,
        etag: blob.etag,
        contentType: contentTypeForName(blob.pathname),
      });
    }
    cursor = res.hasMore ? res.cursor : undefined;
  } while (cursor);
  return all;
}

export async function readRange(pathname, start, end) {
  assertConfigured();
  if (start < 0 || end < start) throw new Error("bad range");
  const length = end - start + 1;
  if (storeMode() === "local") {
    const fh = await open(localFull(pathname), "r");
    try {
      const buf = Buffer.alloc(length);
      const { bytesRead } = await fh.read(buf, 0, length, start);
      return buf.subarray(0, bytesRead);
    } finally {
      await fh.close();
    }
  }
  const info = await statBlob(pathname);
  if (!info || !info.url) throw new Error("missing blob");
  const res = await fetch(info.url, { headers: { Range: `bytes=${start}-${end}` } });
  if (!res.ok && res.status !== 206) throw new Error(`range request failed (${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (res.status === 200) return buf.subarray(start, Math.min(end + 1, buf.length));
  return buf;
}

export async function openLocalFile(pathname) {
  if (storeMode() !== "local") return null;
  const info = await statBlob(pathname);
  if (!info) return null;
  return { info, full: localFull(pathname) };
}
