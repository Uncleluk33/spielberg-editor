const DEFAULT_PART_SIZE = 8 * 1024 * 1024;
const BLOB_API = "https://vercel.com/api/blob";

export function blobApiBase() {
  try {
    if (typeof process !== "undefined" && process.env && process.env.VERCEL_BLOB_API_URL) {
      const value = String(process.env.VERCEL_BLOB_API_URL).trim();
      if (value) return value.replace(/\/$/, "");
    }
  } catch {
    /* browser build has no process */
  }
  return BLOB_API;
}

export function storeIdFromClientToken(token) {
  const parts = String(token || "").split("_");
  if (parts.length < 5 || parts[0] !== "vercel" || parts[1] !== "blob" || parts[2] !== "client" || !parts[3]) {
    throw new Error("Unexpected client token");
  }
  return parts[3];
}

function bodySize(body) {
  if (body == null) return 0;
  if (typeof body.size === "number") return body.size;
  if (typeof body.byteLength === "number") return body.byteLength;
  return 0;
}

function sliceBody(body, start, end) {
  if (typeof body.slice === "function" && typeof body.size === "number") return body.slice(start, end);
  return body.subarray(start, end);
}

async function readError(res) {
  let text = "";
  try {
    text = await res.text();
  } catch {
    text = "";
  }
  let message = text;
  try {
    const data = JSON.parse(text);
    message = (data.error && (data.error.message || data.error)) || data.error || text;
  } catch {
    /* plain text */
  }
  const error = new Error(typeof message === "string" && message ? message : `Blob upload failed (${res.status})`);
  error.status = res.status;
  return error;
}

async function blobRequest(url, { method, token, headers, body }) {
  const storeId = storeIdFromClientToken(token);
  const res = await fetch(url, {
    method,
    body,
    headers: {
      authorization: `Bearer ${token}`,
      "x-vercel-blob-store-id": storeId,
      "x-api-version": "13",
      "x-api-blob-request-attempt": "0",
      "x-vercel-blob-access": "public",
      ...headers,
    },
  });
  if (!res.ok) throw await readError(res);
  return res.json();
}

function apiUrl(pathname, kind) {
  const params = new URLSearchParams({ pathname });
  const base = blobApiBase();
  if (kind === "mpu") return `${base}/mpu?${params.toString()}`;
  return `${base}/?${params.toString()}`;
}

async function putSingle({ token, pathname, body, contentType }) {
  return blobRequest(apiUrl(pathname, "put"), {
    method: "PUT",
    token,
    body,
    headers: { "x-content-type": contentType },
  });
}

async function putMultipart({ token, pathname, body, contentType, partSize }) {
  const created = await blobRequest(apiUrl(pathname, "mpu"), {
    method: "POST",
    token,
    headers: {
      "x-mpu-action": "create",
      "x-content-type": contentType,
    },
  });
  const key = created.key;
  const uploadId = created.uploadId;
  if (!key || !uploadId) throw new Error("Blob multipart create did not return key and uploadId");
  const size = bodySize(body);
  const parts = [];
  let partNumber = 1;
  for (let start = 0; start < size; start += partSize) {
    const end = Math.min(start + partSize, size);
    const chunk = sliceBody(body, start, end);
    const uploaded = await blobRequest(apiUrl(pathname, "mpu"), {
      method: "POST",
      token,
      body: chunk,
      headers: {
        "x-mpu-action": "upload",
        "x-mpu-key": encodeURIComponent(key),
        "x-mpu-upload-id": uploadId,
        "x-mpu-part-number": String(partNumber),
        "x-content-type": contentType,
      },
    });
    if (!uploaded.etag) throw new Error(`Blob part ${partNumber} did not return an etag`);
    parts.push({ partNumber, etag: uploaded.etag });
    partNumber += 1;
  }
  return blobRequest(apiUrl(pathname, "mpu"), {
    method: "POST",
    token,
    body: JSON.stringify(parts),
    headers: {
      "content-type": "application/json",
      "x-mpu-action": "complete",
      "x-mpu-key": encodeURIComponent(key),
      "x-mpu-upload-id": uploadId,
      "x-content-type": contentType,
    },
  });
}

export async function uploadToBlobStore({ token, pathname, body, contentType, multipart, partSize }) {
  if (multipart) return putMultipart({ token, pathname, body, contentType, partSize: partSize || DEFAULT_PART_SIZE });
  return putSingle({ token, pathname, body, contentType });
}

export async function uploadVideoFile({
  file,
  filename,
  contentType,
  handleUploadUrl,
  headers,
  partSize,
  onProgress,
}) {
  const pathname = filename.startsWith("videos/") ? filename : `videos/${filename}`;
  const size = bodySize(file);
  if (!size) throw new Error("The video file is empty");
  const usePart = partSize || DEFAULT_PART_SIZE;
  const multipart = size > usePart;
  const tokenRes = await fetch(handleUploadUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(headers || {}),
    },
    body: JSON.stringify({
      type: "blob.generate-client-token",
      payload: { pathname, clientPayload: null, multipart },
    }),
  });
  let tokenBody = null;
  try {
    tokenBody = await tokenRes.json();
  } catch {
    tokenBody = null;
  }
  if (!tokenRes.ok) {
    const error = new Error((tokenBody && tokenBody.error) || "Could not start the upload");
    error.status = tokenRes.status;
    error.body = tokenBody;
    throw error;
  }
  if (onProgress) onProgress({ loaded: 0, total: size, percentage: 0 });
  if (tokenBody.mode === "local") {
    const base = typeof location !== "undefined" ? new URL(handleUploadUrl, location.href) : new URL(handleUploadUrl);
    const uploadUrl = new URL(tokenBody.uploadUrl, base);
    uploadUrl.searchParams.set("pathname", pathname);
    const putRes = await fetch(uploadUrl, {
      method: "PUT",
      headers: {
        "content-type": contentType,
        authorization: `Bearer ${tokenBody.clientToken}`,
        ...(headers || {}),
      },
      body: file,
    });
    let putBody = null;
    try {
      putBody = await putRes.json();
    } catch {
      putBody = null;
    }
    if (!putRes.ok) {
      const error = new Error((putBody && putBody.error) || "Upload failed");
      error.status = putRes.status;
      error.body = putBody;
      throw error;
    }
    if (onProgress) onProgress({ loaded: size, total: size, percentage: 100 });
    return putBody;
  }
  const result = await uploadToBlobStore({
    token: tokenBody.clientToken,
    pathname,
    body: file,
    contentType,
    multipart,
    partSize: usePart,
  });
  if (onProgress) onProgress({ loaded: size, total: size, percentage: 100 });
  return result;
}

export const BLOB_PART_SIZE = DEFAULT_PART_SIZE;
