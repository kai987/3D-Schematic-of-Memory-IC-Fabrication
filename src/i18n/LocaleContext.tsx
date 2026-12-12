import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { getKioxiaProcessContent } from '../data/kioxiaProcesses';
import NandWaferDiagram from '../components/NandWaferDiagram';
import { getProfileUI } from './profileUI';
import { getDemoRoute } from '../data/modelProfiles';
import type { ModelProfile } from '../data/modelProfiles';
import type { Locale, Theme } from './types';

const PREFERENCE_KEY = 'fab15-display-v1';

function readPreferences(): { locale: Locale; theme: Theme; profile: ModelProfile } {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFERENCE_KEY) ?? '{}');
    return {
      locale: ['ja', 'en', 'zh'].includes(saved?.locale) ? saved.locale : 'ja',
      theme: ['day', 'night'].includes(saved?.theme) ? saved.theme : 'day',
      profile: ['micron', 'kioxia'].includes(saved?.profile) ? saved.profile : 'kioxia',
    };
  } catch { return { locale: 'ja', theme: 'day', profile: 'kioxia' }; }
}

type MicronData = typeof import('../micron');

function useDisplayPreferences() {
  const [preferences, setPreferences] = useState(readPreferences);
  const [micron, setMicron] = useState<MicronData | null>(null);
  const [failed, setFailed] = useState(false);
  const { profile, locale, theme } = preferences;
  useEffect(() => {
    if (profile !== 'micron' || micron || failed) return;
    let active = true;
    import('../micron').then(
      data => { if (active) setMicron(data); },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, [profile, micron, failed]);

  const content = useMemo(() => profile === 'kioxia'
    ? getKioxiaProcessContent(locale)
    : micron?.getProcessContent(locale), [micron, profile, locale]);
  const text = useMemo(() => getProfileUI(locale, profile), [locale, profile]);
  useEffect(() => {
    document.documentElement.lang = locale === 'zh' ? 'zh-CN' : locale;
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.model = profile;
    if (!content) return;
    document.title = content.modelTitle;
    document.querySelector('meta[name="description"]')?.setAttribute('content', content.scopeNote);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'night' ? '#111e2b' : '#ffffff');
    try { localStorage.setItem(PREFERENCE_KEY, JSON.stringify({ locale, theme, profile })); } catch { /* Preferences still work when storage is unavailable. */ }
  }, [locale, theme, profile, content]);
  const setProfile = (next: ModelProfile) => {
    setFailed(false);
    setPreferences(current => ({ ...current, profile: next }));
  };
  const WaferDiagram = profile === 'kioxia' ? NandWaferDiagram : micron?.WaferDiagram;
  if (!content || !WaferDiagram) return { loading: true as const, failed, text, setProfile };
  return {
    loading: false as const,
    WaferDiagram,
    ...content, text, locale, theme, profile, demoRoute: getDemoRoute(profile),
    setLocale: (next: Locale) => setPreferences(current => ({ ...current, locale: next })),
    setTheme: (next: Theme) => setPreferences(current => ({ ...current, theme: next })),
    setProfile,
  };
}

type LoadedPreferences = Extract<ReturnType<typeof useDisplayPreferences>, { loading: false }>;
const LocaleContext = createContext<LoadedPreferences | null>(null);

export function LocaleProvider({ children }: { children: ReactNode }) {
  const value = useDisplayPreferences();
  if (value.loading) {
    const { text, failed, setProfile } = value;
    if (!failed) return <div role="status" className="scene-loading">{text.scene.loading}</div>;
    return <div role="alert" className="scene-error">
      <p>{text.scene.loadFailed}</p>
      <button onClick={() => setProfile('micron')}>{text.scene.retry}</button>
      <button onClick={() => setProfile('kioxia')}>KIOXIA</button>
    </div>;
  }
  return <LocaleContext value={value}>{children}</LocaleContext>;
}

export function useI18n() {
  const context = useContext(LocaleContext);
  if (!context) throw new Error('LocaleProvider is missing.');
  return context;
}
