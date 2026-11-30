const MAX_MOOV = 32 * 1024 * 1024;

function readU32(buf, offset) {
  if (offset < 0 || offset + 4 > buf.length) return null;
  return buf.readUInt32BE(offset);
}

function readU64(buf, offset) {
  if (offset < 0 || offset + 8 > buf.length) return null;
  return Number(buf.readBigUInt64BE(offset));
}

function atomHeader(buf, offset) {
  const size32 = readU32(buf, offset);
  if (size32 === null || offset + 8 > buf.length) return null;
  const type = buf.toString("latin1", offset + 4, offset + 8);
  if (size32 === 1) {
    const wide = readU64(buf, offset + 8);
    if (wide === null) return null;
    return { type, header: 16, size: wide };
  }
  return { type, header: 8, size: size32 };
}

function walk(buf, start, end, visit) {
  let offset = start;
  let guard = 0;
  while (offset + 8 <= end && guard < 10000) {
    guard += 1;
    const header = atomHeader(buf, offset);
    if (!header || header.size < header.header) break;
    const next = offset + header.size;
    if (next > end || next <= offset) break;
    visit(header.type, offset + header.header, next);
    offset = next;
  }
}

function parseMvhd(buf, start, end) {
  const version = buf[start];
  if (version === 0) {
    const timescale = readU32(buf, start + 12);
    const duration = readU32(buf, start + 16);
    if (!timescale) return null;
    return { timescale, duration };
  }
  if (version === 1) {
    const timescale = readU32(buf, start + 20);
    const duration = readU64(buf, start + 24);
    if (!timescale || duration === null) return null;
    return { timescale, duration };
  }
  return null;
}

function parseMdhd(buf, start) {
  const version = buf[start];
  if (version === 0) {
    const timescale = readU32(buf, start + 12);
    const duration = readU32(buf, start + 16);
    if (!timescale) return null;
    return { timescale, duration };
  }
  if (version === 1) {
    const timescale = readU32(buf, start + 20);
    const duration = readU64(buf, start + 24);
    if (!timescale || duration === null) return null;
    return { timescale, duration };
  }
  return null;
}

function parseHdlr(buf, start) {
  if (start + 12 > buf.length) return "";
  return buf.toString("latin1", start + 8, start + 12);
}

function parseStts(buf, start, end) {
  const count = readU32(buf, start + 4);
  if (count === null) return [];
  const entries = [];
  let offset = start + 8;
  for (let i = 0; i < count && offset + 8 <= end; i++) {
    const sampleCount = readU32(buf, offset);
    const delta = readU32(buf, offset + 4);
    if (sampleCount === null || delta === null) break;
    entries.push({ count: sampleCount, delta });
    offset += 8;
  }
  return entries;
}

function parseTkhdSize(buf, start) {
  const version = buf[start];
  const widthOffset = version === 1 ? 88 : 76;
  const width = readU32(buf, start + widthOffset);
  const height = readU32(buf, start + widthOffset + 4);
  if (width === null || height === null) return null;
  return { width: width >> 16, height: height >> 16 };
}

function parseStsdCodec(buf, start, end) {
  const count = readU32(buf, start + 4);
  if (!count) return null;
  const entry = start + 8;
  if (entry + 8 > end) return null;
  const format = buf.toString("latin1", entry + 4, entry + 8);
  return format.replace(/\0/g, "") || null;
}

const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl", "edts"]);

function walkAll(buf, start, end, visit) {
  walk(buf, start, end, (type, childStart, childEnd) => {
    visit(type, childStart, childEnd);
    if (CONTAINERS.has(type)) walkAll(buf, childStart, childEnd, visit);
  });
}

function inspectMoov(payload) {
  let movie = null;
  const tracks = [];
  walk(payload, 0, payload.length, (type, start, end) => {
    if (type === "mvhd") movie = parseMvhd(payload, start, end);
    if (type !== "trak") return;
    const track = { handler: "", mdhd: null, stts: [], size: null, codec: null };
    walkAll(payload, start, end, (ttype, tstart, tend) => {
      if (ttype === "tkhd" && !track.size) track.size = parseTkhdSize(payload, tstart);
      if (ttype === "hdlr" && !track.handler) track.handler = parseHdlr(payload, tstart);
      if (ttype === "mdhd" && !track.mdhd) track.mdhd = parseMdhd(payload, tstart);
      if (ttype === "stts" && track.stts.length === 0) track.stts = parseStts(payload, tstart, tend);
      if (ttype === "stsd" && !track.codec) track.codec = parseStsdCodec(payload, tstart, tend);
    });
    tracks.push(track);
  });
  return { movie, tracks };
}

function saneRate(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 1000;
}

function metaFromMoov(info) {
  const video = info.tracks.find((track) => track.handler === "vide") || null;
  const mdhd = video && video.mdhd;
  const movie = info.movie;
  let duration = null;
  if (mdhd && mdhd.timescale && mdhd.duration > 0) duration = mdhd.duration / mdhd.timescale;
  else if (movie && movie.timescale && movie.duration > 0) duration = movie.duration / movie.timescale;

  let frames = 0;
  let ticks = 0;
  const stts = (video && video.stts) || [];
  for (const entry of stts) {
    frames += entry.count;
    ticks += entry.count * entry.delta;
  }
  const timescale = mdhd ? mdhd.timescale : movie ? movie.timescale : 0;
  let fps = null;
  let fpsSource = "default";
  if (video && stts.length === 1 && stts[0].delta > 0 && timescale) {
    fps = timescale / stts[0].delta;
    fpsSource = "stts";
  } else if (video && ticks > 0 && frames > 0 && timescale) {
    fps = (frames * timescale) / ticks;
    fpsSource = "stts";
  }
  if (!saneRate(fps)) {
    fps = 30;
    fpsSource = "default";
  }
  let nbFrames = frames > 0 ? frames : null;
  if (nbFrames === null && duration && fps) nbFrames = Math.round(duration * fps);
  const width = video && video.size ? video.size.width : null;
  const height = video && video.size ? video.size.height : null;
  return {
    fps,
    fps_source: fpsSource,
    duration,
    width: width || null,
    height: height || null,
    nb_frames: nbFrames,
    codec: video && video.codec ? video.codec : null,
  };
}

async function findMoov(read, size) {
  let pos = 0;
  let guard = 0;
  while (pos + 8 <= size && guard < 32) {
    guard += 1;
    const headerBuf = await read(pos, Math.min(size - 1, pos + 15));
    const header = atomHeader(headerBuf, 0);
    if (!header) return null;
    if (header.size === 0) header.size = size - pos;
    if (header.size < header.header) return null;
    if (header.size > size - pos) return null;
    if (header.type === "moov") {
      if (header.size > MAX_MOOV) return null;
      const buf = await read(pos, pos + header.size - 1);
      if (buf.length < header.size) return null;
      return buf.subarray(header.header, header.size);
    }
    pos += header.size;
  }
  return null;
}

export function defaultMeta() {
  return {
    fps: 30,
    fps_source: "default",
    duration: null,
    width: null,
    height: null,
    nb_frames: null,
    codec: null,
  };
}

export async function probeVideo(read, size) {
  if (!size || size < 16) return defaultMeta();
  try {
    const moov = await findMoov(read, size);
    if (!moov) return defaultMeta();
    return metaFromMoov(inspectMoov(moov));
  } catch {
    return defaultMeta();
  }
}
