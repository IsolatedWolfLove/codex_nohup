import { useEffect, useState } from 'react';
import { closeMinutesKey, readCloseMinutes } from './idle-tabs';
import type { RendererMode } from './terminal-rendering';
import { predictionStorageKey, readPredictionMode, type PredictionMode } from './terminal-prediction';

export function useTerminalSettings() {
  const [idleMinutes, setIdleMinutes] = useState(readCloseMinutes);
  useEffect(() => {
    try { localStorage.setItem(closeMinutesKey, String(idleMinutes)); } catch { /* Optional preference. */ }
  }, [idleMinutes]);
  const [fontSize, setFontSize] = useState(() => {
    try {
      const size = Number(localStorage.getItem('nohop.fontSize'));
      if (Number.isInteger(size) && size >= 10 && size <= 26) return size;
    } catch { /* device storage unavailable */ }
    return 14;
  });
  useEffect(() => {
    try { localStorage.setItem('nohop.fontSize', String(fontSize)); } catch { /* device storage unavailable */ }
  }, [fontSize]);
  const [wallpaperShade, setWallpaperShade] = useState(() => {
    try {
      const saved = localStorage.getItem('nohop.wallpaperShade');
      const value = saved === null ? 45 : Number(saved);
      return Number.isFinite(value) ? Math.min(90, Math.max(15, value)) : 45;
    } catch { return 45; }
  });
  useEffect(() => {
    try { localStorage.setItem('nohop.wallpaperShade', String(wallpaperShade)); } catch { /* Optional preference. */ }
  }, [wallpaperShade]);
  const [renderer, setRenderer] = useState<RendererMode>(() => {
    try {
      const stored = localStorage.getItem('nohop.renderer');
      if (stored === 'dom' || stored === 'webgl') return stored;
    } catch { /* Fall back to hardware detection. */ }
    return 'auto';
  });
  useEffect(() => {
    try { localStorage.setItem('nohop.renderer', renderer); } catch { /* Optional preference. */ }
  }, [renderer]);
  const [lowLatency, setLowLatency] = useState(() => {
    try { return localStorage.getItem('nohop.lowLatency') !== '0'; } catch { return true; }
  });
  useEffect(() => {
    try { localStorage.setItem('nohop.lowLatency', lowLatency ? '1' : '0'); } catch { /* Storage may be unavailable in a webview. */ }
    document.body.classList.toggle('low-latency', lowLatency);
  }, [lowLatency]);
  const [predictionMode, setPredictionMode] = useState<PredictionMode>(() => readPredictionMode());
  const changePredictionMode = (mode: PredictionMode) => {
    setPredictionMode(mode);
    try { localStorage.setItem(predictionStorageKey, mode); } catch { /* The in-memory setting still works. */ }
  };

  return { idleMinutes, setIdleMinutes, fontSize, setFontSize, renderer, setRenderer, lowLatency, setLowLatency,
    wallpaperShade, setWallpaperShade, predictionMode, changePredictionMode };
}
