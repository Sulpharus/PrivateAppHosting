interface Crc32WasmExports {
  memory: WebAssembly.Memory;
  crc32: (ptr: number, len: number) => number;
}

// Precomputed IEEE 802.3 CRC32 table for synchronous use while WASM loads or in non-WASM runtimes.
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let bit = 0; bit < 8; bit += 1) {
    c = (c & 1) !== 0 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

export function crc32Fallback(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

let wasmExports: Crc32WasmExports | null = null;
let loadPromise: Promise<boolean> | null = null;

/**
 * Instantiates the bundled CRC32 WebAssembly module from raw bytes (used by both browser loader and unit tests).
 */
export async function initCrc32FromBytes(bytes: BufferSource): Promise<boolean> {
  const instantiated = await WebAssembly.instantiate(bytes);
  const instance = 'instance' in instantiated ? instantiated.instance : instantiated;
  const exportsObj = instance.exports as unknown as Crc32WasmExports;
  if (
    typeof exportsObj.crc32 !== 'function' ||
    !(exportsObj.memory instanceof WebAssembly.Memory)
  ) {
    return false;
  }
  wasmExports = exportsObj;
  return true;
}

/**
 * Lazily fetches and instantiates the bundled CRC32 WebAssembly binary.
 * Returns true if WASM is active, false if falling back to the JS table implementation.
 */
export function loadCrc32Wasm(): Promise<boolean> {
  if (wasmExports) return Promise.resolve(true);
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    try {
      const wasmUrl = new URL('./crc32.wasm', import.meta.url).href;
      const response = await fetch(wasmUrl);
      if (!response.ok) return false;
      const buffer = await response.arrayBuffer();
      return await initCrc32FromBytes(buffer);
    } catch {
      return false;
    }
  })();

  return loadPromise;
}

export function isCrc32WasmReady(): boolean {
  return wasmExports !== null;
}

/**
 * Computes IEEE 802.3 CRC32 using WebAssembly when loaded, growing linear memory as needed.
 */
export function computeCrc32(data: Uint8Array): number {
  if (!wasmExports) {
    return crc32Fallback(data);
  }
  const neededBytes = data.byteLength;
  const currentBytes = wasmExports.memory.buffer.byteLength;
  if (neededBytes > currentBytes) {
    const pagesNeeded = Math.ceil((neededBytes - currentBytes) / 65536);
    try {
      wasmExports.memory.grow(pagesNeeded);
    } catch {
      return crc32Fallback(data);
    }
  }
  const view = new Uint8Array(wasmExports.memory.buffer, 0, neededBytes);
  view.set(data);
  return wasmExports.crc32(0, neededBytes) >>> 0;
}
