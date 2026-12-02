import { computeCrc32 } from './crc32';
import { decodeChunkFrame, encodeChunkFrame } from './framing';

export type TransportMode = 'negotiating' | 'direct' | 'relay';

export type SessionPhase =
  | 'idle'
  | 'waiting'
  | 'connecting'
  | 'transferring'
  | 'paused'
  | 'reconnecting'
  | 'completed'
  | 'error';

export interface TransferFileMeta {
  index: number;
  name: string;
  size: number;
  mimeType: string;
  lastModified: number;
}

export interface FileProgressState {
  index: number;
  name: string;
  size: number;
  mimeType: string;
  transferredBytes: number;
  status: 'queued' | 'transferring' | 'done';
  savedToDisk?: boolean;
  downloadUrl?: string;
}

export interface TransferSnapshot {
  phase: SessionPhase;
  transportMode: TransportMode;
  code: string;
  safetyCode: string | null;
  files: FileProgressState[];
  totalBytes: number;
  transferredBytes: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  verifiedChunks: number;
  retransmits: number;
  errorKey: string | null;
}

export type ControlMessage =
  | { type: 'MANIFEST'; files: TransferFileMeta[]; safetyCode: string }
  | { type: 'RESUME_FROM'; fileIndex: number; byteOffset: number }
  | { type: 'ACK'; fileIndex: number; byteOffset: number; verifiedChunks: number }
  | { type: 'NACK'; fileIndex: number; byteOffset: number }
  | { type: 'FILE_DONE'; fileIndex: number }
  | { type: 'PAUSE' }
  | { type: 'RESUME' }
  | { type: 'COMPLETE' }
  | { type: 'CANCEL' }
  | { type: 'PING'; ts: number }
  | { type: 'PONG'; ts: number };

export interface TransferTransport {
  readonly mode: TransportMode;
  readonly chunkSize: number;
  readonly windowSize: number;
  isOpen(): boolean;
  getBufferedAmount(): number;
  sendControl(msg: ControlMessage): Promise<void>;
  sendBinary(buffer: ArrayBuffer): Promise<void>;
  onControl(cb: (msg: ControlMessage) => void): void;
  onBinary(cb: (buffer: ArrayBuffer) => void): void;
  onStateChange(cb: (state: 'open' | 'reconnecting' | 'closed', mode: TransportMode) => void): void;
  onSafetyCode(cb: (code: string) => void): void;
  close(): Promise<void>;
}

export interface ReadableFileSource {
  readonly name: string;
  readonly size: number;
  readonly type: string;
  readonly lastModified: number;
  slice(start: number, end: number): Blob | { arrayBuffer: () => Promise<ArrayBuffer> };
}

export interface ReceivedFileResult {
  index: number;
  name: string;
  mimeType: string;
  size: number;
  savedToDisk: boolean;
  blob?: Blob;
}

export interface ChunkSink {
  openFile(meta: TransferFileMeta): Promise<void>;
  writeChunk(fileIndex: number, byteOffset: number, bytes: Uint8Array): Promise<void>;
  finalizeFile(meta: TransferFileMeta): Promise<ReceivedFileResult>;
  abortAll(): Promise<void>;
}

/**
 * Memory-efficient segmented Blob sink for browsers without File System Access API.
 * Consolidates chunks every 8 MiB to keep array sizes small and GC overhead minimal.
 */
export class BlobChunkSink implements ChunkSink {
  private buffers = new Map<
    number,
    { parts: BlobPart[]; pending: Uint8Array<ArrayBuffer>[]; pendingBytes: number }
  >();

  async openFile(meta: TransferFileMeta): Promise<void> {
    if (!this.buffers.has(meta.index)) {
      this.buffers.set(meta.index, { parts: [], pending: [], pendingBytes: 0 });
    }
  }

