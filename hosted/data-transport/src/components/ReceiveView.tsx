import type { FormEvent } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n/useI18n';
import type { MiniNodeClient } from '../mininode';
import { formatCodeInput, isValidTransferCode } from '../transfer/code';
import { DirectoryDiskSink } from '../transfer/diskSink';
import { formatBytes, formatEta, formatPercent, formatSpeed } from '../transfer/format';
import {
  BlobChunkSink,
  type ReceivedFileResult,
  ReceiverSession,
  type TransferSnapshot,
} from '../transfer/protocol';
import { MiniNodeDualTransport } from '../transfer/webrtcTransport';
import { type FileQueueItem, FileQueueList } from './FileQueueList';
import { HowItWorks } from './HowItWorks';
import { CheckIcon, FolderIcon, ReceiveIcon } from './Icons';

interface ReceiveViewProps {
  mn: MiniNodeClient;
  wasmReady: boolean;
  initialCode: string | null;
  onSubtitleChange: (subtitle: string) => void;
  onActiveChange: (active: boolean) => void;
  resetSignal: number;
}

export function ReceiveView({
  mn,
  wasmReady,
  initialCode,
  onSubtitleChange,
  onActiveChange,
  resetSignal,
}: ReceiveViewProps) {
  const { t, locale } = useI18n();
  const [codeInput, setCodeInput] = useState(initialCode ?? '');
  const [validationErrorKey, setValidationErrorKey] = useState<string | null>(null);
  const [diskDirHandle, setDiskDirHandle] = useState<FileSystemDirectoryHandle | null>(null);
  const [snapshot, setSnapshot] = useState<TransferSnapshot | null>(null);
  const [downloadUrls, setDownloadUrls] = useState<Record<number, string>>({});
  const [confirmCancel, setConfirmCancel] = useState(false);

  const sessionRef = useRef<ReceiverSession | null>(null);
  const urlsRef = useRef<Record<number, string>>({});
  urlsRef.current = downloadUrls;

  const supportsDirectoryPicker =
    typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';

  // Sync prefilled code if URL param changed.
  useEffect(() => {
    if (initialCode) {
      setCodeInput(formatCodeInput(initialCode));
      setValidationErrorKey(null);
    }
  }, [initialCode]);

  // Sync header subtitle and active flag.
  useEffect(() => {
    if (snapshot && snapshot.phase !== 'idle') {
      onSubtitleChange(t('receive.subtitleActive', { code: snapshot.code }));
      onActiveChange(true);
    } else {
      onSubtitleChange(t('receive.subtitleIdle'));
      onActiveChange(false);
    }
  }, [snapshot, t, onSubtitleChange, onActiveChange]);

  // Cleanup on unmount.
  useEffect(() => {
    return () => {
      void sessionRef.current?.close();
      for (const url of Object.values(urlsRef.current)) {
        URL.revokeObjectURL(url);
      }
    };
  }, []);

  // Auto-reset two-tap cancel confirmation.
  useEffect(() => {
    if (!confirmCancel) return;
    const timer = setTimeout(() => setConfirmCancel(false), 4000);
    return () => clearTimeout(timer);
  }, [confirmCancel]);

  const handleReset = useCallback(async () => {
    await sessionRef.current?.cancel();
    sessionRef.current = null;
    setSnapshot(null);
    setConfirmCancel(false);
    for (const url of Object.values(urlsRef.current)) {
      URL.revokeObjectURL(url);
    }
    setDownloadUrls({});
  }, []);

  const prevResetRef = useRef(resetSignal);
  useEffect(() => {
    if (resetSignal !== prevResetRef.current) {
      prevResetRef.current = resetSignal;
      void handleReset();
    }
  }, [resetSignal, handleReset]);

  const handleChooseFolder = async () => {
    if (!window.showDirectoryPicker) return;
    try {
      const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
      setDiskDirHandle(handle);
    } catch {
      window.mnui?.toast(t('receive.folderError'));
    }
  };

  const triggerDownload = useCallback(
    (name: string, url: string) => {
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      document.body.append(link);
      link.click();
      link.remove();
      window.mnui?.toast(t('receive.savedToast'));
    },
    [t],
  );

  const startReceiving = useCallback(
    (formattedCode: string) => {
      void sessionRef.current?.close();
      for (const url of Object.values(urlsRef.current)) {
        URL.revokeObjectURL(url);
      }
      setDownloadUrls({});
      setConfirmCancel(false);

      const transport = new MiniNodeDualTransport(mn, formattedCode, 'receiver');
      const sink = diskDirHandle ? new DirectoryDiskSink(diskDirHandle) : new BlobChunkSink();
      let notifiedComplete = false;

      const session = new ReceiverSession(
        formattedCode,
        transport,
        sink,
        (next) => {
          setSnapshot(next);
          if (next.phase === 'completed' && !notifiedComplete) {
            notifiedComplete = true;
            window.mnui?.toast(t('receive.completedToast'));
          }
        },
        (file: ReceivedFileResult) => {
          if (!file.savedToDisk && file.blob) {
            const url = URL.createObjectURL(file.blob);
            setDownloadUrls((prev) => ({ ...prev, [file.index]: url }));
          }
        },
      );
      sessionRef.current = session;
    },
    [mn, diskDirHandle, t],
  );

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const formatted = formatCodeInput(codeInput);
    setCodeInput(formatted);

    if (!formatted.trim()) {
      setValidationErrorKey('receive.codeRequired');
      return;
    }
    if (!isValidTransferCode(formatted)) {
      setValidationErrorKey('receive.codeInvalid');
      return;
    }
    setValidationErrorKey(null);
    startReceiving(formatted);
  };

  const handleCancel = async () => {
    if (!confirmCancel && snapshot && snapshot.phase === 'transferring') {
      setConfirmCancel(true);
      return;
    }
    await handleReset();
    window.mnui?.toast(t('send.sessionCancelled'));
  };

  const queueItems: FileQueueItem[] = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.files.map((f) => ({
      id: `${f.index}-${f.name}`,
      name: f.name,
      size: f.size,
      mimeType: f.mimeType,
      transferredBytes: f.transferredBytes,
      status: f.status,
      savedToDisk: f.savedToDisk,
      downloadUrl: downloadUrls[f.index],
    }));
  }, [snapshot, downloadUrls]);

  const saveableItems = useMemo(
    () =>
      queueItems.filter((item) => item.status === 'done' && !item.savedToDisk && item.downloadUrl),
    [queueItems],
  );

  const handleSaveAll = () => {
    for (const item of saveableItems) {
      if (item.downloadUrl) {
        triggerDownload(item.name, item.downloadUrl);
      }
    }
  };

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

  const isSessionActive = snapshot !== null && snapshot.phase !== 'idle';

  return (
    <div className="mn-split mn-split--start">
      <div className="mn-card dt-stack">
        <form className="mn-form" noValidate onSubmit={handleSubmit}>
          <fieldset>
            <legend>{t('receive.formLegend')}</legend>

            <label className="mn-field">
              {t('receive.codeField')}
              <input
                className="dt-code-input"
                name="code"
                type="text"
                autoComplete="off"
                spellCheck={false}
                maxLength={9}
                disabled={isSessionActive && snapshot.phase !== 'error'}
                value={codeInput}
                aria-invalid={validationErrorKey ? 'true' : undefined}
                placeholder={t('receive.codePlaceholder')}
                onChange={(e) => {
                  setCodeInput(formatCodeInput(e.target.value));
                  if (validationErrorKey) setValidationErrorKey(null);
                }}
              />
            </label>
            <p className="mn-hint">{t('receive.codeHint')}</p>

            {validationErrorKey && (
              <p className="mn-error" role="alert">
                {t(validationErrorKey)}
              </p>
            )}

            {supportsDirectoryPicker && (!isSessionActive || snapshot.phase === 'error') && (
              <div className="dt-disk-box">
                <div className="dt-disk-row">
                  <div className="dt-disk-text">
                    <b>{t('receive.directDiskLabel')}</b>
                    <span>
                      {diskDirHandle
                        ? t('receive.directDiskChosen', { name: diskDirHandle.name })
                        : t('receive.directDiskHint')}
                    </span>
                  </div>
                  <button
                    className="mn-btn"
                    type="button"
                    onClick={() => void handleChooseFolder()}
                  >
                    <FolderIcon />
                    <span>{t('receive.chooseFolder')}</span>
                  </button>
                </div>
              </div>
            )}

            {!isSessionActive && (
              <button className="mn-btn mn-btn--primary mn-btn--block" type="submit">
                {t('receive.connect')}
              </button>
            )}
          </fieldset>
        </form>

        {isSessionActive && (
          <div className="dt-stack">
            <div className="dt-status-row">
              <span className={phaseChipClass}>
                {snapshot.phase === 'completed' && <CheckIcon />}
                {t(`status.${snapshot.phase}`)}
              </span>
              <span className="mn-chip mn-chip--plain">
                {t(`transport.${snapshot.transportMode}`)}
              </span>
            </div>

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
                  <p>{t(snapshot.errorKey, { code: snapshot.code })}</p>
                  <div>
                    <button
                      className="mn-btn mn-btn--primary"
                      type="button"
                      onClick={() => startReceiving(snapshot.code)}
                    >
                      {t('app.retry')}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {snapshot.files.length > 0 && (
              <>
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

                <dl className="mn-facts">
                  <div>
                    <dt>{t('metrics.speed')}</dt>
                    <dd className="mn-num">{formatSpeed(snapshot.speedBytesPerSec, locale)}</dd>
                  </div>
                  <div>
                    <dt>{t('metrics.eta')}</dt>
                    <dd className="mn-num">{etaText}</dd>
                  </div>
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
              </>
            )}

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
                saveableItems.length > 0 ? (
                  <>
                    <button
                      className="mn-btn mn-btn--primary"
                      type="button"
                      onClick={handleSaveAll}
                    >
                      {t('receive.saveAll')}
                    </button>
                    <button className="mn-btn" type="button" onClick={() => void handleReset()}>
                      {t('send.newTransfer')}
                    </button>
                  </>
                ) : (
                  <button
                    className="mn-btn mn-btn--primary mn-btn--block"
                    type="button"
                    onClick={() => void handleReset()}
                  >
                    {t('send.newTransfer')}
                  </button>
                )
              ) : (
                <button
                  className="mn-btn mn-btn--danger"
                  type="button"
                  onClick={() => void handleCancel()}
                >
                  {confirmCancel ? t('send.cancelConfirm') : t('send.cancel')}
                </button>
              )}
            </div>
          </div>
        )}

        <HowItWorks wasmReady={wasmReady} />
      </div>

      <div className="dt-stack">
        {!isSessionActive ? (
          <div className="mn-empty">
            <div className="mn-empty-icon">
              <ReceiveIcon />
            </div>
            <h3>{t('receive.emptyTitle')}</h3>
            <p>{t('receive.emptyText')}</p>
          </div>
        ) : snapshot.phase === 'connecting' && snapshot.files.length === 0 ? (
          <div className="mn-card dt-skeleton-card" aria-busy="true">
            <h3>{t('receive.connectingTitle')}</h3>
            <p className="mn-note">{t('receive.connectingHint', { code: snapshot.code })}</p>
            <span className="mn-sk dt-sk-lg" />
            <span className="mn-sk dt-sk-md" />
            <span className="mn-sk dt-sk-sm" />
          </div>
        ) : snapshot.files.length > 0 ? (
          <FileQueueList
            items={queueItems}
            heading={t('receive.filesHeading')}
            mode="receive"
            hasSaveableFiles={saveableItems.length > 0}
            onSaveAll={handleSaveAll}
            onSaveFile={(item) => {
              if (item.downloadUrl) {
                triggerDownload(item.name, item.downloadUrl);
              }
            }}
          />
        ) : null}
      </div>
    </div>
  );
}
