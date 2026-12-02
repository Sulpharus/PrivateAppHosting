import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vitest';
import {
  buildChannelTopic,
  buildShareLink,
  deriveSafetyCode,
  extractCodeFromSearch,
  formatCodeInput,
  generateTransferCode,
  isValidTransferCode,
  normalizeCode,
} from './code';
import { computeCrc32, crc32Fallback, initCrc32FromBytes, isCrc32WasmReady } from './crc32';
import { fileExtensionLabel, formatBytes, formatEta, formatPercent } from './format';
import { base64ToBytes, bytesToBase64, decodeChunkFrame, encodeChunkFrame } from './framing';
import {
  BlobChunkSink,
  type ControlMessage,
  type ReadableFileSource,
  type ReceivedFileResult,
  ReceiverSession,
  SenderSession,
  type TransferSnapshot,
  type TransferTransport,
  type TransportMode,
} from './protocol';

function createMemorySource(
  name: string,
  data: Uint8Array,
  type = 'application/octet-stream',
): ReadableFileSource {
  return {
    name,
    size: data.byteLength,
    type,
    lastModified: 1700000000000,
    slice(start: number, end: number) {
      const sub = data.slice(start, end);
      return {
        async arrayBuffer() {
          return sub.buffer.slice(sub.byteOffset, sub.byteOffset + sub.byteLength);
        },
      };
    },
  };
}

function createLinkedTransports(options?: {
  chunkSize?: number;
  corruptOnceAtByte?: number;
  dropOnceAtByte?: number;
}): {
  sender: TransferTransport;
  receiver: TransferTransport;
  triggerReconnect: (nextMode: TransportMode) => void;
} {
  const chunkSize = options?.chunkSize ?? 1024;
  let mode: TransportMode = 'direct';
  let open = true;
  let corruptedOnce = false;
  let droppedOnce = false;

  let senderCtrlCb: ((m: ControlMessage) => void) | null = null;
  let receiverCtrlCb: ((m: ControlMessage) => void) | null = null;
  let receiverBinCb: ((b: ArrayBuffer) => void) | null = null;
  let senderStateCb: ((s: 'open' | 'reconnecting' | 'closed', m: TransportMode) => void) | null =
    null;
  let receiverStateCb: ((s: 'open' | 'reconnecting' | 'closed', m: TransportMode) => void) | null =
    null;

  const sender: TransferTransport = {
    get mode() {
      return mode;
    },
    get chunkSize() {
      return chunkSize;
    },
    get windowSize() {
      return 8;
    },
    isOpen: () => open,
    getBufferedAmount: () => 0,
    async sendControl(msg) {
      if (!open) return;
      queueMicrotask(() => receiverCtrlCb?.(msg));
    },
    async sendBinary(buf) {
      if (!open) throw new Error('closed');
      const copy = buf.slice(0);
      const frame = decodeChunkFrame(copy);
      if (
        frame &&
        options?.dropOnceAtByte !== undefined &&
        !droppedOnce &&
        frame.byteOffset >= options.dropOnceAtByte
      ) {
        droppedOnce = true;
        open = false;
        senderStateCb?.('reconnecting', mode);
        receiverStateCb?.('reconnecting', mode);
        setTimeout(() => {
          mode = 'relay';
          open = true;
          senderStateCb?.('open', mode);
          receiverStateCb?.('open', mode);
        }, 25);
        throw new Error('simulated outage');
      }
      if (
        frame &&
        options?.corruptOnceAtByte !== undefined &&
        !corruptedOnce &&
        frame.byteOffset >= options.corruptOnceAtByte &&
        copy.byteLength > 16
      ) {
        corruptedOnce = true;
        const view = new Uint8Array(copy);
        view[16] ^= 0xff;
      }
      queueMicrotask(() => receiverBinCb?.(copy));
    },
    onControl(cb) {
      senderCtrlCb = cb;
    },
    onBinary() {},
    onStateChange(cb) {
      senderStateCb = cb;
    },
    onSafetyCode() {},
    async close() {
      open = false;
    },
  };

  const receiver: TransferTransport = {
    get mode() {
      return mode;
    },
    get chunkSize() {
      return chunkSize;
    },
    get windowSize() {
      return 8;
    },
    isOpen: () => open,
    getBufferedAmount: () => 0,
    async sendControl(msg) {
      if (!open) return;
      queueMicrotask(() => senderCtrlCb?.(msg));
    },
    async sendBinary() {},
    onControl(cb) {
      receiverCtrlCb = cb;
    },
    onBinary(cb) {
      receiverBinCb = cb;
    },
    onStateChange(cb) {
      receiverStateCb = cb;
    },
    onSafetyCode() {},
    async close() {
      open = false;
    },
  };

  return {
    sender,
    receiver,
    triggerReconnect(nextMode: TransportMode) {
      open = false;
      senderStateCb?.('reconnecting', mode);
      receiverStateCb?.('reconnecting', mode);
      mode = nextMode;
      open = true;
      senderStateCb?.('open', mode);
      receiverStateCb?.('open', mode);
    },
  };
}