  async writeChunk(fileIndex: number, _byteOffset: number, bytes: Uint8Array): Promise<void> {
    let entry = this.buffers.get(fileIndex);
    if (!entry) {
      entry = { parts: [], pending: [], pendingBytes: 0 };
      this.buffers.set(fileIndex, entry);
    }
    const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
    copy.set(bytes);
    entry.pending.push(copy);
    entry.pendingBytes += copy.byteLength;
    if (entry.pendingBytes >= 8 * 1024 * 1024) {
      entry.parts.push(new Blob(entry.pending));
      entry.pending = [];
      entry.pendingBytes = 0;
    }
  }

  async finalizeFile(meta: TransferFileMeta): Promise<ReceivedFileResult> {
    const entry = this.buffers.get(meta.index);
    const allParts: BlobPart[] = entry ? [...entry.parts, ...entry.pending] : [];
    const blob = new Blob(allParts, { type: meta.mimeType || 'application/octet-stream' });
    this.buffers.delete(meta.index);
    return {
      index: meta.index,
      name: meta.name,
      mimeType: meta.mimeType,
      size: meta.size,
      savedToDisk: false,
      blob,
    };
  }

  async abortAll(): Promise<void> {
    this.buffers.clear();
  }
}

class SpeedTracker {
  private samples: Array<{ ts: number; bytes: number }> = [];

  record(bytes: number, now = Date.now()): void {
    this.samples.push({ ts: now, bytes });
    const cutoff = now - 3000;
    while (this.samples.length > 2 && this.samples[0].ts < cutoff) {
      this.samples.shift();
    }
  }

  getSpeed(now = Date.now()): number {
    if (this.samples.length < 2) return 0;
    const oldest = this.samples[0];
    const newest = this.samples[this.samples.length - 1];
    if (now - newest.ts > 4000) return 0;
    const dt = (newest.ts - oldest.ts) / 1000;
    if (dt <= 0.05) return 0;
    return Math.max(0, (newest.bytes - oldest.bytes) / dt);
  }

  reset(): void {
    this.samples = [];
  }
}

const MAX_BUFFERED_BYTES = 1024 * 1024;
const ACK_INTERVAL_CHUNKS = 8;

export class SenderSession {
  private readonly code: string;
  private readonly sources: ReadableFileSource[];
  private readonly transport: TransferTransport;
  private readonly onUpdate: (snapshot: TransferSnapshot) => void;

