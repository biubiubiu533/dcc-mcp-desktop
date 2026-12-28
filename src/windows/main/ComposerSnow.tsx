import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Snowflake } from 'lucide-react';
import { saveHomePreferences, snowModes, useHomePreferences } from './homePreferences';
import { inSnowSeason } from './homeSuggestions';
import './composerSnow.css';

export function SnowPreference() {
  const { t } = useTranslation();
  const snow = useHomePreferences(state => state.snow);
  return <fieldset className="min-w-0 p-1 text-xs text-[var(--dcc-secondary)]">
    <legend className="flex items-center gap-2 pb-1">
      <Snowflake aria-hidden size={14} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">{t('chatLayout.snow')}</span>
    </legend>
    <div className="grid grid-cols-3 rounded-lg bg-[var(--dcc-inset)] p-0.5">
      {snowModes.map(mode => <button type="button" key={mode} data-snow-mode={mode}
        aria-pressed={snow === mode} onClick={() => saveHomePreferences({ snow: mode })}
        className="min-h-8 shrink-0 whitespace-nowrap rounded-md px-1 hover:bg-[var(--dcc-hover)] aria-pressed:bg-[var(--dcc-active)] aria-pressed:text-[var(--dcc-text)]">
        {t('chatLayout.' + mode)}
      </button>)}
    </div>
  </fieldset>;
}

export const ComposerSnow = memo(function ComposerSnow({ empty, background = false }: {
  empty: boolean;
  background?: boolean;
}) {
  const snow = useHomePreferences(state => state.snow);
  const [season, setSeason] = useState(() => inSnowSeason(new Date()));
  const [reduced, setReduced] = useState(() =>
    !!globalThis.window?.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const check = () => {
      setSeason(inSnowSeason(new Date()));
      setReduced(!!query?.matches);
    };
    window.addEventListener('focus', check);
    query?.addEventListener?.('change', check);
    return () => {
      window.removeEventListener('focus', check);
      query?.removeEventListener?.('change', check);
    };
  }, []);
  if (snow === 'off' || !empty || !season || reduced) return null;
  return <div className="dcc-composer-snow" aria-hidden data-snow={snow} data-background={background || undefined}>
    {Array.from({ length: snow === 'festive' ? 24 : 12 }, (_, index) => (
      <i key={index} style={{
        left: `${(index * 37 + 3) % 98}%`,
        top: background ? `${(index * 17) % 86}%` : undefined,
        animationDelay: `${-(index * 0.83)}s`,
        animationDuration: `${5.8 + (index % 4) * 0.7}s`,
        ['--snow-size' as string]: `${(snow === 'festive' ? 11 : 7) + (index % 3) * 2}px`,
      }}>✦</i>
    ))}
  </div>;
});