test('transfer code generation, normalisation, validation, and share links', () => {
  const code = generateTransferCode();
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(isValidTransferCode(code), true);
  assert.equal(normalizeCode(`  ${code.toLowerCase()} `), code.replace('-', ''));
  assert.equal(formatCodeInput('k7m49px2'), 'K7M4-9PX2');
  assert.equal(isValidTransferCode('0000-1111'), false);
  assert.equal(isValidTransferCode('ABC-123'), false);
  assert.equal(buildChannelTopic('k7m4-9px2'), 'dt-K7M49PX2');

  const safetyA = deriveSafetyCode('K7M4-9PX2', 'peer-a', 'peer-b');
  const safetyB = deriveSafetyCode('k7m49px2', 'peer-a', 'peer-b');
  assert.equal(safetyA, safetyB);
  assert.match(safetyA, /^\d{4}$/);

  const link = buildShareLink('https://data-transport.mininode.app', '/', 'K7M4-9PX2');
  assert.equal(extractCodeFromSearch(new URL(link).search), 'K7M4-9PX2');
  assert.equal(extractCodeFromSearch('?code=invalid'), null);
});

test('WebAssembly CRC32 matches IEEE 802.3 vector and JS fallback', async () => {
  const wasmBytes = fs.readFileSync(path.resolve('src/transfer/crc32.wasm'));
  const ok = await initCrc32FromBytes(wasmBytes);
  assert.equal(ok, true);
  assert.equal(isCrc32WasmReady(), true);

  const vec = new TextEncoder().encode('123456789');
  assert.equal(computeCrc32(vec), 0xcbf43926);
  assert.equal(crc32Fallback(vec), 0xcbf43926);
  assert.equal(computeCrc32(new Uint8Array(0)), 0x00000000);

  const large = new Uint8Array(160 * 1024);
  for (let i = 0; i < large.length; i += 1) large[i] = (i * 31) & 0xff;
  assert.equal(computeCrc32(large), crc32Fallback(large));
});

test('binary chunk framing supports >4GB offsets and base64 relay round-trip', () => {
  const payload = new Uint8Array([1, 2, 3, 250, 251, 252]);
  const bigOffset = 5 * 1024 * 1024 * 1024 + 42;
  const encoded = encodeChunkFrame({
    fileIndex: 3,
    byteOffset: bigOffset,
    crc32: 0x12345678,
    payload,
  });
  const decoded = decodeChunkFrame(encoded);
  assert.ok(decoded);
  assert.equal(decoded.fileIndex, 3);
  assert.equal(decoded.byteOffset, bigOffset);
  assert.equal(decoded.crc32, 0x12345678);
  assert.deepEqual(Array.from(decoded.payload), Array.from(payload));

  const b64 = bytesToBase64(payload);
  assert.deepEqual(Array.from(base64ToBytes(b64)), Array.from(payload));
});

test('locale-aware formatters respect de-DE and en-GB', () => {
  assert.equal(formatBytes(0, 'de-DE'), '0 B');
  assert.equal(formatBytes(1536, 'de-DE'), '1,5 KB');
  assert.equal(formatBytes(1536, 'en-GB'), '1.5 KB');
  assert.equal(formatPercent(0.61, 'en-GB'), '61%');
  assert.equal(formatEta(75, 'en-GB'), '1 min 15 s');
  assert.equal(fileExtensionLabel('archive.tar.gz'), 'GZ');
  assert.equal(fileExtensionLabel('README'), 'FILE');
});