  private phase: SessionPhase = 'waiting';
  private transportMode: TransportMode = 'negotiating';
  private safetyCode: string | null = null;
  private fileProgress: FileProgressState[];
  private totalBytes: number;
  private currentFileIndex = 0;
  private sendOffset = 0;
  private ackedFileIndex = 0;
  private ackedOffset = 0;
  private verifiedChunks = 0;
  private retransmits = 0;
  private paused = false;
  private pumping = false;
  private closed = false;
  private errorKey: string | null = null;
  private speedTracker = new SpeedTracker();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    code: string,
    sources: ReadableFileSource[],
    transport: TransferTransport,
    onUpdate: (snapshot: TransferSnapshot) => void,
  ) {
    this.code = code;
    this.sources = sources;
    this.transport = transport;
    this.onUpdate = onUpdate;
    this.fileProgress = sources.map((f, index) => ({
      index,
      name: f.name,
      size: f.size,
      mimeType: f.type || 'application/octet-stream',
      transferredBytes: 0,
      status: 'queued',
    }));
    this.totalBytes = sources.reduce((sum, f) => sum + f.size, 0);

    this.transport.onSafetyCode((sc) => {
      this.safetyCode = sc;
      this.emit();
    });

    this.transport.onStateChange((state, mode) => {
      this.transportMode = mode;
      if (this.closed || this.phase === 'completed') return;
      if (state === 'open') {
        void this.sendManifest();
      } else if (state === 'reconnecting') {
        if (this.phase === 'transferring' || this.phase === 'paused') {
          this.phase = 'reconnecting';
          this.emit();
        }
      } else if (state === 'closed') {
        this.phase = 'error';
        this.errorKey = 'send.startError';
        this.emit();
      }
    });

    this.transport.onControl((msg) => {
      void this.handleControl(msg);
    });

    this.heartbeatTimer = setInterval(() => {
      if (!this.closed && this.transport.isOpen()) {
        void this.transport.sendControl({ type: 'PING', ts: Date.now() }).catch(() => {});
      }
    }, 2500);

    this.emit();
    if (this.transport.isOpen()) {
      this.transportMode = this.transport.mode;
      void this.sendManifest();
    }
  }

  private async sendManifest(): Promise<void> {
    if (this.closed) return;
    const files: TransferFileMeta[] = this.sources.map((f, index) => ({
      index,
      name: f.name,
      size: f.size,
      mimeType: f.type || 'application/octet-stream',
      lastModified: f.lastModified || Date.now(),
    }));
    await this.transport.sendControl({
      type: 'MANIFEST',
      files,
      safetyCode: this.safetyCode ?? '',
    });
  }

  private async handleControl(msg: ControlMessage): Promise<void> {
    if (this.closed) return;
    switch (msg.type) {
      case 'RESUME_FROM': {
        this.currentFileIndex = Math.max(0, Math.min(msg.fileIndex, this.sources.length));
        this.sendOffset = Math.max(0, msg.byteOffset);
        this.ackedFileIndex = this.currentFileIndex;
        this.ackedOffset = this.sendOffset;
        this.syncFileProgress(this.ackedFileIndex, this.ackedOffset);
        if (this.currentFileIndex >= this.sources.length) {
          this.complete();
          return;
        }
        this.phase = this.paused ? 'paused' : 'transferring';
        this.emit();
        if (!this.paused) {
          void this.pump();
        }
        break;
      }
      case 'ACK': {
        this.ackedFileIndex = msg.fileIndex;
        this.ackedOffset = msg.byteOffset;
        this.verifiedChunks = Math.max(this.verifiedChunks, msg.verifiedChunks);
        this.syncFileProgress(this.ackedFileIndex, this.ackedOffset);
        this.speedTracker.record(this.computeTransferredBytes());
        this.emit();
        if (!this.paused && this.phase === 'transferring') {
          void this.pump();
        }
        break;
      }
      case 'NACK': {
        this.retransmits += 1;
        this.currentFileIndex = msg.fileIndex;
        this.sendOffset = msg.byteOffset;
        this.emit();
        if (!this.paused && this.phase === 'transferring') {
          void this.pump();
        }
        break;
      }
      case 'PAUSE': {
        this.paused = true;
        if (this.phase === 'transferring') {
          this.phase = 'paused';
          this.emit();
        }
        break;
      }
      case 'RESUME': {
        this.paused = false;
        if (this.phase === 'paused') {
          this.phase = 'transferring';
          this.emit();
          void this.pump();
        }
        break;
      }
      case 'COMPLETE': {
        this.complete();
        break;
      }
      case 'CANCEL': {
        this.phase = 'error';
        this.errorKey = 'send.sessionCancelled';
        this.emit();
        await this.close();
        break;
      }
      case 'PING': {
        await this.transport.sendControl({ type: 'PONG', ts: msg.ts }).catch(() => {});
        break;
      }
      default:
        break;
    }
  }

  private async pump(): Promise<void> {
    if (this.pumping || this.closed || this.paused) return;
    this.pumping = true;
    try {
      while (
        !this.closed &&
        !this.paused &&
        this.phase === 'transferring' &&
        this.transport.isOpen()
      ) {
        if (this.currentFileIndex >= this.sources.length) {
          await this.transport.sendControl({ type: 'COMPLETE' });
          this.complete();
          return;
        }

        const source = this.sources[this.currentFileIndex];
        const chunkSize = this.transport.chunkSize;
        const maxInFlightBytes = chunkSize * this.transport.windowSize;

        // Enforce sliding window against receiver ACKs so memory stays flat and packet loss recovers fast.
        if (
          this.currentFileIndex === this.ackedFileIndex &&
          this.sendOffset - this.ackedOffset >= maxInFlightBytes
        ) {
          await delay(10);
          continue;
        }

        // Respect DataChannel backpressure.
        if (this.transport.getBufferedAmount() > MAX_BUFFERED_BYTES) {
          await delay(12);
          continue;
        }

        if (source.size === 0) {
          await this.transport.sendControl({ type: 'FILE_DONE', fileIndex: this.currentFileIndex });
          this.currentFileIndex += 1;
          this.sendOffset = 0;
          continue;
        }

        if (this.sendOffset >= source.size) {
          await this.transport.sendControl({ type: 'FILE_DONE', fileIndex: this.currentFileIndex });
          this.currentFileIndex += 1;
          this.sendOffset = 0;
          continue;
        }

        const end = Math.min(source.size, this.sendOffset + chunkSize);
        const slice = source.slice(this.sendOffset, end);
        const rawBuf = await slice.arrayBuffer();
        const payload = new Uint8Array(rawBuf);
        const crc32 = computeCrc32(payload);
        const frame = encodeChunkFrame({
          fileIndex: this.currentFileIndex,
          byteOffset: this.sendOffset,
          crc32,
          payload,
        });

        // Re-check state after async slice read (NACK or pause may have shifted sendOffset).
        if (
          this.closed ||
          this.paused ||
          this.phase !== 'transferring' ||
          !this.transport.isOpen()
        ) {
          return;
        }

        const expectedOffset = this.sendOffset;
        await this.transport.sendBinary(frame);
        if (this.sendOffset === expectedOffset) {
          this.sendOffset = end;
        }

        // Yield briefly on relay mode to stay gentle on WSS rate limits.
        if (this.transport.mode === 'relay') {
          await delay(15);
        }
      }
    } catch {
      if (!this.closed && this.phase === 'transferring') {
        this.phase = 'reconnecting';
        this.emit();
      }
    } finally {
      this.pumping = false;
    }
  }

  private syncFileProgress(activeFileIndex: number, activeByteOffset: number): void {
    for (let i = 0; i < this.fileProgress.length; i += 1) {
      const f = this.fileProgress[i];
      if (i < activeFileIndex) {
        f.transferredBytes = f.size;
        f.status = 'done';
      } else if (i === activeFileIndex) {
        f.transferredBytes = Math.min(f.size, activeByteOffset);
        f.status = f.transferredBytes >= f.size && f.size > 0 ? 'done' : 'transferring';
      } else {
        f.transferredBytes = 0;
        f.status = 'queued';
      }
    }
  }

  private computeTransferredBytes(): number {
    return this.fileProgress.reduce((sum, f) => sum + f.transferredBytes, 0);
  }

  private complete(): void {
    this.phase = 'completed';
    for (const f of this.fileProgress) {
      f.transferredBytes = f.size;
      f.status = 'done';
    }
    this.emit();
  }

  async pause(): Promise<void> {
    if (this.closed || this.phase !== 'transferring') return;
    this.paused = true;
    this.phase = 'paused';
    this.emit();
    await this.transport.sendControl({ type: 'PAUSE' }).catch(() => {});
  }

  async resume(): Promise<void> {
    if (this.closed || this.phase !== 'paused') return;
    this.paused = false;
    this.phase = 'transferring';
    this.emit();
    await this.transport.sendControl({ type: 'RESUME' }).catch(() => {});
    void this.pump();
  }

  async cancel(): Promise<void> {
    if (this.closed) return;
    await this.transport.sendControl({ type: 'CANCEL' }).catch(() => {});
    await this.close();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    await this.transport.close();
  }

  private emit(): void {
    const transferredBytes = this.computeTransferredBytes();
    const speed = this.phase === 'transferring' ? this.speedTracker.getSpeed() : 0;
    const remaining = Math.max(0, this.totalBytes - transferredBytes);
    const etaSeconds = this.phase === 'completed' ? 0 : speed > 0 ? remaining / speed : null;

    this.onUpdate({
      phase: this.phase,
      transportMode: this.transportMode,
      code: this.code,
      safetyCode: this.safetyCode,
      files: this.fileProgress.map((f) => ({ ...f })),
      totalBytes: this.totalBytes,
      transferredBytes,
      speedBytesPerSec: speed,
      etaSeconds,
      verifiedChunks: this.verifiedChunks,
      retransmits: this.retransmits,
      errorKey: this.errorKey,
    });
  }
}

