import type { ChunkSink, ReceivedFileResult, TransferFileMeta } from './protocol';

/**
 * Sanitises a sender-provided file name so it cannot traverse directories or use illegal path characters.
 */
export function sanitizeFileName(raw: string): string {
  const base = raw.split(/[/\\]/).pop() ?? 'file';
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is replaced
  const cleaned = base.replace(/[\x00-\x1f<>:"|?*]/g, '_').trim();
  return cleaned || 'file';
}

/**
 * Streams incoming chunks directly into a chosen local folder using the File System Access API.
 * Uses constant RAM regardless of file size (suitable for multi-gigabyte files).
 */
export class DirectoryDiskSink implements ChunkSink {
  private readonly dirHandle: FileSystemDirectoryHandle;
  private writers = new Map<number, FileSystemWritableFileStream>();

  constructor(dirHandle: FileSystemDirectoryHandle) {
    this.dirHandle = dirHandle;
  }

  async openFile(meta: TransferFileMeta): Promise<void> {
    if (this.writers.has(meta.index)) return;
    const safeName = sanitizeFileName(meta.name);
    const fileHandle = await this.dirHandle.getFileHandle(safeName, { create: true });
    const writable = await fileHandle.createWritable();
    this.writers.set(meta.index, writable);
  }

  async writeChunk(fileIndex: number, byteOffset: number, bytes: Uint8Array): Promise<void> {
    const writer = this.writers.get(fileIndex);
    if (!writer) return;
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    await writer.write({ type: 'write', position: byteOffset, data: copy });
  }

  async finalizeFile(meta: TransferFileMeta): Promise<ReceivedFileResult> {
    const writer = this.writers.get(meta.index);
    if (writer) {
      await writer.close();
      this.writers.delete(meta.index);
    }
    return {
      index: meta.index,
      name: sanitizeFileName(meta.name),
      mimeType: meta.mimeType,
      size: meta.size,
      savedToDisk: true,
    };
  }

  async abortAll(): Promise<void> {
    const closing = [...this.writers.values()].map((w) => w.abort().catch(() => {}));
    this.writers.clear();
    await Promise.all(closing);
  }
}