test('multi-file transfer recovers from packet corruption and mid-transfer outage without resetting', async () => {
  const fileA = new Uint8Array(6500);
  for (let i = 0; i < fileA.length; i += 1) fileA[i] = (i * 17 + 3) & 0xff;
  const fileEmpty = new Uint8Array(0);
  const fileB = new Uint8Array(4200);
  for (let i = 0; i < fileB.length; i += 1) fileB[i] = (i * 7 + 11) & 0xff;

  const { sender: senderTx, receiver: receiverTx } = createLinkedTransports({
    chunkSize: 1024,
    corruptOnceAtByte: 1024,
    dropOnceAtByte: 3072,
  });

  const sink = new BlobChunkSink();
  const receivedFiles: ReceivedFileResult[] = [];
  let sawReconnecting = false;
  let lastSenderSnap: TransferSnapshot | null = null;
  let lastReceiverSnap: TransferSnapshot | null = null;

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Transfer timed out')), 4000);
    const receiver = new ReceiverSession(
      'K7M4-9PX2',
      receiverTx,
      sink,
      (snap) => {
        lastReceiverSnap = snap;
        if (snap.phase === 'reconnecting') sawReconnecting = true;
        if (snap.phase === 'completed') {
          clearTimeout(timer);
          void receiver.close();
          resolve();
        }
      },
      (file) => receivedFiles.push(file),
    );

    const sender = new SenderSession(
      'K7M4-9PX2',
      [
        createMemorySource('report.bin', fileA),
        createMemorySource('empty.txt', fileEmpty, 'text/plain'),
        createMemorySource('photo.bin', fileB),
      ],
      senderTx,
      (snap) => {
        lastSenderSnap = snap;
        if (snap.phase === 'completed') {
          void sender.close();
        }
      },
    );
  });

  assert.equal(sawReconnecting, true, 'should have entered reconnecting state during outage');
  assert.equal(receivedFiles.length, 3);
  assert.ok(lastReceiverSnap && (lastReceiverSnap as TransferSnapshot).retransmits >= 1);
  assert.ok(lastSenderSnap && (lastSenderSnap as TransferSnapshot).transportMode === 'relay');

  const outA = new Uint8Array(await receivedFiles[0].blob!.arrayBuffer());
  const outEmpty = new Uint8Array(await receivedFiles[1].blob!.arrayBuffer());
  const outB = new Uint8Array(await receivedFiles[2].blob!.arrayBuffer());

  assert.deepEqual(Array.from(outA), Array.from(fileA));
  assert.equal(outEmpty.byteLength, 0);
  assert.deepEqual(Array.from(outB), Array.from(fileB));
});

test('i18n packages de.json and en.json have identical keys, order, and placeholders', () => {
  const de = JSON.parse(fs.readFileSync(path.resolve('public/i18n/de.json'), 'utf8')) as Record<
    string,
    unknown
  >;
  const en = JSON.parse(fs.readFileSync(path.resolve('public/i18n/en.json'), 'utf8')) as Record<
    string,
    unknown
  >;

  assert.deepEqual(Object.keys(de), Object.keys(en));

  const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

  for (const key of Object.keys(de)) {
    const dv = de[key];
    const ev = en[key];
    assert.equal(typeof dv, typeof ev, `type mismatch for ${key}`);
    if (typeof dv === 'string' && typeof ev === 'string') {
      assert.deepEqual(placeholders(dv), placeholders(ev), `placeholder mismatch for ${key}`);
    } else if (typeof dv === 'object' && dv !== null && typeof ev === 'object' && ev !== null) {
      const dObj = dv as Record<string, string>;
      const eObj = ev as Record<string, string>;
      assert.deepEqual(
        Object.keys(dObj).sort(),
        Object.keys(eObj).sort(),
        `plural keys mismatch for ${key}`,
      );
      for (const form of Object.keys(dObj)) {
        assert.deepEqual(
          placeholders(dObj[form]),
          placeholders(eObj[form]),
          `plural placeholder mismatch for ${key}.${form}`,
        );
      }
    }
  }
});