export class ReceiverSession {
  private readonly code: string;
  private readonly transport: TransferTransport;
  private readonly sink: ChunkSink;
  private readonly onUpdate: (snapshot: TransferSnapshot) => void;
  private readonly onFileReady: (file: ReceivedFileResult) => void;

  private phase: SessionPhase = 'connecting';
  private transportMode: TransportMode = 'negotiating';
  private safetyCode: string | null = null;
  private manifest: TransferFileMeta[] = [];
  private fileProgress: FileProgressState[] = [];
  private totalBytes = 0;
  private expectedFileIndex = 0;
  private expectedOffset = 0;
  private chunksSinceAck = 0;
  private verifiedChunks = 0;
  private retransmits = 0;
  private paused = false;
  private closed = false;
  private errorKey: string | null = null;
  private speedTracker = new SpeedTracker();
  private writeQueue: Promise<void> = Promise.resolve();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private lastNackKey = '';
  private lastNackAt = 0;

  constructor(
    code: string,
    transport: TransferTransport,
    sink: ChunkSink,
    onUpdate: (snapshot: TransferSnapshot) => void,
    onFileReady: (file: ReceivedFileResult) => void,
  ) {
    this.code = code;
    this.transport = transport;
    this.sink = sink;
    this.onUpdate = onUpdate;
    this.onFileReady = onFileReady;

    this.transport.onSafetyCode((sc) => {
      this.safetyCode = sc;
      this.emit();
    });

    this.transport.onStateChange((state, mode) => {
      this.transportMode = mode;
      if (this.closed || this.phase === 'completed') return;
      if (state === 'open') {
        if (this.manifest.length > 0) {
          // Reconnected mid-transfer: tell sender exact byte offset to resume from!
          this.phase = this.paused ? 'paused' : 'transferring';
          this.emit();
          void this.transport.sendControl({
            type: 'RESUME_FROM',
            fileIndex: this.expectedFileIndex,
            byteOffset: this.expectedOffset,
          });
        }
      } else if (state === 'reconnecting') {
        if (this.manifest.length > 0) {
          this.phase = 'reconnecting';
          this.emit();
        }
      } else if (state === 'closed') {
        this.phase = 'error';
        this.errorKey =
          this.manifest.length === 0 ? 'receive.connectError' : 'receive.disconnected';
        this.emit();
      }
    });

    this.transport.onControl((msg) => {
      this.writeQueue = this.writeQueue.then(() => this.handleControl(msg));
    });

    this.transport.onBinary((buf) => {
      this.writeQueue = this.writeQueue.then(() => this.handleBinary(buf));
    });

    this.heartbeatTimer = setInterval(() => {
      if (!this.closed && this.transport.isOpen()) {
        void this.transport.sendControl({ type: 'PING', ts: Date.now() }).catch(() => {});
      }
    }, 2500);

    this.emit();
  }

