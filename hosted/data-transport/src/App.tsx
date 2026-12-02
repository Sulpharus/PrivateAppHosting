import { mininode } from '@mininode/sdk';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type ActiveTab, AppShell } from './components/AppShell';
import { ReceiveView } from './components/ReceiveView';
import { SendView } from './components/SendView';
import { useI18n } from './i18n/useI18n';
import type { MiniNodeClient } from './mininode';
import { extractCodeFromSearch } from './transfer/code';
import { loadCrc32Wasm } from './transfer/crc32';

type BootState = 'loading' | 'ready' | 'error';

export default function App() {
  const { t } = useI18n();
  const [bootState, setBootState] = useState<BootState>('loading');
  const [mn, setMn] = useState<MiniNodeClient | null>(null);
  const [wasmReady, setWasmReady] = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const [theme, setTheme] = useState<'light' | 'dark' | 'system'>(
    () => window.mnui?.theme.get() ?? 'system',
  );

  const initialCode = extractCodeFromSearch(window.location.search);
  const [activeTab, setActiveTab] = useState<ActiveTab>(initialCode ? 'receive' : 'send');
  const [sendSubtitle, setSendSubtitle] = useState('');
  const [receiveSubtitle, setReceiveSubtitle] = useState('');
  const [sendActive, setSendActive] = useState(false);
  const [receiveActive, setReceiveActive] = useState(false);
  const [resetSignal, setResetSignal] = useState(0);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const boot = useCallback(async () => {
    setBootState('loading');
    try {
      await window.mnI18n.ready;
      const client = await mininode();
      await client.auth.requireLogin();
      setMn(client);
      setIsOnline(client.offline.online());
      setBootState('ready');

      // Lazily instantiate bundled WebAssembly CRC32 module after first paint.
      void loadCrc32Wasm().then((ok) => setWasmReady(ok));
    } catch {
      setBootState('error');
    }
  }, []);

  useEffect(() => {
    void boot();
  }, [boot]);

  useEffect(() => {
    if (!mn) return;
    return mn.offline.onChange((online) => {
      setIsOnline(online);
    });
  }, [mn]);

  const handleThemeChange = (next: 'light' | 'dark' | 'system') => {
    setTheme(next);
    window.mnui?.theme.set(next);
  };

  const handleChooseFilesShortcut = () => {
    if (activeTab !== 'send') {
      setActiveTab('send');
      requestAnimationFrame(() => fileInputRef.current?.click());
      return;
    }
    fileInputRef.current?.click();
  };

  const portalUrl = mn?.config.portalUrl || '/';
  const currentTitle = activeTab === 'send' ? t('send.title') : t('receive.title');
  const currentSubtitle =
    bootState === 'loading'
      ? t('app.loading')
      : activeTab === 'send'
        ? sendSubtitle || t('send.subtitleIdle')
        : receiveSubtitle || t('receive.subtitleIdle');

  const showResetTool =
    bootState === 'ready' &&
    ((activeTab === 'send' && sendActive) || (activeTab === 'receive' && receiveActive));

  return (
    <AppShell
      activeTab={activeTab}
      onTabChange={setActiveTab}
      portalUrl={portalUrl}
      title={currentTitle}
      subtitle={currentSubtitle}
      theme={theme}
      onThemeChange={handleThemeChange}
      onPrimaryNavAction={bootState === 'ready' ? handleChooseFilesShortcut : undefined}
      topTools={
        showResetTool ? (
          <button
            className="mn-btn mn-btn--ghost"
            type="button"
            onClick={() => setResetSignal((n) => n + 1)}
          >
            {t('send.reset')}
          </button>
        ) : undefined
      }
    >
      {bootState === 'loading' && (
        <div className="mn-split mn-split--end" aria-busy="true">
          <div className="mn-card dt-skeleton-card">
            <span className="mn-sk dt-sk-lg" />
            <span className="mn-sk dt-sk-md" />
            <span className="mn-sk dt-sk-md" />
          </div>
          <div className="mn-card dt-skeleton-card">
            <span className="mn-sk dt-sk-sm" />
            <span className="mn-sk dt-sk-lg" />
            <span className="mn-sk dt-sk-md" />
          </div>
        </div>
      )}

      {bootState === 'error' && (
        <div className="mn-banner mn-banner--bad" role="alert">
          <div className="dt-banner-body">
            <p>{t('app.initError')}</p>
            <div>
              <button className="mn-btn mn-btn--primary" type="button" onClick={() => void boot()}>
                {t('app.retry')}
              </button>
            </div>
          </div>
        </div>
      )}

      {bootState === 'ready' && mn && (
        <div className="dt-stack">
          {!isOnline && (
            <div className="mn-banner mn-banner--warn" role="status">
              <p>{t('app.offlineBanner')}</p>
            </div>
          )}

          {activeTab === 'send' ? (
            <SendView
              mn={mn}
              wasmReady={wasmReady}
              fileInputRef={fileInputRef}
              onSubtitleChange={setSendSubtitle}
              onActiveChange={setSendActive}
              resetSignal={resetSignal}
            />
          ) : (
            <ReceiveView
              mn={mn}
              wasmReady={wasmReady}
              initialCode={initialCode}
              onSubtitleChange={setReceiveSubtitle}
              onActiveChange={setReceiveActive}
              resetSignal={resetSignal}
            />
          )}
        </div>
      )}
    </AppShell>
  );
}
