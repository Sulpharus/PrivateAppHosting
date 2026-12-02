import { useI18n } from '../i18n/useI18n';

interface HowItWorksProps {
  wasmReady: boolean;
}

export function HowItWorks({ wasmReady }: HowItWorksProps) {
  const { t } = useI18n();

  return (
    <details className="mn-more">
      <summary>{t('how.summary')}</summary>
      <div className="dt-how-body">
        <p>{t('how.p2p')}</p>
        <p>{t('how.resilience')}</p>
        <p>{t('how.privacy')}</p>
        {!wasmReady && <p className="mn-note">{t('how.engineLoading')}</p>}
      </div>
    </details>
  );
}