  private async handleControl(msg: ControlMessage): Promise<void> {
    if (this.closed) return;
    switch (msg.type) {
      case 'MANIFEST': {
        if (this.manifest.length === 0) {
          this.manifest = msg.files;
          this.totalBytes = msg.files.reduce((sum, f) => sum + f.size, 0);
          this.fileProgress = msg.files.map((f) => ({
            index: f.index,
            name: f.name,
            size: f.size,
            mimeType: f.mimeType,
            transferredBytes: 0,
            status: 'queued',
          }));
          if (msg.safetyCode) this.safetyCode = msg.safetyCode;
          if (this.manifest.length > 0) {
            await this.sink.openFile(this.manifest[0]);
            this.fileProgress[0].status = 'transferring';
          }
        }
        this.phase = this.paused ? 'paused' : 'transferring';
        this.emit();
        await this.transport.sendControl({
          type: 'RESUME_FROM',
          fileIndex: this.expectedFileIndex,
          byteOffset: this.expectedOffset,
        });
        break;
      }
      case 'FILE_DONE': {
        if (msg.fileIndex === this.expectedFileIndex && this.manifest[msg.fileIndex]) {
          const meta = this.manifest[msg.fileIndex];
          if (this.expectedOffset >= meta.size) {
            await this.finishCurrentFile();
          } else {
            await this.requestNack(this.expectedFileIndex, this.expectedOffset);
          }
        }
        break;
      }
      case 'PAUSE': {
        this.paused = true;
        if (this.phase === 'transferring') {
          this.phase = 'paused';
          this.emit();
        }
        break;
      }
      case 'RESUME': {
        this.paused = false;
        if (this.phase === 'paused') {
          this.phase = 'transferring';
          this.emit();
          await this.transport.sendControl({
            type: 'RESUME_FROM',
            fileIndex: this.expectedFileIndex,
            byteOffset: this.expectedOffset,
          });
        }
        break;
      }
      case 'COMPLETE': {
        if (this.expectedFileIndex >= this.manifest.length) {
          this.phase = 'completed';
          this.emit();
        } else {
          await this.requestNack(this.expectedFileIndex, this.expectedOffset);
        }
        break;
      }
      case 'CANCEL': {
        this.phase = 'error';
        this.errorKey = 'send.sessionCancelled';
        this.emit();
        await this.close();
        break;
      }
      case 'PING': {
        await this.transport.sendControl({ type: 'PONG', ts: msg.ts }).catch(() => {});
        break;
      }
      default:
        break;
    }
  }

