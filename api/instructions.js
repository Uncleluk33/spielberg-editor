import { randomBytes } from "node:crypto";
import { requireWrite } from "../lib/auth.js";
import { json, readJson, errorMessage } from "../lib/http.js";
import { instructionsPath, thumbPath, videoNameFromQuery, videoPathFromFilename } from "../lib/paths.js";
import { getJson, putBytes, putJson, removeBlob, statBlob, PreconditionError } from "../lib/store.js";
import { storeMode } from "../lib/store.js";
import { decodeThumbnail } from "../lib/thumbnail.js";
import { nowIso } from "../lib/time.js";
import { validateInstruction } from "../lib/validate.js";

function unconfigured() {
  return json(503, { ok: false, error: "Blob store is not connected. Set BLOB_READ_WRITE_TOKEN." });
}

async function readEntries(pathname) {
  try {
    const got = await getJson(pathname);
    if (!got) return { entries: [], etag: null };
    if (!Array.isArray(got.data)) {
      const error = new Error("Instructions file is not a JSON array");
      error.code = "bad_json";
      throw error;
    }
    return { entries: got.data, etag: got.etag };
  } catch (error) {
    if (error && error.code === "bad_json") throw error;
    throw error;
  }
}

async function writeEntries(pathname, entries, etag) {
  const options = {};
  if (etag) options.ifMatch = etag;
  await putJson(pathname, entries, options);
}

export async function GET(request) {
  if (storeMode() === "unconfigured") return unconfigured();
  const url = new URL(request.url);
  const spec = url.searchParams.get("video") || url.searchParams.get("path") || "";
  const name = videoNameFromQuery(spec);
  if (!name) return json(400, { ok: false, error: "video is required", missing: ["video"] });
  const pathname = instructionsPath(name);
  try {
    const { entries } = await readEntries(pathname);
    return json(200, { ok: true, video: name, instructions: entries });
  } catch (error) {
    return json(500, { ok: false, error: errorMessage(error) });
  }
}

export async function POST(request) {
  if (storeMode() === "unconfigured") return unconfigured();
  const denied = requireWrite(request);
  if (denied) return denied;
  const body = await readJson(request);
  if (!body) return json(400, { ok: false, missing: ["body"], error: "JSON object required" });
  const { missing, cleaned } = validateInstruction(body);
  const thumb = decodeThumbnail(body.thumbnail_data_url);
  if (!thumb) missing.push("thumbnail");
  if (missing.length) {
    return json(400, {
      ok: false,
      missing,
      error: `Missing or invalid: ${missing.join(", ")}`,
    });
  }
  const videoPath = videoPathFromFilename(cleaned.video);
  if (!videoPath) {
    missing.push("video");
    return json(400, {
      ok: false,
      missing,
      error: `Missing or invalid: ${missing.join(", ")}`,
    });
  }
  try {
    const video = await statBlob(videoPath);
    if (!video) {
      return json(404, { ok: false, missing: ["video"], error: "video not found" });
    }
    const entryId = randomBytes(16).toString("hex");
    const thumbnail = thumbPath(cleaned.video, entryId);
    await putBytes(thumbnail, thumb, {
      contentType: "image/png",
      cacheControlMaxAge: 60 * 60 * 24 * 365,
    });
    const entry = {
      id: entryId,
      video: cleaned.video,
      frame: cleaned.frame,
      timestamp_sec: cleaned.timestamp_sec,
      action: cleaned.action,
      params: cleaned.params,
      region: cleaned.region,
      drawing: cleaned.drawing,
      thumbnail_path: thumbnail,
      created_at: nowIso(),
    };
    if (cleaned.video_path) entry.video_path = cleaned.video_path;
    if (cleaned.notes) entry.notes = cleaned.notes;
    if (cleaned.source) entry.source = cleaned.source;
    const pathname = instructionsPath(cleaned.video);
    let saved = false;
    let lastError = null;
    for (let attempt = 0; attempt < 5 && !saved; attempt++) {
      const { entries, etag } = await readEntries(pathname);
      entries.push(entry);
      try {
        await writeEntries(pathname, entries, etag);
        saved = true;
      } catch (error) {
        if (error instanceof PreconditionError) {
          lastError = error;
          continue;
        }
        throw error;
      }
    }
    if (!saved) throw lastError || new Error("Could not save instructions");
    return json(201, { ok: true, instruction: entry });
  } catch (error) {
    return json(500, { ok: false, error: errorMessage(error) });
  }
}

export async function DELETE(request) {
  if (storeMode() === "unconfigured") return unconfigured();
  const denied = requireWrite(request);
  if (denied) return denied;
  const url = new URL(request.url);
  let body = {};
  const length = Number(request.headers.get("content-length") || "0");
  if (length > 0) body = (await readJson(request)) || {};
  const videoSpec = body.video || url.searchParams.get("video") || "";
  const entryId = body.id || url.searchParams.get("id") || "";
  const name = videoNameFromQuery(typeof videoSpec === "string" ? videoSpec : "");
  const missing = [];
  if (!name) missing.push("video");
  if (typeof entryId !== "string" || !entryId) missing.push("id");
  if (missing.length) {
    return json(400, { ok: false, missing, error: `Missing or invalid: ${missing.join(", ")}` });
  }
  const pathname = instructionsPath(name);
  try {
    let removed = null;
    let saved = false;
    for (let attempt = 0; attempt < 5 && !saved; attempt++) {
      const { entries, etag } = await readEntries(pathname);
      const keep = [];
      removed = null;
      for (const item of entries) {
        if (item && item.id === entryId) removed = item;
        else keep.push(item);
      }
      if (!removed) return json(404, { ok: false, error: "instruction not found" });
      try {
        await writeEntries(pathname, keep, etag);
        saved = true;
      } catch (error) {
        if (error instanceof PreconditionError) continue;
        throw error;
      }
    }
    if (!saved) return json(500, { ok: false, error: "Could not update instructions" });
    const thumb = removed && removed.thumbnail_path;
    if (typeof thumb === "string" && thumb.startsWith("thumbs/") && thumb.endsWith(".png")) {
      try {
        await removeBlob(thumb);
      } catch {
        /* the instruction is already gone */
      }
    }
    return json(200, { ok: true, deleted: entryId });
  } catch (error) {
    return json(500, { ok: false, error: errorMessage(error) });
  }
}
