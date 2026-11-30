import { validateThumbnail } from "./validate.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

export function decodeThumbnail(dataUrl) {
  if (!validateThumbnail(dataUrl)) return null;
  const b64 = dataUrl.slice("data:image/png;base64,".length);
  const buf = Buffer.from(b64, "base64");
  if (buf.length < 8 || buf.length > 2_000_000) return null;
  if (!buf.subarray(0, 4).equals(PNG)) return null;
  return buf;
}