  private async handleBinary(buffer: ArrayBuffer): Promise<void> {
    if (this.closed || this.phase === 'completed') return;
    const frame = decodeChunkFrame(buffer);
    if (!frame) return;

    // Ignore duplicate/stale packets already accepted.
    if (
      frame.fileIndex < this.expectedFileIndex ||
      (frame.fileIndex === this.expectedFileIndex && frame.byteOffset < this.expectedOffset)
    ) {
      return;
    }

    // Gap detected: ask sender to resume from our exact expected offset.
    if (frame.fileIndex !== this.expectedFileIndex || frame.byteOffset !== this.expectedOffset) {
      await this.requestNack(this.expectedFileIndex, this.expectedOffset);
      return;
    }

    // Verify chunk integrity via WASM CRC32.
    const computed = computeCrc32(frame.payload);
    if (computed !== frame.crc32) {
      await this.requestNack(this.expectedFileIndex, this.expectedOffset);
      return;
    }

    const meta = this.manifest[this.expectedFileIndex];
    if (!meta) return;

    await this.sink.writeChunk(frame.fileIndex, frame.byteOffset, frame.payload);
    this.expectedOffset += frame.payload.byteLength;
    this.verifiedChunks += 1;
    this.chunksSinceAck += 1;
    this.fileProgress[this.expectedFileIndex].transferredBytes = Math.min(
      meta.size,
      this.expectedOffset,
    );
    this.fileProgress[this.expectedFileIndex].status = 'transferring';
    this.speedTracker.record(this.computeTransferredBytes());

    if (this.expectedOffset >= meta.size) {
      await this.finishCurrentFile();
    } else if (this.chunksSinceAck >= ACK_INTERVAL_CHUNKS) {
      this.chunksSinceAck = 0;
      await this.transport.sendControl({
        type: 'ACK',
        fileIndex: this.expectedFileIndex,
        byteOffset: this.expectedOffset,
        verifiedChunks: this.verifiedChunks,
      });
      this.emit();
    } else {
      this.emit();
    }
  }

