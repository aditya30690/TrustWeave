import { useCallback, useEffect, useState } from 'react';

/*
  Shared theme preference for TrustWeave.

  - The user chooses 'light', 'dark' or 'system'.
  - 'system' follows the device setting (prefers-color-scheme) and updates live.
  - The choice is kept in localStorage (a theme choice is not sensitive).
  - The resolved theme ('light' | 'dark') is also written to
    <html data-theme="...">, so other pages can style themselves with
    [data-theme='light'] / [data-theme='dark'] when they are ready.
*/

export const THEME_STORAGE_KEY = 'trustweave-theme';
export const THEME_PREFERENCES = ['light', 'dark', 'system'];

// Same-tab broadcast, so every component that uses useTheme() follows a change made in any of them (the 'storage'
// event below only reaches other tabs).
const THEME_EVENT = 'trustweave-theme-changed';

const DARK_QUERY = '(prefers-color-scheme: dark)';

function systemPrefersDark() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(DARK_QUERY).matches
    : false;
}

export function readThemePreference() {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return THEME_PREFERENCES.includes(stored) ? stored : 'system';
  } catch {
    return 'system'; // storage blocked or unavailable
  }
}

function saveThemePreference(preference) {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    /* storage unavailable: the choice still applies for this visit */
  }
}

export function useTheme() {
  // Both values are read synchronously, so the first render already has the
  // correct theme and there is no flash of the wrong one.
  const [preference, setPreference] = useState(readThemePreference);
  const [systemDark, setSystemDark] = useState(systemPrefersDark);

  // Follow the operating-system setting while it changes.
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia(DARK_QUERY);
    const onChange = (event) => setSystemDark(event.matches);
    if (query.addEventListener) {
      query.addEventListener('change', onChange);
      return () => query.removeEventListener('change', onChange);
    }
    query.addListener(onChange); // older Safari
    return () => query.removeListener(onChange);
  }, []);

  // Keep other open tabs in step with the saved choice.
  useEffect(() => {
    const onStorage = (event) => {
      if (event.key === THEME_STORAGE_KEY) setPreference(readThemePreference());
    };
    const onChanged = (event) => {
      if (THEME_PREFERENCES.includes(event.detail)) setPreference(event.detail);
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(THEME_EVENT, onChanged);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(THEME_EVENT, onChanged);
    };
  }, []);

  const theme = preference === 'system' ? (systemDark ? 'dark' : 'light') : preference;

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const choosePreference = useCallback((next) => {
    if (!THEME_PREFERENCES.includes(next)) return;
    setPreference(next);
    saveThemePreference(next);
    window.dispatchEvent(new CustomEvent(THEME_EVENT, { detail: next }));
  }, []);

  return { preference, theme, setPreference: choosePreference };
}