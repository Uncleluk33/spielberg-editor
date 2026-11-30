import { json, errorMessage } from "../lib/http.js";
import { safeVideoFilename } from "../lib/paths.js";
import { formatIso } from "../lib/time.js";
import { listPrefix, storeMode } from "../lib/store.js";

export async function GET() {
  if (storeMode() === "unconfigured") {
    return json(503, {
      ok: false,
      error: "Blob store is not connected. Set BLOB_READ_WRITE_TOKEN.",
    });
  }
  try {
    const blobs = await listPrefix("videos/");
    const videos = blobs
      .map((blob) => {
        const name = blob.pathname.startsWith("videos/") ? blob.pathname.slice("videos/".length) : "";
        if (!name || name.includes("/") || safeVideoFilename(name) !== name) return null;
        return {
          name,
          path: blob.pathname,
          url: blob.url,
          size: blob.size,
          uploaded_at: formatIso(blob.uploadedAt instanceof Date ? blob.uploadedAt : new Date(blob.uploadedAt)),
          uploaded_ms: blob.uploadedAt instanceof Date ? blob.uploadedAt.getTime() : new Date(blob.uploadedAt).getTime(),
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.uploaded_ms - a.uploaded_ms || a.path.localeCompare(b.path));
    const publicVideos = videos.map(({ uploaded_ms, ...video }) => video);
    return json(200, {
      ok: true,
      videos: publicVideos,
      default: publicVideos[0] || null,
    });
  } catch (error) {
    return json(500, { ok: false, error: errorMessage(error) });
  }
}
