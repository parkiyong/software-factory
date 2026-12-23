import crypto from "node:crypto";
import zlib from "node:zlib";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface ReencodedPng {
  bytes: Uint8Array;
  width: number;
  height: number;
  sha256: string;
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.byteLength, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function bytesPerPixel(colorType: number, bitDepth: number): number | null {
  const channels =
    colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  if (channels === 0) return null;
  if (bitDepth !== 1 && bitDepth !== 2 && bitDepth !== 4 && bitDepth !== 8 && bitDepth !== 16) return null;
  return (channels * bitDepth) / 8;
}

/**
 * Strictly validates and re-encodes a PNG image keeping only IHDR, optional PLTE/tRNS,
 * re-deflated pixel IDAT, and IEND — stripping metadata chunks and any trailing bytes.
 */
export function reencodePng(
  input: Uint8Array,
  limits = { maxBytes: 4 * 1024 * 1024, maxWidth: 4096, maxHeight: 4096 },
): ReencodedPng {
  const buf = Buffer.from(input);
  if (buf.byteLength > limits.maxBytes) {
    throw new Error(`PNG exceeds ${limits.maxBytes} bytes`);
  }
  if (buf.byteLength < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("invalid PNG signature");
  }

  let offset = 8;
  let ihdr: Buffer | null = null;
  let plte: Buffer | null = null;
  let trns: Buffer | null = null;
  const idatParts: Buffer[] = [];
  let sawIend = false;

  while (offset + 8 <= buf.byteLength) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const crcEnd = dataEnd + 4;
    if (crcEnd > buf.byteLength) throw new Error("truncated PNG chunk");
    const data = buf.subarray(dataStart, dataEnd);
    const expectedCrc = buf.readUInt32BE(dataEnd);
    if (crc32(buf.subarray(offset + 4, dataEnd)) !== expectedCrc) {
      throw new Error(`CRC mismatch in ${type} chunk`);
    }
    if (type === "IHDR") {
      if (length !== 13 || ihdr !== null) throw new Error("invalid IHDR chunk");
      ihdr = Buffer.from(data);
    } else if (type === "PLTE") {
      plte = Buffer.from(data);
    } else if (type === "tRNS") {
      trns = Buffer.from(data);
    } else if (type === "IDAT") {
      idatParts.push(data);
    } else if (type === "IEND") {
      sawIend = true;
      break;
    }
    offset = crcEnd;
  }

  if (!ihdr || !sawIend || idatParts.length === 0) {
    throw new Error("missing required PNG chunks");
  }

  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  const bitDepth = ihdr[8]!;
  const colorType = ihdr[9]!;
  const interlace = ihdr[12]!;

  if (width === 0 || height === 0 || width > limits.maxWidth || height > limits.maxHeight) {
    throw new Error(`PNG dimensions ${width}x${height} out of bounds`);
  }
  if (interlace !== 0) {
    throw new Error("interlaced PNGs are not supported");
  }
  const bpp = bytesPerPixel(colorType, bitDepth);
  if (bpp === null) throw new Error("unsupported PNG colorType/bitDepth");

  const rawPixels = zlib.inflateSync(Buffer.concat(idatParts));
  const rowBytes = Math.ceil(width * bpp);
  const expectedSize = (rowBytes + 1) * height;
  if (rawPixels.byteLength !== expectedSize) {
    throw new Error(`unexpected PNG pixel buffer length: got ${rawPixels.byteLength}, expected ${expectedSize}`);
  }

  const cleanChunks = [PNG_SIGNATURE, makeChunk("IHDR", ihdr)];
  if (plte) cleanChunks.push(makeChunk("PLTE", plte));
  if (trns) cleanChunks.push(makeChunk("tRNS", trns));
  cleanChunks.push(makeChunk("IDAT", zlib.deflateSync(rawPixels)));
  cleanChunks.push(makeChunk("IEND", Buffer.alloc(0)));

  const cleanBytes = Buffer.concat(cleanChunks);
  return {
    bytes: new Uint8Array(cleanBytes),
    width,
    height,
    sha256: crypto.createHash("sha256").update(cleanBytes).digest("hex"),
  };
}
