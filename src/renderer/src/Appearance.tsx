import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { ChevronDown, Monitor, Moon, Sun } from 'lucide-react';
import { bindButtonEffects } from './button-effects';
import './button-effects.css';

const themes = [
  { value: 'auto', label: '自动', icon: Monitor },
  { value: 'light', label: '白天', icon: Sun },
  { value: 'dark', label: '黑暗', icon: Moon },
] as const;
type Mode = typeof themes[number]['value'];
const storageKey = 'nohop.theme';
const effectsKey = 'nohop.buttonEffects';
function readEffects() {
  try { return localStorage.getItem(effectsKey) !== 'simple'; } catch { return true; }
}
function readMode(): Mode {
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch { /* Private browsing. */ }
  return 'auto';
}

const Appearance = createContext<{ mode: Mode; light: boolean; change: (value: Mode) => void;
  effects: boolean; setEffects: (enabled: boolean) => void }>({
  mode: 'auto', light: false, change: () => {}, effects: true, setEffects: () => {},
});

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState(readMode);
  const [effects, enable] = useState(readEffects);
  const [system] = useState(() => window.matchMedia('(prefers-color-scheme: dark)'));
  const [dark, setDark] = useState(system.matches);
  const light = mode === 'light' || (mode === 'auto' && !dark);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = light ? 'light' : 'dark';
  }, [light]);
  useLayoutEffect(() => {
    if (!effects) return;
    const media = window.matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active), (prefers-reduced-transparency: reduce)');
    let dispose: (() => void) | undefined;
    function update() {
      dispose?.();
      document.documentElement.toggleAttribute('data-effects', !media.matches);
      dispose = media.matches ? undefined : bindButtonEffects();
    }
    update();
    media.addEventListener('change', update);
    return () => {
      media.removeEventListener('change', update);
      document.documentElement.removeAttribute('data-effects');
      dispose?.();
    };
  }, [effects]);
  useEffect(() => {
    const update = () => setDark(system.matches);
    const sync = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) setMode(readMode());
      if (event.key === effectsKey || event.key === null) enable(readEffects());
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
  function setEffects(enabled: boolean) {
    enable(enabled);
    try { localStorage.setItem(effectsKey, enabled ? 'enhanced' : 'simple'); } catch { /* Session only. */ }
  }
  return <Appearance.Provider value={{ mode, light, change, effects, setEffects }}>{children}</Appearance.Provider>;
}

export const useLightTheme = () => useContext(Appearance).light;

export function ButtonEffectsSetting() {
  const { effects, setEffects } = useContext(Appearance);
  return <label>按钮特效<select aria-label="按钮特效" value={effects ? 'enhanced' : 'simple'}
    onChange={e => setEffects(e.target.value === 'enhanced')}>
    <option value="enhanced">增强</option><option value="simple">简洁</option>
  </select></label>;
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
