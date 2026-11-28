// Generates placeholder PNG icons (blue square with a white "book" block). No dependencies.
// Replace icons/*.png with real artwork before publishing.
import fs from "node:fs";
import zlib from "node:zlib";

function crc32(buf) {
  let c, crc = ~0;
  for (let i = 0; i < buf.length; i++) {
    c = (crc ^ buf[i]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return ~crc >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const inBook = x > size * 0.28 && x < size * 0.72 && y > size * 0.22 && y < size * 0.78 && Math.abs(x - size / 2) > size * 0.02;
      const o = y * (size * 3 + 1) + 1 + x * 3;
      const [r, g, b] = inBook ? [244, 237, 228] : [0x5a, 0x1e, 0x2b];
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0)),
  ]);
}
fs.mkdirSync("icons", { recursive: true });
for (const s of [192, 512]) fs.writeFileSync(`icons/icon-${s}.png`, png(s));
console.log("Wrote icons/icon-192.png and icons/icon-512.png");
