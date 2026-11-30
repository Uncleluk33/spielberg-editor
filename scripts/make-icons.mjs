import { deflateSync } from "node:zlib";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function chunk(tag, data) {
  const type = Buffer.from(tag);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([type, data])) >>> 0, 0);
  return Buffer.concat([length, type, data, crc]);
}

const table = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  table[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function png(size, pixel) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  let offset = 0;
  for (let y = 0; y < size; y++) {
    raw[offset++] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x / (size - 1), y / (size - 1));
      raw[offset++] = r;
      raw[offset++] = g;
      raw[offset++] = b;
      raw[offset++] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const bg = [17, 19, 22, 255];
const accent = [61, 139, 253, 255];
const white = [232, 234, 237, 255];

function icon(maskable) {
  return (u, v) => {
    const margin = maskable ? 0.18 : 0.08;
    const x0 = margin;
    const y0 = margin;
    const x1 = 1 - margin;
    const y1 = 1 - margin;
    const radius = maskable ? 0.12 : 0.1;
    let dx = 0;
    let dy = 0;
    if (u < x0 + radius) dx = x0 + radius - u;
    else if (u > x1 - radius) dx = u - (x1 - radius);
    if (v < y0 + radius) dy = y0 + radius - v;
    else if (v > y1 - radius) dy = v - (y1 - radius);
    if (dx * dx + dy * dy > radius * radius) return bg;
    const hole = (u > x0 + 0.06 && u < x0 + 0.12) || (u > x1 - 0.12 && u < x1 - 0.06);
    const rows = [0.32, 0.44, 0.56, 0.68];
    if (hole && rows.some((row) => Math.abs(v - row) < 0.028)) return bg;
    const arm = 0.12;
    const thick = 0.018;
    const corners = [
      [0.36, 0.34, 1, 1],
      [0.64, 0.34, -1, 1],
      [0.36, 0.66, 1, -1],
      [0.64, 0.66, -1, -1],
    ];
    for (const [cx, cy, sx, sy] of corners) {
      const lx = (u - cx) * sx;
      const ly = (v - cy) * sy;
      const horizontal = lx >= -thick && lx <= arm && Math.abs(ly) <= thick;
      const vertical = ly >= -thick && ly <= arm && Math.abs(lx) <= thick;
      if (horizontal || vertical) return white;
    }
    return accent;
  };
}

await mkdir(path.join(root, "icons"), { recursive: true });
await writeFile(path.join(root, "icons/icon-192.png"), png(192, icon(false)));
await writeFile(path.join(root, "icons/icon-512.png"), png(512, icon(false)));
await writeFile(path.join(root, "icons/icon-maskable.png"), png(512, icon(true)));
await writeFile(path.join(root, "icons/apple-touch-icon.png"), png(180, icon(false)));
