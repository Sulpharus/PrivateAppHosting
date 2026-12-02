const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

/**
 * Formats a byte count using Intl.NumberFormat for the active locale (never hardcoded).
 */
export function formatBytes(bytes: number, locale: string): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return `0 ${UNITS[0]}`;
  }
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < UNITS.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  const maxFrac = unitIdx === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  const formatted = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxFrac,
  }).format(value);
  return `${formatted} ${UNITS[unitIdx]}`;
}

/**
 * Formats transfer speed in bytes/sec for the active locale.
 */
export function formatSpeed(bytesPerSec: number, locale: string): string {
  return `${formatBytes(Math.max(0, bytesPerSec), locale)}/s`;
}

/**
 * Formats percentage for the active locale.
 */
export function formatPercent(ratio: number, locale: string): string {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  return new Intl.NumberFormat(locale, {
    style: 'percent',
    maximumFractionDigits: 0,
  }).format(clamped);
}

/**
 * Formats remaining duration in seconds into a compact human-readable label.
 */
export function formatEta(seconds: number | null, locale: string): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return null;
  const total = Math.ceil(seconds);
  if (total === 0) return '0 s';
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const nf = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  if (hours > 0) {
    return `${nf.format(hours)} h ${nf.format(mins)} min`;
  }
  if (mins > 0) {
    return `${nf.format(mins)} min ${nf.format(secs)} s`;
  }
  return `${nf.format(secs)} s`;
}

/**
 * Derives a short, clean uppercase file extension label (max 4 chars) for non-image thumbnails.
 */
export function fileExtensionLabel(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return 'FILE';
  const ext = name
    .slice(dot + 1)
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase();
  return ext.slice(0, 4) || 'FILE';
}
