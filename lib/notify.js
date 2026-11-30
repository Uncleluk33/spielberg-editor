import { createHmac } from "node:crypto";

const NOTIFY_TIMEOUT_MS = 8000;

export function signNotifyBody(secret, rawBody, timestampSec) {
  const signed = `${timestampSec}.${rawBody}`;
  const v1 = createHmac("sha256", secret).update(signed).digest("hex");
  return `t=${timestampSec},v1=${v1}`;
}

export function withoutThumbnailData(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
  const copy = { ...entry };
  delete copy.thumbnail_data_url;
  return copy;
}

export async function notifyClipReady(payload, options = {}) {
  const url = Object.prototype.hasOwnProperty.call(options, "url")
    ? options.url
    : process.env.SPIELBERG_NOTIFY_URL;
  const secret = Object.prototype.hasOwnProperty.call(options, "secret")
    ? options.secret
    : process.env.SPIELBERG_NOTIFY_SIGNING_SECRET;
  if (!url || !secret) return { notified: false };
  const fetchImpl = options.fetchImpl || fetch;
  const now = options.now || Date.now;
  const rawBody = JSON.stringify(payload);
  const timestampSec = Math.floor(now() / 1000);
  const signature = signNotifyBody(secret, rawBody, timestampSec);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NOTIFY_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "X-Spielberg-Signature": signature,
      },
      body: rawBody,
      signal: controller.signal,
    });
    if (!response.ok) return { notified: false, notify_error: `notify failed (${response.status})` };
    return { notified: true };
  } catch (error) {
    const timedOut = error && (error.name === "AbortError" || error.name === "TimeoutError");
    return { notified: false, notify_error: timedOut ? "notify timed out" : "notify failed" };
  } finally {
    clearTimeout(timer);
  }
}
