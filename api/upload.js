import { handleUpload } from "@vercel/blob/client";
import { requireWrite } from "../lib/auth.js";
import { json, readJson, errorMessage } from "../lib/http.js";
import { issueLocalUploadToken } from "../lib/local-token.js";
import { contentTypeForName, videoPathFromFilename } from "../lib/paths.js";
import { storeMode } from "../lib/store.js";

const MAX_VIDEO_BYTES = 1024 * 1024 * 1024;
const ALLOWED_TYPES = ["video/mp4", "video/quicktime", "video/webm", "video/x-m4v"];

export async function POST(request) {
  const denied = requireWrite(request);
  if (denied) return denied;
  const body = await readJson(request);
  if (!body || body.type !== "blob.generate-client-token" || !body.payload) {
    return json(400, { ok: false, error: "JSON client-token request required" });
  }
  const pathname = videoPathFromFilename(body.payload.pathname);
  if (!pathname) {
    return json(400, { ok: false, error: "Upload an mp4, mov, m4v, or webm using its file name." });
  }
  const mode = storeMode();
  if (mode === "unconfigured") {
    return json(503, { ok: false, error: "Blob store is not connected. Set BLOB_READ_WRITE_TOKEN." });
  }
  if (mode === "local") {
    return json(200, {
      type: "blob.generate-client-token",
      clientToken: issueLocalUploadToken(pathname),
      mode: "local",
      uploadUrl: "/api/local-put",
    });
  }
  try {
    const jsonResponse = await handleUpload({
      body: {
        type: "blob.generate-client-token",
        payload: {
          pathname,
          clientPayload: body.payload.clientPayload ?? null,
          multipart: Boolean(body.payload.multipart),
        },
      },
      request,
      onBeforeGenerateToken: async (nextPath) => {
        if (nextPath !== pathname) throw new Error("Unexpected upload path");
        const contentType = contentTypeForName(pathname);
        if (!ALLOWED_TYPES.includes(contentType)) throw new Error("Unsupported video type");
        return {
          allowedContentTypes: ALLOWED_TYPES,
          addRandomSuffix: false,
          allowOverwrite: true,
          maximumSizeInBytes: MAX_VIDEO_BYTES,
          cacheControlMaxAge: 60 * 60,
        };
      },
    });
    return json(200, jsonResponse);
  } catch (error) {
    return json(400, { ok: false, error: errorMessage(error) });
  }
}
