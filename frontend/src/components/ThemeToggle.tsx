import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { DesktopOutlined, MoonOutlined, SunOutlined } from '@ant-design/icons';
import { Segmented } from 'antd';

export type ThemeMode = 'system' | 'light' | 'dark';

interface ThemeContextValue {
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
  isDark: boolean;
}

const ThemeContext = createContext<ThemeContextValue>({
  mode: 'system',
  setMode: () => {},
  isDark: false,
});

function getSystemDark(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem('pulp_webui_theme');
    return saved === 'light' || saved === 'dark' || saved === 'system' ? saved : 'system';
  });
  const [systemDark, setSystemDark] = useState<boolean>(getSystemDark);

  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const isDark = mode === 'dark' || (mode === 'system' && systemDark);

  useEffect(() => {
    localStorage.setItem('pulp_webui_theme', mode);
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
  }, [mode, isDark]);

  return (
    <ThemeContext.Provider value={{ mode, setMode, isDark }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useThemeMode() {
  return useContext(ThemeContext);
}

export function ThemeToggle() {
  const { mode, setMode } = useThemeMode();

  return (
    <Segmented<ThemeMode>
      size="small"
      aria-label="切换浅色与深色主题"
      value={mode}
      onChange={(v) => setMode(v)}
      options={[
        { value: 'system', icon: <DesktopOutlined />, title: '跟随系统' },
        { value: 'light', icon: <SunOutlined />, title: '浅色模式' },
        { value: 'dark', icon: <MoonOutlined />, title: '深色模式' },
      ]}
    />
  );
}
