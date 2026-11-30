const VIDEO_EXT = new Set([".mp4", ".mov", ".m4v", ".webm"]);

const CONTENT_TYPES = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".png": "image/png",
  ".json": "application/json",
};

export function contentTypeForName(name) {
  const base = String(name || "");
  const dot = base.lastIndexOf(".");
  const ext = dot >= 0 ? base.slice(dot).toLowerCase() : "";
  return CONTENT_TYPES[ext] || "application/octet-stream";
}

export function safeVideoFilename(input) {
  if (typeof input !== "string") return "";
  let name = input.replace(/\0/g, "").trim();
  name = name.split(/[/\\]/).pop() || "";
  if (!name || name === "." || name === "..") return "";
  if (name.length > 180) return "";
  if (/[\u0000-\u001f]/.test(name)) return "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "";
  const ext = name.slice(dot).toLowerCase();
  if (!VIDEO_EXT.has(ext)) return "";
  return name;
}

export function videoPathFromFilename(input) {
  if (typeof input !== "string") return "";
  const trimmed = input.trim();
  let name = "";
  if (trimmed.startsWith("videos/")) {
    const rest = trimmed.slice("videos/".length);
    if (!rest || rest.includes("/") || rest.includes("\\")) return "";
    name = safeVideoFilename(rest);
    if (!name || name !== rest) return "";
  } else {
    name = safeVideoFilename(trimmed);
  }
  if (!name) return "";
  return `videos/${name}`;
}

export function videoNameFromQuery(spec) {
  if (typeof spec !== "string") return "";
  const trimmed = spec.trim();
  if (trimmed.startsWith("videos/")) {
    const rest = trimmed.slice("videos/".length);
    if (rest.includes("/") || rest.includes("\\")) return "";
    return safeVideoFilename(rest);
  }
  return safeVideoFilename(trimmed);
}

export function readyPath(videoName) {
  const name = safeVideoFilename(videoName);
  if (!name) return "";
  return `ready/${name}.json`;
}

export function instructionsPath(videoName) {
  const name = safeVideoFilename(videoName);
  if (!name) return "";
  return `instructions/${name}.json`;
}

export function metaPath(videoName) {
  const name = safeVideoFilename(videoName);
  if (!name) return "";
  return `meta/${name}.json`;
}

export function thumbPath(videoName, id) {
  const name = safeVideoFilename(videoName).replace(/[^A-Za-z0-9._-]/g, "_");
  const cleanId = String(id || "").replace(/[^A-Za-z0-9]/g, "");
  if (!name || !cleanId) return "";
  return `thumbs/${name}_${cleanId}.png`;
}

export function isServedFilePath(pathname) {
  if (typeof pathname !== "string") return false;
  if (!pathname || pathname.startsWith("/") || pathname.includes("..") || pathname.includes("\\")) {
    return false;
  }
  if (pathname.startsWith("videos/")) {
    const rest = pathname.slice("videos/".length);
    return Boolean(rest) && !rest.includes("/") && safeVideoFilename(rest) === rest;
  }
  if (pathname.startsWith("thumbs/") && pathname.endsWith(".png")) {
    const rest = pathname.slice("thumbs/".length);
    return rest.length > 4 && !rest.includes("/") && /^[A-Za-z0-9._-]+$/.test(rest);
  }
  return false;
}
