export const profiles = {
  Crystal: ['#68caff', '#145eb2', '#166386', '#504187'],
  Aurora: ['#59efc3', '#007657', '#0a766d', '#563e99'],
  Cyberpunk: ['#fc8cdc', '#9b2475', '#213b91', '#911f68'],
  Sakura: ['#ffadbe', '#aa3150', '#7b4668', '#683b7e'],
  Midnight: ['#a2aeff', '#414ca0', '#102445', '#23194c'],
  'OLED Black': ['#b4d6ff', '#185897', '#000000', '#000000'],
  Minimal: ['#cfdae5', '#34455a', '#172331', '#263447'],
} as const;
export type Profile = {
  theme: keyof typeof profiles; speed: 'fast' | 'balanced' | 'full';
  accent: string; backdrop: string; opacity: number; radius: number; motion: number;
  bottom: boolean; haptics: 'off' | 'light' | 'auto';
};
export const defaultProfile: Profile = {
  theme: 'Crystal', speed: 'balanced', accent: '', backdrop: '', opacity: 64, radius: 18, motion: 100,
  bottom: false, haptics: 'auto',
};
export const profileKey = 'nohop.visual.v1';
export function readProfile(): Profile {
  try {
    const p = JSON.parse(localStorage.getItem(profileKey) ?? '{}');
    const number = (value: unknown, min: number, max: number, fallback: number) =>
      typeof value === 'number' && value >= min && value <= max ? value : fallback;
    const color = (value: unknown) => typeof value === 'string' && /^#[a-f0-9]{6}$/i.test(value) ? value : '';
    return {
      theme: typeof p.theme === 'string' && Object.hasOwn(profiles, p.theme) ? p.theme : 'Crystal',
      speed: ['fast', 'full'].includes(p.speed) ? p.speed : 'balanced',
      accent: color(p.accent), backdrop: color(p.backdrop), opacity: number(p.opacity, 35, 95, 64),
      radius: number(p.radius, 0, 26, 18), motion: number(p.motion, 0, 150, 100),
      bottom: p.bottom === true, haptics: ['off', 'light'].includes(p.haptics) ? p.haptics : 'auto',
    };
  } catch { return defaultProfile; }
}

// Probe only a short burst of frames following interaction. Never run an
// idle animation loop or change xterm's transparency during output.
let traffic: ((bytes: number) => void) | undefined;
export function observeTraffic(bytes: number) { traffic?.(bytes); }

export function adaptEffects() {
  const root = document.documentElement;
  let frame = 0, start = 0, frames = 0, lastProbe = -Infinity;
  let count = 0, volume = 0, since = 0, until = 0, timer = 0;
  function recover() {
    if (until > performance.now()) timer = window.setTimeout(recover, until - performance.now());
    else { timer = 0; root.removeAttribute('data-busy'); }
  }
  function pause(ms: number) {
    until = Math.max(until, performance.now() + ms);
    if (timer) return;
    root.setAttribute('data-busy', '');
    timer = window.setTimeout(recover, ms);
  }
  traffic = bytes => {
    const now = performance.now();
    if (now - since >= 500) { count = volume = 0; since = now; }
    volume += bytes;
    if (++count >= 40 || volume >= 128 * 1024) {
      pause(1800); count = volume = 0;
    }
  };
  function measure(now: number) {
    if (!frames) start = now;
    if (++frames < 10) frame = requestAnimationFrame(measure);
    else {
      frame = 0;
      if (now - start > 300 && !document.hidden) pause(8000);
    }
  }
  function probe() {
    if (frame || timer || performance.now() - lastProbe < 5000) return;
    lastProbe = performance.now(); frames = 0;
    frame = requestAnimationFrame(measure);
  }
  document.addEventListener('pointerdown', probe, true);
  return () => {
    document.removeEventListener('pointerdown', probe, true);
    cancelAnimationFrame(frame); clearTimeout(timer);
    root.removeAttribute('data-busy'); traffic = undefined;
  };
}
