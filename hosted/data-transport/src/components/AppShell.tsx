import type { ReactNode } from 'react';
import { useI18n } from '../i18n/useI18n';
import {
  ArrowLeftIcon,
  BrandIcon,
  MoonIcon,
  PlusIcon,
  ReceiveIcon,
  SendIcon,
  SunIcon,
} from './Icons';

export type ActiveTab = 'send' | 'receive';

interface AppShellProps {
  activeTab: ActiveTab;
  onTabChange: (tab: ActiveTab) => void;
  portalUrl: string;
  title: string;
  subtitle: string;
  theme: 'light' | 'dark' | 'system';
  onThemeChange: (next: 'light' | 'dark' | 'system') => void;
  onPrimaryNavAction?: () => void;
  topTools?: ReactNode;
  children: ReactNode;
}

export function AppShell({
  activeTab,
  onTabChange,
  portalUrl,
  title,
  subtitle,
  theme,
  onThemeChange,
  onPrimaryNavAction,
  topTools,
  children,
}: AppShellProps) {
  const { t } = useI18n();

  return (
    <>
      <nav className="mn-nav" aria-label={t('nav.areas')}>
        <div className="mn-brand">
          <a className="mn-home" href={portalUrl}>
            <ArrowLeftIcon />
            <span>{t('nav.allApps')}</span>
          </a>
          <span className="mn-brand-name">
            <span className="mn-brand-mark">
              <BrandIcon />
            </span>
            <span>{t('app.title')}</span>
          </span>
          {onPrimaryNavAction && (
            <button className="mn-btn mn-btn--primary" type="button" onClick={onPrimaryNavAction}>
              <PlusIcon />
              <span>{t('nav.chooseFiles')}</span>
            </button>
          )}
        </div>
        <div className="mn-tabs">
          <button
            className="mn-tab"
            type="button"
            aria-current={activeTab === 'send' ? 'page' : undefined}
            onClick={() => onTabChange('send')}
          >
            <SendIcon />
            <span>{t('nav.send')}</span>
          </button>
          <button
            className="mn-tab"
            type="button"
            aria-current={activeTab === 'receive' ? 'page' : undefined}
            onClick={() => onTabChange('receive')}
          >
            <ReceiveIcon />
            <span>{t('nav.receive')}</span>
          </button>
        </div>
      </nav>

      <div className="mn-page">
        <header className="mn-top">
          <div className="mn-top-inner">
            <div className="mn-top-text">
              <a className="mn-home" href={portalUrl}>
                <ArrowLeftIcon />
                <span>{t('nav.allApps')}</span>
              </a>
              <h1>{title}</h1>
              <p className="mn-sub">{subtitle}</p>
            </div>
            <div className="mn-top-tools">
              {topTools}
              {/* biome-ignore lint/a11y/useSemanticElements: the App Kit's segmented control is a div group */}
              <div className="mn-seg mn-seg--icons" role="group" aria-label={t('theme.label')}>
                <button
                  type="button"
                  aria-pressed={theme === 'light'}
                  aria-label={t('theme.light')}
                  onClick={() => onThemeChange(theme === 'light' ? 'system' : 'light')}
                >
                  <SunIcon />
                </button>
                <button
                  type="button"
                  aria-pressed={theme === 'dark'}
                  aria-label={t('theme.dark')}
                  onClick={() => onThemeChange(theme === 'dark' ? 'system' : 'dark')}
                >
                  <MoonIcon />
                </button>
              </div>
            </div>
            {onPrimaryNavAction && activeTab === 'send' && (
              <button
                className="mn-fab"
                type="button"
                aria-label={t('nav.chooseFiles')}
                onClick={onPrimaryNavAction}
              >
                <PlusIcon />
              </button>
            )}
          </div>
        </header>

        <main className="mn-main">{children}</main>
      </div>
    </>
  );
}
