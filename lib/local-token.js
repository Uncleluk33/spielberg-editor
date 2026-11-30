import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const secret = randomBytes(32);

export function issueLocalUploadToken(pathname) {
  const mac = createHmac("sha256", secret).update(pathname).digest("base64url");
  return `local_${mac}`;
}

export function verifyLocalUploadToken(token, pathname) {
  if (typeof token !== "string" || typeof pathname !== "string") return false;
  const expected = issueLocalUploadToken(pathname);
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
