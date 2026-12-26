export function haptic(action: 'tap' | 'select' | 'confirm') {
  if (import.meta.env.MODE !== 'android' || !window.nohopAlerts) return;
  const mode = document.documentElement.dataset.haptics;
  if (mode === 'off') return;
  if (window.nohopAlerts.feedback) window.nohopAlerts.feedback(mode === 'light' ? 'tap' : action);
  else window.nohopAlerts.keyFeedback?.();
}
