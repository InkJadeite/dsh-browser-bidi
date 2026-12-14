// png.mjs — dependency-free PNG downscaling for screenshots. WebDriver BiDi
// has no scale parameter and Firefox ignores devicePixelRatio for captures, so
// a large page shot can only be shrunk after the fact. This module decodes the
// common non-interlaced 8-bit RGB/RGBA PNG Firefox returns, box-filters it to
// the requested ratio and re-encodes a valid PNG.
import { deflateSync, inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typeBuffer = Buffer.from(type, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])));
  return Buffer.concat([length, typeBuffer, data, crc]);
}

/** Read the IHDR fields of a PNG buffer. */
export function pngInfo(buffer) {
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(SIGNATURE)) {
    throw new Error('not a PNG image');
  }
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
    bitDepth: buffer[24],
    colorType: buffer[25],
    compression: buffer[26],
    filter: buffer[27],
    interlace: buffer[28],
  };
}

/** Decode the IDAT stream into a flat 8-bit RGB/RGBA pixel buffer. */
function decode(buffer) {
  const info = pngInfo(buffer);
  if (info.bitDepth !== 8 || info.interlace !== 0) {
    throw new Error(`unsupported PNG (bitDepth=${info.bitDepth}, interlace=${info.interlace})`);
  }
  const bpp = info.colorType === 6 ? 4 : info.colorType === 2 ? 3 : 0;
  if (!bpp) throw new Error(`unsupported PNG color type ${info.colorType}`);
  const idat = [];
  let offset = 8;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    if (type === 'IDAT') idat.push(buffer.subarray(offset + 8, offset + 8 + length));
    if (type === 'IEND') break;
    offset += 12 + length;
  }
  if (idat.length === 0) throw new Error('PNG has no IDAT data');
  const raw = inflateSync(Buffer.concat(idat));
  const { width, height } = info;
  const stride = width * bpp;
  if (raw.length < height * (stride + 1)) throw new Error('PNG image data is truncated');
  const pixels = Buffer.alloc(stride * height);
  let position = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[position];
    position += 1;
    const row = raw.subarray(position, position + stride);
    position += stride;
    const out = pixels.subarray(y * stride, (y + 1) * stride);
    const previous = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= bpp ? out[x - bpp] : 0;
      const up = previous ? previous[x] : 0;
      const upLeft = previous && x >= bpp ? previous[x - bpp] : 0;
      let value = row[x];
      if (filter === 1) value = (value + left) & 0xff;
      else if (filter === 2) value = (value + up) & 0xff;
      else if (filter === 3) value = (value + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        const predictor = pa <= pb && pa <= pc ? left : (pb <= pc ? up : upLeft);
        value = (value + predictor) & 0xff;
      } else if (filter !== 0) {
        throw new Error(`unsupported PNG filter ${filter}`);
      }
      out[x] = value;
    }
  }
  return { ...info, bpp, pixels };
}

/** Encode an 8-bit RGB/RGBA pixel buffer as a non-interlaced PNG. */
function encode({ width, height, colorType, bpp, pixels }) {
  const stride = width * bpp;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

/**
 * Downscale a PNG by `scale` (0 < scale < 1) with box filtering.
 * @returns {{buffer: Buffer, width: number, height: number, sourceWidth: number, sourceHeight: number}}
 */
export function downscalePng(buffer, scale) {
  const ratio = Math.max(0.01, Math.min(1, Number(scale) || 1));
  const decoded = decode(buffer);
  const width = Math.max(1, Math.round(decoded.width * ratio));
  const height = Math.max(1, Math.round(decoded.height * ratio));
  if (width === decoded.width && height === decoded.height) {
    return { buffer, width, height, sourceWidth: decoded.width, sourceHeight: decoded.height };
  }
  const { bpp, pixels } = decoded;
  const out = Buffer.alloc(width * height * bpp);
  const scaleX = decoded.width / width;
  const scaleY = decoded.height / height;
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.floor(y * scaleY);
    const y1 = Math.max(y0 + 1, Math.floor((y + 1) * scaleY));
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.floor(x * scaleX);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * scaleX));
      const sums = [0, 0, 0, 0];
      let count = 0;
      for (let sy = y0; sy < y1 && sy < decoded.height; sy += 1) {
        const rowBase = sy * decoded.width * bpp;
        for (let sx = x0; sx < x1 && sx < decoded.width; sx += 1) {
          const base = rowBase + sx * bpp;
          for (let channel = 0; channel < bpp; channel += 1) sums[channel] += pixels[base + channel];
          count += 1;
        }
      }
      const outBase = (y * width + x) * bpp;
      for (let channel = 0; channel < bpp; channel += 1) {
        out[outBase + channel] = Math.round(sums[channel] / Math.max(1, count));
      }
    }
  }
  return {
    buffer: encode({ width, height, colorType: decoded.colorType, bpp, pixels: out }),
    width, height, sourceWidth: decoded.width, sourceHeight: decoded.height,
  };
}
