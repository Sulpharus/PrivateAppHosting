import { useCallback, useEffect, useState } from 'react';
import type { I18nParams } from '../mininode';

export interface UseI18nResult {
  t: (key: string, params?: I18nParams) => string;
  lang: 'de' | 'en';
  locale: 'de-DE' | 'en-GB';
}

export function useI18n(): UseI18nResult {
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!window.mnI18n) return;
    return window.mnI18n.onChange(() => {
      setTick((n) => n + 1);
    });
  }, []);

  const t = useCallback(
    (key: string, params?: I18nParams): string => {
      void tick;
      return window.mnI18n ? window.mnI18n.t(key, params) : key;
    },
    [tick],
  );

  const lang = window.mnI18n?.lang ?? 'de';
  const locale = window.mnI18n?.locale ?? 'de-DE';

  return { t, lang, locale };
}
