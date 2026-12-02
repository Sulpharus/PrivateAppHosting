import type { ChangeEvent, DragEvent } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n/useI18n';
import type { MiniNodeClient } from '../mininode';
import { buildShareLink, generateTransferCode } from '../transfer/code';
import { formatBytes, formatEta, formatPercent, formatSpeed } from '../transfer/format';
import { SenderSession, type TransferSnapshot } from '../transfer/protocol';
import { MiniNodeDualTransport } from '../transfer/webrtcTransport';
import { createFileThumbnailUrl } from '../utils/thumbnails';
import { type FileQueueItem, FileQueueList } from './FileQueueList';
import { HowItWorks } from './HowItWorks';
import { CheckIcon, CopyIcon, LinkIcon, ShieldIcon, UploadIcon } from './Icons';

export interface SelectedFileEntry {
  id: string;
  file: File;
  thumbnailUrl: string | null;
}

interface SendViewProps {
  mn: MiniNodeClient;
  wasmReady: boolean;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onSubtitleChange: (subtitle: string) => void;
  onActiveChange: (active: boolean) => void;
  resetSignal: number;
}

export function SendView({
  mn,
  wasmReady,
  fileInputRef,
  onSubtitleChange,
  onActiveChange,
  resetSignal,
}: SendViewProps) {
  const { t, locale } = useI18n();
  const [entries, setEntries] = useState<SelectedFileEntry[]>([]);
  const [dragging, setDragging] = useState(false);
  const [snapshot, setSnapshot] = useState<TransferSnapshot | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [startErrorKey, setStartErrorKey] = useState<string | null>(null);

  const sessionRef = useRef<SenderSession | null>(null);
  const entriesRef = useRef<SelectedFileEntry[]>([]);
  entriesRef.current = entries;

  const isLocked = snapshot !== null && snapshot.phase !== 'idle';

  const totalSize = useMemo(
    () => entries.reduce((sum, item) => sum + item.file.size, 0),
    [entries],
  );

  // Sync header subtitle and active flag.
  useEffect(() => {
    if (snapshot && snapshot.phase !== 'idle') {
      onSubtitleChange(t('send.subtitleActive', { code: snapshot.code }));
      onActiveChange(true);
    } else if (entries.length > 0) {
      onSubtitleChange(
        t('send.subtitleQueue', { n: entries.length, size: formatBytes(totalSize, locale) }),
      );
      onActiveChange(true);
    } else {
      onSubtitleChange(t('send.subtitleIdle'));
      onActiveChange(false);
    }
  }, [entries.length, totalSize, snapshot, locale, t, onSubtitleChange, onActiveChange]);

  // Clean up object URLs and active session on unmount.
  useEffect(() => {
    return () => {
      void sessionRef.current?.close();
      for (const entry of entriesRef.current) {
        if (entry.thumbnailUrl) URL.revokeObjectURL(entry.thumbnailUrl);
      }
    };
  }, []);

  // Handle top-bar reset trigger.
  const prevResetRef = useRef(resetSignal);
  // the latest reset handler, so the effect runs only when the signal changes
  const resetAllRef = useRef<() => Promise<void>>(async () => undefined);
  useEffect(() => {
    if (resetSignal !== prevResetRef.current) {
      prevResetRef.current = resetSignal;
      void resetAllRef.current();
    }
  }, [resetSignal]);

  // Auto-reset two-tap cancel confirmation after 4 seconds.
  useEffect(() => {
    if (!confirmCancel) return;
    const timer = setTimeout(() => setConfirmCancel(false), 4000);
    return () => clearTimeout(timer);
  }, [confirmCancel]);

  const addFiles = useCallback(
    async (fileList: FileList | File[]) => {
      if (isLocked) return;
      const incoming = Array.from(fileList);
      if (incoming.length === 0) return;

      const created: SelectedFileEntry[] = incoming.map((file) => ({
        id:
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `${Date.now()}-${Math.random().toString(16).slice(2)}`,
        file,
        thumbnailUrl: null,
      }));

      setEntries((prev) => [...prev, ...created]);
      setStartErrorKey(null);
      window.mnui?.toast(t('send.filesAdded', { n: created.length }));

      // Lazily generate small image thumbnails without blocking file addition.
      for (const item of created.slice(0, 24)) {
        const thumb = await createFileThumbnailUrl(item.file);
        if (thumb) {
          setEntries((prev) =>
            prev.map((e) => (e.id === item.id ? { ...e, thumbnailUrl: thumb } : e)),
          );
        }
      }
    },
    [isLocked, t],
  );

  const handleFileInput = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      void addFiles(e.target.files);
      e.target.value = '';
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (isLocked) return;
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void addFiles(e.dataTransfer.files);
    }
  };

  const handleRemoveFile = (id: string) => {
    if (isLocked) return;
    setEntries((prev) => {
      const target = prev.find((item) => item.id === id);
      if (target?.thumbnailUrl) URL.revokeObjectURL(target.thumbnailUrl);
      return prev.filter((item) => item.id !== id);
    });
    window.mnui?.toast(t('send.fileRemoved'));
  };

  const handleStartSession = () => {
    if (entries.length === 0) return;
    setStartErrorKey(null);
    setConfirmCancel(false);
    try {
      const code = generateTransferCode();
      const transport = new MiniNodeDualTransport(mn, code, 'sender');
      let notifiedComplete = false;

      const session = new SenderSession(
        code,
        entries.map((e) => e.file),
        transport,
        (next) => {
          setSnapshot(next);
          if (next.phase === 'completed' && !notifiedComplete) {
            notifiedComplete = true;
            window.mnui?.toast(t('send.sessionCompleted'));
          }
        },
      );
      sessionRef.current = session;
    } catch {
      setStartErrorKey('send.startError');
    }
  };

  const handleResetAll = async () => {
    await sessionRef.current?.cancel();
    sessionRef.current = null;
    setSnapshot(null);
    setConfirmCancel(false);
    setStartErrorKey(null);
    setEntries((prev) => {
      for (const e of prev) {
        if (e.thumbnailUrl) URL.revokeObjectURL(e.thumbnailUrl);
      }
      return [];
    });
  };
  resetAllRef.current = handleResetAll;

  const handleCancelTransfer = async () => {
    if (!confirmCancel) {
      setConfirmCancel(true);
      return;
    }
    setConfirmCancel(false);
    await sessionRef.current?.cancel();
    sessionRef.current = null;
    setSnapshot(null);
    window.mnui?.toast(t('send.sessionCancelled'));
  };

  const handleCopy = async (value: string, successKey: string) => {
    try {
      await navigator.clipboard.writeText(value);
      window.mnui?.toast(t(successKey));
    } catch {
      window.mnui?.toast(t('send.copyFailed'));
    }
  };

  const queueItems: FileQueueItem[] = useMemo(() => {
    return entries.map((entry, idx) => {
      const progress = snapshot?.files[idx];
      return {
        id: entry.id,
        name: entry.file.name,
        size: entry.file.size,
        mimeType: entry.file.type || 'application/octet-stream',
        transferredBytes: progress?.transferredBytes ?? 0,
        status: progress?.status ?? 'queued',
        thumbnailUrl: entry.thumbnailUrl,
      };
    });
  }, [entries, snapshot]);

  const progressRatio =
    snapshot && snapshot.totalBytes > 0
      ? snapshot.transferredBytes / snapshot.totalBytes
      : snapshot?.phase === 'completed'
        ? 1
        : 0;
  const progressPctNum = Math.round(Math.max(0, Math.min(1, progressRatio)) * 100);
  const etaText = snapshot
    ? snapshot.phase === 'completed'
      ? t('metrics.etaDone')
      : (formatEta(snapshot.etaSeconds, locale) ?? t('metrics.etaUnknown'))
    : t('metrics.etaUnknown');

  const phaseChipClass =
    snapshot?.phase === 'completed'
      ? 'mn-chip mn-chip--ok'
      : snapshot?.phase === 'reconnecting' || snapshot?.phase === 'paused'
        ? 'mn-chip mn-chip--warn'
        : snapshot?.phase === 'error'
          ? 'mn-chip mn-chip--bad'
          : 'mn-chip';

  const phaseLabel = snapshot ? t(`status.${snapshot.phase}`) : '';
  const transportLabel = snapshot ? t(`transport.${snapshot.transportMode}`) : '';

  return (
    <div className="mn-split mn-split--end">
      <div className="dt-stack--lg">
        <input
          ref={fileInputRef}
          className="dt-file-input-hidden"
          type="file"
          multiple
          aria-label={t('send.pickFiles')}
          onChange={handleFileInput}
        />

        {!isLocked && (
          // biome-ignore lint/a11y/noStaticElementInteractions: dropping is a mouse shortcut; the button inside is the accessible way
          <div
            className={`dt-dropzone${dragging ? ' dt-dropzone--active' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
          >
            <div className="dt-dropzone-icon">
              {entries.length === 0 ? <ShieldIcon /> : <UploadIcon />}
            </div>
            <h2>{entries.length === 0 ? t('send.emptyTitle') : t('send.dropTitle')}</h2>
            <p>{entries.length === 0 ? t('send.emptyText') : t('send.dropHint')}</p>
            <button
              className={entries.length === 0 ? 'mn-btn mn-btn--primary' : 'mn-btn'}
              type="button"
              onClick={() => fileInputRef.current?.click()}
            >
              {entries.length === 0 ? t('send.pickFiles') : t('send.addMore')}
            </button>
          </div>
        )}

        {entries.length > 0 && (
          <FileQueueList
            items={queueItems}
            heading={t('send.queueHeading')}
            mode="send"
            canRemove={!isLocked}
            onRemove={handleRemoveFile}
          />
        )}
      </div>

      <aside className="dt-stack mn-sticky">
        {!snapshot && (
          <div className="mn-kpis">
            <div className="mn-kpi">
              <b className="mn-num">{new Intl.NumberFormat(locale).format(entries.length)}</b>
              <span>{t('send.kpiFiles')}</span>
            </div>
            <div className="mn-kpi">
              <b className="mn-num">{formatBytes(totalSize, locale)}</b>
              <span>{t('send.kpiSize')}</span>
            </div>
          </div>
        )}

        <div className="mn-card dt-stack">
          <h3>{t('send.sessionTitle')}</h3>

          {startErrorKey && (
            <div className="mn-banner mn-banner--bad" role="alert">
              <div className="dt-banner-body">
                <p>{t(startErrorKey)}</p>
                <div>
                  <button className="mn-btn" type="button" onClick={handleStartSession}>
                    {t('app.retry')}
                  </button>
                </div>
              </div>
            </div>
          )}

          {!snapshot ? (
            <button
              className={
                entries.length > 0 ? 'mn-btn mn-btn--primary mn-btn--block' : 'mn-btn mn-btn--block'
              }
              type="button"
              disabled={entries.length === 0}
              onClick={handleStartSession}
            >
              {t('send.createCode')}
            </button>
          ) : (
            <>
              <div className="dt-status-row">
                <span className={phaseChipClass}>
                  {snapshot.phase === 'completed' && <CheckIcon />}
                  {phaseLabel}
                </span>
                <span className="mn-chip mn-chip--plain">{transportLabel}</span>
              </div>

              <div className="dt-code-box">
                <span className="dt-code-label">{t('send.codeLabel')}</span>
                <span className="dt-code-value" data-testid="transfer-code">
                  {snapshot.code}
                </span>
                <p className="mn-note">{t('send.codeHint')}</p>
              </div>

              {snapshot.phase === 'waiting' && (
                <div className="dt-actions">
                  <button
                    className="mn-btn mn-btn--primary"
                    type="button"
                    onClick={() => void handleCopy(snapshot.code, 'send.codeCopied')}
                  >
                    <CopyIcon />
                    <span>{t('send.copyCode')}</span>
                  </button>
                  <button
                    className="mn-btn"
                    type="button"
                    onClick={() =>
                      void handleCopy(
                        buildShareLink(
                          window.location.origin,
                          window.location.pathname,
                          snapshot.code,
                        ),
                        'send.linkCopied',
                      )
                    }
                  >
                    <LinkIcon />
                    <span>{t('send.copyLink')}</span>
                  </button>
                </div>
              )}

              {snapshot.phase === 'reconnecting' && (
                <div className="mn-banner mn-banner--warn" role="status">
                  <p>
                    {t('metrics.reconnectingBanner', {
                      percent: formatPercent(progressRatio, locale),
                    })}
                  </p>
                </div>
              )}

              {snapshot.phase === 'paused' && (
                <div className="mn-banner" role="status">
                  <p>{t('metrics.pausedBanner')}</p>
                </div>
              )}

              {snapshot.phase === 'error' && snapshot.errorKey && (
                <div className="mn-banner mn-banner--bad" role="alert">
                  <div className="dt-banner-body">
                    <p>{t(snapshot.errorKey)}</p>
                    <div>
                      <button
                        className="mn-btn"
                        type="button"
                        onClick={() => {
                          void sessionRef.current?.close();
                          sessionRef.current = null;
                          setSnapshot(null);
                          handleStartSession();
                        }}
                      >
                        {t('app.retry')}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {snapshot.phase !== 'waiting' && (
                <div className="dt-progress-block">
                  <div className="dt-progress-top">
                    <b>{t('metrics.progress')}</b>
                    <span>
                      {formatBytes(snapshot.transferredBytes, locale)} /{' '}
                      {formatBytes(snapshot.totalBytes, locale)} (
                      {formatPercent(progressRatio, locale)})
                    </span>
                  </div>
                  <span className="mn-meter">
                    <i style={{ ['--mn-value' as string]: progressPctNum }} />
                  </span>
                </div>
              )}

              <dl className="mn-facts">
                {snapshot.phase !== 'waiting' && (
                  <>
                    <div>
                      <dt>{t('metrics.speed')}</dt>
                      <dd className="mn-num">{formatSpeed(snapshot.speedBytesPerSec, locale)}</dd>
                    </div>
                    <div>
                      <dt>{t('metrics.eta')}</dt>
                      <dd className="mn-num">{etaText}</dd>
                    </div>
                  </>
                )}
                <div>
                  <dt>{t('metrics.protection')}</dt>
                  <dd>
                    {t('metrics.protectionValue', {
                      chunks: snapshot.verifiedChunks,
                      n: snapshot.retransmits,
                    })}
                  </dd>
                </div>
                <div>
                  <dt>{t('metrics.engine')}</dt>
                  <dd>{wasmReady ? t('metrics.engineWasm') : t('metrics.engineFallback')}</dd>
                </div>
                {snapshot.safetyCode && (
                  <div>
                    <dt>{t('metrics.safetyCode')}</dt>
                    <dd className="mn-num">{snapshot.safetyCode}</dd>
                  </div>
                )}
              </dl>

              <div className="dt-actions">
                {snapshot.phase === 'transferring' && (
                  <button
                    className="mn-btn"
                    type="button"
                    onClick={() => void sessionRef.current?.pause()}
                  >
                    {t('send.pause')}
                  </button>
                )}
                {snapshot.phase === 'paused' && (
                  <button
                    className="mn-btn mn-btn--primary"
                    type="button"
                    onClick={() => void sessionRef.current?.resume()}
                  >
                    {t('send.resume')}
                  </button>
                )}
                {snapshot.phase === 'completed' ? (
                  <button
                    className="mn-btn mn-btn--primary mn-btn--block"
                    type="button"
                    onClick={() => void handleResetAll()}
                  >
                    {t('send.newTransfer')}
                  </button>
                ) : (
                  <button
                    className="mn-btn mn-btn--danger"
                    type="button"
                    onClick={() => void handleCancelTransfer()}
                  >
                    {confirmCancel ? t('send.cancelConfirm') : t('send.cancel')}
                  </button>
                )}
              </div>
            </>
          )}

          <HowItWorks wasmReady={wasmReady} />
        </div>
      </aside>
    </div>
  );
}
