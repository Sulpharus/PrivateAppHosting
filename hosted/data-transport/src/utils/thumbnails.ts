const THUMB_MAX_PX = 112;
const MAX_THUMB_SOURCE_BYTES = 25 * 1024 * 1024;

/**
 * Generates a small in-memory object URL thumbnail for image files using createImageBitmap.
 * Returns null for non-images or if decoding fails. Caller must revoke the URL on cleanup.
 */
export async function createFileThumbnailUrl(file: File): Promise<string | null> {
  if (!file.type.startsWith('image/') || file.size === 0 || file.size > MAX_THUMB_SOURCE_BYTES) {
    return null;
  }
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    return null;
  }
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
    const scale = Math.min(1, THUMB_MAX_PX / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, 'image/jpeg', 0.8);
    });
    return blob ? URL.createObjectURL(blob) : null;
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}
