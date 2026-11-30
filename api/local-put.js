import { json, errorMessage } from "../lib/http.js";
import { requireWrite } from "../lib/auth.js";
import { verifyLocalUploadToken } from "../lib/local-token.js";
import { contentTypeForName, isServedFilePath } from "../lib/paths.js";
import { putBytes, storeMode } from "../lib/store.js";

const MAX_VIDEO_BYTES = 1024 * 1024 * 1024;

export async function PUT(request) {
  if (storeMode() !== "local") return json(404, { ok: false, error: "not found" });
  const denied = requireWrite(request);
  if (denied) return denied;
  const url = new URL(request.url);
  const pathname = url.searchParams.get("pathname") || "";
  if (!isServedFilePath(pathname) || !pathname.startsWith("videos/")) {
    return json(400, { ok: false, error: "invalid video path" });
  }
  const header = request.headers.get("authorization") || "";
  const token = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  if (!verifyLocalUploadToken(token, pathname)) {
    return json(401, { ok: false, error: "invalid upload token" });
  }
  const declared = Number(request.headers.get("content-length") || "0");
  if (Number.isFinite(declared) && declared > MAX_VIDEO_BYTES) {
    return json(413, { ok: false, error: "video is larger than 1 GB" });
  }
  let bytes;
  try {
    bytes = Buffer.from(await request.arrayBuffer());
  } catch (error) {
    return json(400, { ok: false, error: errorMessage(error) });
  }
  if (!bytes.length) return json(400, { ok: false, error: "The video file is empty" });
  if (bytes.length > MAX_VIDEO_BYTES) return json(413, { ok: false, error: "video is larger than 1 GB" });
  try {
    const saved = await putBytes(pathname, bytes, {
      contentType: contentTypeForName(pathname),
      cacheControlMaxAge: 60 * 60,
    });
    return json(200, {
      ok: true,
      pathname: saved.pathname || pathname,
      url: saved.url,
      contentType: contentTypeForName(pathname),
    });
  } catch (error) {
    return json(500, { ok: false, error: errorMessage(error) });
  }
}
