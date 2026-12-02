import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n/useI18n';
import { fileExtensionLabel, formatBytes, formatPercent } from '../transfer/format';
import { CheckIcon, CloseIcon, DownloadIcon, SearchIcon } from './Icons';

export interface FileQueueItem {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  transferredBytes: number;
  status: 'queued' | 'transferring' | 'done';
  thumbnailUrl?: string | null;
  savedToDisk?: boolean;
  downloadUrl?: string;
}

interface FileQueueListProps {
  items: FileQueueItem[];
  heading: string;
  mode: 'send' | 'receive';
  canRemove?: boolean;
  onRemove?: (id: string) => void;
  onSaveFile?: (item: FileQueueItem) => void;
  onSaveAll?: () => void;
  hasSaveableFiles?: boolean;
}

const VIRTUAL_THRESHOLD = 120;
const ROW_HEIGHT = 76;
const OVERSCAN = 8;

export function FileQueueList({
  items,
  heading,
  mode,
  canRemove = false,
  onRemove,
  onSaveFile,
  onSaveAll,
  hasSaveableFiles = false,
}: FileQueueListProps) {
  const { t, locale } = useI18n();
  const [rawSearch, setRawSearch] = useState('');
  const [search, setSearch] = useState('');
  const [scrollTop, setScrollTop] = useState(0);
  const viewportRef = useRef<HTMLDivElement | null>(null);

  // Debounce search by 150 ms for large file batches.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(rawSearch.trim().toLowerCase()), 150);
    return () => clearTimeout(timer);
  }, [rawSearch]);

  const showSearch = items.length >= 12;

  const filtered = useMemo(() => {
    if (!search) return items;
    return items.filter((item) => item.name.toLowerCase().includes(search));
  }, [items, search]);

  const useVirtual = filtered.length > VIRTUAL_THRESHOLD;
  const viewportHeight = 520;
  const startIndex = useVirtual ? Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN) : 0;
  const visibleCount = useVirtual
    ? Math.ceil(viewportHeight / ROW_HEIGHT) + OVERSCAN * 2
    : filtered.length;
  const endIndex = useVirtual
    ? Math.min(filtered.length, startIndex + visibleCount)
    : filtered.length;
  const visibleItems = useVirtual ? filtered.slice(startIndex, endIndex) : filtered;

  const renderRow = (item: FileQueueItem) => {
    const ratio =
      item.size > 0
        ? Math.min(1, item.transferredBytes / item.size)
        : item.status === 'done'
          ? 1
          : 0;
    const pctNum = Math.round(ratio * 100);
    const showMeter =
      item.status === 'transferring' || (item.transferredBytes > 0 && item.status !== 'done');

    return (
      <div className="mn-row" key={item.id}>
        <span className="mn-thumb" aria-hidden="true">
          {item.thumbnailUrl ? (
            <img className="dt-thumb-img" src={item.thumbnailUrl} alt="" />
          ) : (
            <span className="dt-thumb-ext">{fileExtensionLabel(item.name)}</span>
          )}
        </span>

        <span>
          <span className="mn-row-title">{item.name}</span>
          <span className="mn-row-sub">
            {formatBytes(item.size, locale)}
            {showMeter ? ` · ${formatPercent(ratio, locale)}` : ''}
          </span>
          {showMeter && (
            <span className="mn-meter dt-file-meter">
              <i style={{ ['--mn-value' as string]: pctNum }} />
            </span>
          )}
        </span>

        <span className="mn-row-side">
          {mode === 'send' && canRemove && onRemove && (
            <button
              className="mn-icon-btn"
              type="button"
              aria-label={t('send.removeFile', { name: item.name })}
              onClick={() => onRemove(item.id)}
            >
              <CloseIcon />
            </button>
          )}
          {mode === 'send' && !canRemove && (
            <span
              className={`mn-chip ${
                item.status === 'done'
                  ? 'mn-chip--ok'
                  : item.status === 'transferring'
                    ? ''
                    : 'mn-chip--plain'
              }`}
            >
              {item.status === 'done' && <CheckIcon />}
              {item.status === 'done'
                ? t('status.done')
                : item.status === 'transferring'
                  ? formatPercent(ratio, locale)
                  : t('status.queued')}
            </span>
          )}
          {mode === 'receive' && item.status === 'done' && item.savedToDisk && (
            <span className="mn-chip mn-chip--ok">
              <CheckIcon />
              {t('status.done')}
            </span>
          )}
          {mode === 'receive' &&
            item.status === 'done' &&
            !item.savedToDisk &&
            item.downloadUrl &&
            onSaveFile && (
              <button
                className="mn-btn"
                type="button"
                aria-label={t('receive.saveFile', { name: item.name })}
                onClick={() => onSaveFile(item)}
              >
                <DownloadIcon />
                <span>{t('receive.saveButton')}</span>
              </button>
            )}
          {mode === 'receive' && item.status !== 'done' && (
            <span className={`mn-chip ${item.status === 'transferring' ? '' : 'mn-chip--plain'}`}>
              {item.status === 'transferring' ? formatPercent(ratio, locale) : t('status.queued')}
            </span>
          )}
        </span>
      </div>
    );
  };

  return (
    <section className="dt-stack">
      <div className="mn-sect dt-sect-tight">
        <h2>
          {heading}
          <small className="mn-num">{items.length}</small>
        </h2>
        {mode === 'receive' && hasSaveableFiles && onSaveAll && (
          <button className="mn-link" type="button" onClick={onSaveAll}>
            {t('receive.saveAll')}
          </button>
        )}
      </div>

      {showSearch && (
        <div className="mn-search">
          <SearchIcon />
          <input
            type="search"
            value={rawSearch}
            onChange={(e) => setRawSearch(e.target.value)}
            placeholder={t('send.searchPlaceholder')}
            aria-label={t('send.searchLabel')}
          />
        </div>
      )}

      {filtered.length === 0 ? (
        <p className="mn-note">{t('send.searchEmpty')}</p>
      ) : useVirtual ? (
        <div className="mn-list">
          <div
            ref={viewportRef}
            className="dt-virtual-viewport"
            onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          >
            <div style={{ height: `${filtered.length * ROW_HEIGHT}px`, position: 'relative' }}>
              {visibleItems.map((item, offsetIdx) => (
                <div
                  key={item.id}
                  className="dt-virtual-row"
                  style={{ top: `${(startIndex + offsetIdx) * ROW_HEIGHT}px` }}
                >
                  {renderRow(item)}
                </div>
              ))}
            </div>
          </div>
          <p className="mn-note">
            {t('file.showingCount', { shown: visibleItems.length, total: filtered.length })}
          </p>
        </div>
      ) : (
        <div className="mn-list">{visibleItems.map(renderRow)}</div>
      )}
    </section>
  );
}
