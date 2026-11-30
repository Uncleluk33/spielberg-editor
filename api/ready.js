import { requireWrite } from "../lib/auth.js";
import { json, readJson, errorMessage } from "../lib/http.js";
import { notifyClipReady, withoutThumbnailData } from "../lib/notify.js";
import { instructionsPath, readyPath, videoNameFromQuery, videoPathFromFilename } from "../lib/paths.js";
import { getJson, putJson, statBlob, storeMode } from "../lib/store.js";
import { nowIso } from "../lib/time.js";

function unconfigured() {
  return json(503, { ok: false, error: "Blob store is not connected. Set BLOB_READ_WRITE_TOKEN." });
}

function videoName(request, body) {
  const url = new URL(request.url);
  const spec = (body && body.video) || url.searchParams.get("video") || url.searchParams.get("path") || "";
  return videoNameFromQuery(typeof spec === "string" ? spec : "");
}

async function loadInstructions(name) {
  const got = await getJson(instructionsPath(name));
  if (!got) return [];
  if (!Array.isArray(got.data)) {
    const error = new Error("Instructions file is not a JSON array");
    error.code = "bad_json";
    throw error;
  }
  return got.data;
}

export async function GET(request) {
  if (storeMode() === "unconfigured") return unconfigured();
  const name = videoName(request);
  if (!name) return json(400, { ok: false, error: "video is required", missing: ["video"] });
  try {
    const got = await getJson(readyPath(name));
    const ready = got && got.data && typeof got.data === "object" && !Array.isArray(got.data) ? got.data : null;
    return json(200, { ok: true, video: name, ready });
  } catch (error) {
    return json(500, { ok: false, error: errorMessage(error) });
  }
}

export async function POST(request) {
  if (storeMode() === "unconfigured") return unconfigured();
  const denied = requireWrite(request);
  if (denied) return denied;
  const length = Number(request.headers.get("content-length") || "0");
  const body = length > 0 ? await readJson(request) : {};
  const name = videoName(request, body || {});
  if (!name) return json(400, { ok: false, error: "video is required", missing: ["video"] });
  const videoPath = videoPathFromFilename(name);
  try {
    const video = await statBlob(videoPath);
    if (!video) return json(404, { ok: false, error: "video not found", missing: ["video"] });
    const instructions = await loadInstructions(name);
    const ready = {
      video: name,
      sent_at: nowIso(),
      instruction_count: instructions.length,
    };
    await putJson(readyPath(name), ready);
    const notify = await notifyClipReady({
      event: "clip_ready",
      video: name,
      video_path: `videos/${name}`,
      sent_at: ready.sent_at,
      instruction_count: instructions.length,
      instructions: instructions.map(withoutThumbnailData),
    });
    return json(200, {
      ok: true,
      ready,
      notified: notify.notified,
      ...(notify.notify_error ? { notify_error: notify.notify_error } : {}),
    });
  } catch (error) {
    return json(500, { ok: false, error: errorMessage(error) });
  }
}
