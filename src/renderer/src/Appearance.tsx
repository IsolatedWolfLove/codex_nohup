import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { ChevronDown, Monitor, Moon, Sun } from 'lucide-react';

const themes = [
  { value: 'auto', label: '自动', icon: Monitor },
  { value: 'light', label: '白天', icon: Sun },
  { value: 'dark', label: '黑暗', icon: Moon },
] as const;
type Mode = typeof themes[number]['value'];
const storageKey = 'nohop.theme';
function readMode(): Mode {
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch { /* Private browsing. */ }
  return 'auto';
}

const Appearance = createContext<{ mode: Mode; light: boolean; change: (value: Mode) => void }>({
  mode: 'auto', light: false, change: () => {},
});

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState(readMode);
  const [system] = useState(() => window.matchMedia('(prefers-color-scheme: dark)'));
  const [dark, setDark] = useState(system.matches);
  const light = mode === 'light' || (mode === 'auto' && !dark);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = light ? 'light' : 'dark';
  }, [light]);
  useEffect(() => {
    const update = () => setDark(system.matches);
    const sync = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) setMode(readMode());
    };
    update();
    system.addEventListener('change', update);
    window.addEventListener('storage', sync);
    return () => {
      system.removeEventListener('change', update);
      window.removeEventListener('storage', sync);
    };
  }, [system]);
  function change(value: Mode) {
    setMode(value);
    try { localStorage.setItem(storageKey, value); } catch { /* Session only. */ }
  }
  return <Appearance.Provider value={{ mode, light, change }}>{children}</Appearance.Provider>;
}

export const useLightTheme = () => useContext(Appearance).light;

export function ThemePicker({ compact = false }: { compact?: boolean }) {
  const { mode, change } = useContext(Appearance);
  const current = themes.find(option => option.value === mode)!;
  if (compact) return <label className="theme-picker" title="外观模式 · 自动跟随系统">
    <current.icon size={15}/><span>{current.label}</span><ChevronDown size={13}/>
    <select aria-label="外观模式" value={mode} onChange={event => change(event.target.value as Mode)}>
      {themes.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
    </select>
  </label>;
  return <div className="theme-setting">外观模式
    <span role="group" aria-label="外观模式">
      {themes.map(({ icon: Icon, label, value }) => <button key={value} type="button"
        aria-pressed={mode === value} title={value === 'auto' ? '跟随系统' : label}
        onClick={() => change(value)}><Icon size={15}/>{label}</button>)}
    </span>
  </div>;
}
