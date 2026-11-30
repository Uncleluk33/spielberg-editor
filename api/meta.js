import { json, errorMessage } from "../lib/http.js";
import { metaPath, videoNameFromQuery, videoPathFromFilename } from "../lib/paths.js";
import { getJson, putJson, readRange, statBlob, PreconditionError } from "../lib/store.js";
import { defaultMeta, probeVideo } from "../lib/video-meta.js";
import { storeMode } from "../lib/store.js";

async function loadMeta(name) {
  const videoPath = videoPathFromFilename(name);
  const info = await statBlob(videoPath);
  if (!info) return null;
  const cacheName = metaPath(name);
  try {
    const cached = await getJson(cacheName);
    if (cached && cached.data && cached.data.etag === info.etag && cached.data.meta) {
      return { video: info, meta: cached.data.meta };
    }
  } catch (error) {
    if (!error || error.code !== "bad_json") throw error;
  }
  const read = (start, end) => readRange(videoPath, start, end);
  const probed = await probeVideo(read, info.size);
  const meta = { ...defaultMeta(), ...probed };
  try {
    await putJson(cacheName, { etag: info.etag, meta });
  } catch (error) {
    if (!(error instanceof PreconditionError)) {
      /* meta cache is optional */
    }
  }
  return { video: info, meta };
}

export async function GET(request) {
  if (storeMode() === "unconfigured") {
    return json(503, { ok: false, error: "Blob store is not connected. Set BLOB_READ_WRITE_TOKEN." });
  }
  const url = new URL(request.url);
  const spec = url.searchParams.get("video") || url.searchParams.get("path") || "";
  const name = videoNameFromQuery(spec);
  if (!name) return json(400, { ok: false, error: "video is required" });
  try {
    const loaded = await loadMeta(name);
    if (!loaded) return json(404, { ok: false, error: "video not found" });
    return json(200, {
      ok: true,
      name,
      path: loaded.video.pathname,
      url: loaded.video.url,
      size: loaded.video.size,
      ...loaded.meta,
    });
  } catch (error) {
    return json(500, { ok: false, error: errorMessage(error) });
  }
}