  private async requestNack(fileIndex: number, byteOffset: number): Promise<void> {
    const key = `${fileIndex}:${byteOffset}`;
    const now = Date.now();
    if (key === this.lastNackKey && now - this.lastNackAt < 120) {
      return;
    }
    this.lastNackKey = key;
    this.lastNackAt = now;
    this.retransmits += 1;
    this.emit();
    await this.transport.sendControl({ type: 'NACK', fileIndex, byteOffset }).catch(() => {});
  }

  private async finishCurrentFile(): Promise<void> {
    const idx = this.expectedFileIndex;
    const meta = this.manifest[idx];
    if (!meta) return;

    const result = await this.sink.finalizeFile(meta);
    this.fileProgress[idx].transferredBytes = meta.size;
    this.fileProgress[idx].status = 'done';
    this.fileProgress[idx].savedToDisk = result.savedToDisk;
    this.onFileReady(result);

    this.expectedFileIndex += 1;
    this.expectedOffset = 0;
    this.chunksSinceAck = 0;

    if (this.expectedFileIndex < this.manifest.length) {
      await this.sink.openFile(this.manifest[this.expectedFileIndex]);
      this.fileProgress[this.expectedFileIndex].status = 'transferring';
      await this.transport.sendControl({
        type: 'ACK',
        fileIndex: this.expectedFileIndex,
        byteOffset: 0,
        verifiedChunks: this.verifiedChunks,
      });
      this.emit();
    } else {
      this.phase = 'completed';
      await this.transport.sendControl({
        type: 'ACK',
        fileIndex: this.expectedFileIndex,
        byteOffset: 0,
        verifiedChunks: this.verifiedChunks,
      });
      await this.transport.sendControl({ type: 'COMPLETE' }).catch(() => {});
      this.emit();
    }
  }

  private computeTransferredBytes(): number {
    return this.fileProgress.reduce((sum, f) => sum + f.transferredBytes, 0);
  }

  async pause(): Promise<void> {
    if (this.closed || this.phase !== 'transferring') return;
    this.paused = true;
    this.phase = 'paused';
    this.emit();
    await this.transport.sendControl({ type: 'PAUSE' }).catch(() => {});
  }

  async resume(): Promise<void> {
    if (this.closed || this.phase !== 'paused') return;
    this.paused = false;
    this.phase = 'transferring';
    this.emit();
    await this.transport.sendControl({ type: 'RESUME' }).catch(() => {});
    await this.transport
      .sendControl({
        type: 'RESUME_FROM',
        fileIndex: this.expectedFileIndex,
        byteOffset: this.expectedOffset,
      })
      .catch(() => {});
  }

  async cancel(): Promise<void> {
    if (this.closed) return;
    await this.transport.sendControl({ type: 'CANCEL' }).catch(() => {});
    await this.sink.abortAll();
    await this.close();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    await this.transport.close();
  }

  private emit(): void {
    const transferredBytes = this.computeTransferredBytes();
    const speed = this.phase === 'transferring' ? this.speedTracker.getSpeed() : 0;
    const remaining = Math.max(0, this.totalBytes - transferredBytes);
    const etaSeconds = this.phase === 'completed' ? 0 : speed > 0 ? remaining / speed : null;

    this.onUpdate({
      phase: this.phase,
      transportMode: this.transportMode,
      code: this.code,
      safetyCode: this.safetyCode,
      files: this.fileProgress.map((f) => ({ ...f })),
      totalBytes: this.totalBytes,
      transferredBytes,
      speedBytesPerSec: speed,
      etaSeconds,
      verifiedChunks: this.verifiedChunks,
      retransmits: this.retransmits,
      errorKey: this.errorKey,
    });
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
