export function json(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export async function readJson(request, limit = 4_000_000) {
  const declared = Number(request.headers.get("content-length") || "0");
  if (Number.isFinite(declared) && declared > limit) return null;
  let text = "";
  try {
    text = await request.text();
  } catch {
    return null;
  }
  if (text.length > limit) return null;
  if (!text) return null;
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    return data;
  } catch {
    return null;
  }
}

export function errorMessage(error) {
  return error instanceof Error ? error.message : "request failed";
}
