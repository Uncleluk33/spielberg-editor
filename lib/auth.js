import { timingSafeEqual } from "node:crypto";
import { json } from "./http.js";

export const PASSCODE_HEADER = "x-editor-passcode";

export function passcodeRequired() {
  return Boolean(process.env.EDITOR_PASSCODE && process.env.EDITOR_PASSCODE.length > 0);
}

export function passcodeMatches(headerValue) {
  const expected = process.env.EDITOR_PASSCODE || "";
  if (!expected) return true;
  const got = typeof headerValue === "string" ? headerValue : "";
  const a = Buffer.from(got);
  const b = Buffer.from(expected);
  if (a.length !== b.length) {
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}

export function requireWrite(request) {
  if (!passcodeRequired()) return null;
  const got = request.headers.get(PASSCODE_HEADER) || "";
  if (passcodeMatches(got)) return null;
  return json(401, {
    ok: false,
    passcode: true,
    error: "passcode required",
  });
}
