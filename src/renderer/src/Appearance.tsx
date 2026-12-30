import { flushSync } from 'react-dom';
import { profiles, defaultProfile, readProfile, profileKey, adaptEffects, type Profile } from './visual-profile';
import './themes.css';
import { useLazyView } from './use-lazy-view';
import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { ChevronDown, Monitor, Moon, Sun } from 'lucide-react';
import { bindButtonEffects } from './button-effects';
import { practicing } from './guide/events';
import './button-effects.css';
import './glass.css';

const loadGallery = () => import('./ThemeGallery').then(m => m.ThemeGallery);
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

const Appearance = createContext<{ mode: Mode; light: boolean; change: (value: Mode, origin?: HTMLElement) => void;
  profile: Profile; update: (patch: Partial<Profile>, origin?: HTMLElement) => void; saving: boolean;
  effects: boolean; glass: boolean; glassActive: boolean; setStyle: (key: StyleKey, value: string) => void }>({
  profile: defaultProfile, update: () => {}, saving: false, mode: 'auto', light: false, change: () => {}, effects: true, glass: true, glassActive: false, setStyle: () => {},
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
  const [profile, setProfile] = useState(readProfile);
  const [saving, save] = useState(false);
  useEffect(() => {
    if (import.meta.env.MODE !== 'android' || practicing || !window.nohopAlerts?.powerSaving) return;
    function refresh() { if (!document.hidden) save(!!window.nohopAlerts?.powerSaving?.()); }
    refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    return () => { document.removeEventListener('visibilitychange', refresh); window.removeEventListener('focus', refresh); };
  }, []);
  const oled = profile.theme === 'OLED Black';
  const light = !oled && (mode === 'light' || (mode === 'auto' && !dark));
  const simple = profile.theme === 'Minimal' || oled;
  const fast = saving || profile.speed === 'fast';
  const glassActive = glass && !opaque && !fast && !simple;
  const animate = effects && !reduced && !opaque && !fast && !!profile.motion && !simple;
  useEffect(() => animate ? adaptEffects() : undefined, [animate]);
  useLayoutEffect(() => {
    const root = document.documentElement;
    const [night, day, bg, end] = profiles[profile.theme];
    root.dataset.profile = profile.theme;
    root.dataset.speed = fast ? 'fast' : profile.speed;
    root.dataset.haptics = profile.haptics;
    root.toggleAttribute('data-bottom', profile.bottom);
    root.toggleAttribute('data-still', !animate);
    root.toggleAttribute('data-tinted', !!profile.backdrop || profile.theme !== 'Crystal');
    root.style.setProperty('--accent', profile.accent || (light ? day : night));
    root.style.setProperty('--sky-start', profile.backdrop || bg);
    root.style.setProperty('--sky-end', end);
    root.style.setProperty('--opacity', profile.opacity + '%');
    root.style.setProperty('--round', profile.radius + 'px');
    root.style.setProperty('--strength', String(profile.motion / 100));
  }, [light, profile, animate, fast]);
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
      if (event.key === profileKey || event.key === null) setProfile(readProfile());
      if (event.key === storageKey || event.key === null) setMode(readMode());
      if (event.key === effectsKey || event.key === null) setEffects(enabled(effectsKey));
      if (event.key === glassKey || event.key === null) setGlass(enabled(glassKey));
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  function reveal(apply: () => void, origin?: HTMLElement) {
    if (!animate || !origin || !document.startViewTransition || document.documentElement.hasAttribute('data-busy')) {
      apply(); return;
    }
    const r = origin.getBoundingClientRect();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    const transition = document.startViewTransition(() => flushSync(apply));
    void transition.ready.then(() => document.documentElement.animate({
      clipPath: [0, radius].map(v => 'circle(' + v + 'px at ' + x + 'px ' + y + 'px)'),
    }, { duration: 330, easing: 'ease-out', pseudoElement: '::view-transition-new(root)' })).catch(() => {});
  }
  function update(patch: Partial<Profile>, origin?: HTMLElement) {
    const value = { ...profile, ...patch };
    reveal(() => setProfile(value), origin);
    try { localStorage.setItem(profileKey, JSON.stringify(value)); } catch { /* Session only. */ }
  }
  function change(value: Mode, origin?: HTMLElement) {
    if (oled && value !== 'dark') update({ theme: 'Crystal' });
    reveal(() => setMode(value), origin);
    try { localStorage.setItem(storageKey, value); } catch { /* Session only. */ }
  }
  function setStyle(key: StyleKey, value: string) {
    if (key === effectsKey) setEffects(value !== 'simple');
    else setGlass(value !== 'simple');
    try { localStorage.setItem(key, value); } catch { /* Session only. */ }
  }
  return <Appearance.Provider value={{ mode: oled ? 'dark' : mode, light, change, effects, glass, glassActive, setStyle, profile, update, saving }}>{children}</Appearance.Provider>;
}

export function useTerminalAppearance() {
  const { light, glassActive, profile } = useContext(Appearance);
  return { light, glassActive, oled: profile.theme === 'OLED Black' };
}

export function useThemeChange() { return useContext(Appearance).change; }

export function AppearanceSettings() {
  const { View: Gallery, failed, retry } = useLazyView(loadGallery);
  const { effects, glass, setStyle, profile, update, light, saving } = useContext(Appearance);
  return <>
    <label>性能模式<select aria-label="性能模式" value={profile.speed}
      onChange={e => update({ speed: e.target.value as Profile['speed'] })}>
      <option value="fast">极速</option><option value="balanced">均衡</option><option value="full">极致</option>
    </select></label>
    {saving && <small>系统省电模式已暂时启用极速</small>}
    {Gallery && <Gallery profile={profile} update={update} light={light}/>}
    {failed && <button className="secondary" onClick={retry}>重新加载主题库</button>}
    {import.meta.env.MODE === 'android' && <>
      <label>单手模式<input type="checkbox" checked={profile.bottom} onChange={e => update({ bottom: e.target.checked })}/></label>
      <label>触感反馈<select value={profile.haptics} onChange={e => update({ haptics: e.target.value as Profile['haptics'] })}>
        <option value="auto">按操作区分</option><option value="light">轻触</option><option value="off">关闭</option>
      </select></label>
      <small>横滑标签切换会话。均衡或极致模式下，按住快捷键再滑动，松手发送，滑出取消。</small>
    </>}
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
    <select aria-label="外观模式" value={mode} onChange={event => change(event.target.value as Mode, event.currentTarget)}>
      {themes.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
    </select>
  </label>;
  return <div className="theme-setting">外观模式
    <span role="group" aria-label="外观模式">
      {themes.map(({ icon: Icon, label, value }) => <button key={value} type="button"
        aria-pressed={mode === value} title={value === 'auto' ? '跟随系统' : label}
        onClick={e => change(value, e.currentTarget)}><Icon size={15}/>{label}</button>)}
    </span>
  </div>;
}
