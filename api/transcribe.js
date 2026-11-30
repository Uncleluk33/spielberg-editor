import { requireWrite } from "../lib/auth.js";
import { json, errorMessage } from "../lib/http.js";
import { transcribeAudio } from "../lib/transcribe.js";

const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

function mediaTypeOf(header) {
  const raw = (header || "").split(";")[0].trim().toLowerCase();
  if (!raw) return "";
  if (raw.startsWith("audio/")) return raw;
  if (raw === "video/webm" || raw === "video/mp4") return raw;
  if (raw === "application/octet-stream") return raw;
  return "";
}

export async function POST(request) {
  const denied = requireWrite(request);
  if (denied) return denied;
  const declared = Number(request.headers.get("content-length") || "0");
  if (Number.isFinite(declared) && declared > MAX_AUDIO_BYTES) {
    return json(413, { ok: false, error: "Audio is too large." });
  }
  const mediaType = mediaTypeOf(request.headers.get("content-type"));
  if (!mediaType) return json(400, { ok: false, error: "Send an audio recording." });
  let bytes;
  try {
    bytes = new Uint8Array(await request.arrayBuffer());
  } catch (error) {
    return json(400, { ok: false, error: errorMessage(error) });
  }
  if (!bytes.byteLength) return json(400, { ok: false, error: "No audio captured." });
  if (bytes.byteLength > MAX_AUDIO_BYTES) return json(413, { ok: false, error: "Audio is too large." });
  try {
    const text = String(await transcribeAudio(bytes, mediaType) || "").trim();
    if (!text) return json(422, { ok: false, error: "Transcription was empty." });
    return json(200, { ok: true, text });
  } catch (error) {
    const detail = redactError(error);
    console.error("transcribe:", detail.slice(0, 400));
    const unavailable = (error && error.code === "unavailable")
      || /credit card|no authentication|isn't available|not available/i.test(detail);
    return json(unavailable ? 503 : 502, {
      ok: false,
      error: unavailable ? "Transcription isn't available." : "Transcription failed.",
    });
  }
}

function redactError(error) {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : "Transcription failed.";
  return message
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[jwt]");
}
