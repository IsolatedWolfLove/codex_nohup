import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { ChevronDown, Monitor, Moon, Sun } from 'lucide-react';
import { bindButtonEffects } from './button-effects';
import './button-effects.css';
import './glass.css';

const themes = [
  { value: 'auto', label: '自动', icon: Monitor },
  { value: 'light', label: '白天', icon: Sun },
  { value: 'dark', label: '黑暗', icon: Moon },
] as const;
type Mode = typeof themes[number]['value'];
const storageKey = 'nohop.theme';
const effectsKey = 'nohop.buttonEffects';
const glassKey = 'nohop.surface';
type StyleKey = typeof glassKey | typeof effectsKey;
function enabled(key: StyleKey) {
  try { return localStorage.getItem(key) !== 'simple'; } catch { return true; }
}
function readMode(): Mode {
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch { /* Private browsing. */ }
  return 'auto';
}

const Appearance = createContext<{ mode: Mode; light: boolean; change: (value: Mode) => void;
  effects: boolean; glass: boolean; glassActive: boolean; setStyle: (key: StyleKey, value: string) => void }>({
  mode: 'auto', light: false, change: () => {}, effects: true, glass: true, glassActive: false, setStyle: () => {},
});

function useMedia(query: string) {
  const [media] = useState(() => window.matchMedia(query));
  const [matches, setMatches] = useState(media.matches);
  useLayoutEffect(() => {
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [media]);
  return matches;
}

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState(readMode);
  const [effects, setEffects] = useState(() => enabled(effectsKey));
  const [glass, setGlass] = useState(() => enabled(glassKey));
  const dark = useMedia('(prefers-color-scheme: dark)');
  const opaque = useMedia('(forced-colors: active), (prefers-reduced-transparency: reduce)');
  const reduced = useMedia('(prefers-reduced-motion: reduce)');
  const light = mode === 'light' || (mode === 'auto' && !dark);
  const glassActive = glass && !opaque;
  const animate = effects && !reduced && !opaque;
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = light ? 'light' : 'dark';
  }, [light]);
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-glass', glassActive);
    return () => document.documentElement.removeAttribute('data-glass');
  }, [glassActive]);
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute('data-effects', animate);
    const dispose = animate ? bindButtonEffects() : undefined;
    return () => {
      document.documentElement.removeAttribute('data-effects');
      dispose?.();
    };
  }, [animate]);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) setMode(readMode());
      if (event.key === effectsKey || event.key === null) setEffects(enabled(effectsKey));
      if (event.key === glassKey || event.key === null) setGlass(enabled(glassKey));
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  function change(value: Mode) {
    setMode(value);
    try { localStorage.setItem(storageKey, value); } catch { /* Session only. */ }
  }
  function setStyle(key: StyleKey, value: string) {
    if (key === effectsKey) setEffects(value !== 'simple');
    else setGlass(value !== 'simple');
    try { localStorage.setItem(key, value); } catch { /* Session only. */ }
  }
  return <Appearance.Provider value={{ mode, light, change, effects, glass, glassActive, setStyle }}>{children}</Appearance.Provider>;
}

export function useTerminalAppearance() {
  const { light, glassActive } = useContext(Appearance);
  return { light, glassActive };
}

export function AppearanceSettings() {
  const { effects, glass, setStyle } = useContext(Appearance);
  return <>
    <label>页面材质<select aria-label="页面材质" value={glass ? 'glass' : 'simple'}
      onChange={e => setStyle(glassKey, e.target.value)}>
      <option value="glass">液态玻璃</option><option value="simple">纯色</option>
    </select></label>
    <label>按钮特效<select aria-label="按钮特效" value={effects ? 'enhanced' : 'simple'}
      onChange={e => setStyle(effectsKey, e.target.value)}>
      <option value="enhanced">增强</option><option value="simple">简洁</option>
    </select></label>
  </>;
}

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
