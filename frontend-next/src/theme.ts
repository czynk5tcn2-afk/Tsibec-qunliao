import { useEffect, useState } from 'react';
import { read, write } from './core.mjs';

export type ThemeMode = 'system' | 'light' | 'dark';

function initialMode(): ThemeMode {
  const saved = read('themeMode', null);
  if (saved === 'system' || saved === 'light' || saved === 'dark') return saved;
  const legacy = read('theme', null);
  return legacy === 'light' || legacy === 'dark' ? legacy : 'system';
}

export function useTheme() {
  const [mode, setMode] = useState<ThemeMode>(initialMode);
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  const resolved = mode === 'system' ? (systemDark ? 'dark' : 'light') : mode;

  useEffect(() => {
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => setSystemDark(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
    try { write('themeMode', mode); } catch { /* Theme still works when storage is unavailable. */ }
  }, [mode, resolved]);

  return { themeMode: mode, setThemeMode: setMode, resolvedTheme: resolved };
}
