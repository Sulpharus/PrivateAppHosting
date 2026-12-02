// Compact 16-byte binary header for WebRTC DataChannel chunk packets:
// Bytes 0..3:  fileIndex (uint32, big-endian)
// Bytes 4..11: byteOffset (uint64 / BigUint64, big-endian — supports files far beyond 4 GB)
// Bytes 12..15: crc32 (uint32, big-endian)
// Bytes 16..N: raw file payload

export const CHUNK_HEADER_BYTES = 16;

export interface ChunkFrame {
  fileIndex: number;
  byteOffset: number;
  crc32: number;
  payload: Uint8Array;
}

export function encodeChunkFrame(frame: ChunkFrame): ArrayBuffer {
  const total = CHUNK_HEADER_BYTES + frame.payload.byteLength;
  const buffer = new ArrayBuffer(total);
  const view = new DataView(buffer);
  view.setUint32(0, frame.fileIndex >>> 0, false);
  view.setBigUint64(4, BigInt(Math.max(0, Math.floor(frame.byteOffset))), false);
  view.setUint32(12, frame.crc32 >>> 0, false);
  new Uint8Array(buffer, CHUNK_HEADER_BYTES).set(frame.payload);
  return buffer;
}

export function decodeChunkFrame(buffer: ArrayBuffer): ChunkFrame | null {
  if (buffer.byteLength < CHUNK_HEADER_BYTES) return null;
  const view = new DataView(buffer);
  const fileIndex = view.getUint32(0, false);
  const byteOffset = Number(view.getBigUint64(4, false));
  const crc32 = view.getUint32(12, false);
  const payload = new Uint8Array(buffer, CHUNK_HEADER_BYTES);
  return { fileIndex, byteOffset, crc32, payload };
}

/**
 * Encodes binary bytes to base64 for the Realtime relay fallback (TLS to MiniNode).
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/**
 * Decodes base64 string from the WSS firewall relay back into raw bytes.
 */
export function base64ToBytes(encoded: string): Uint8Array {
  const binary = atob(encoded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}
