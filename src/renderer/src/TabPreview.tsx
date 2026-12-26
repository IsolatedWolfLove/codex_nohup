import { useEffect, useState } from 'react';
import { previewLines } from './terminal-previews';

export function allowPreview() {
  try { return localStorage.getItem('nohop.preview.hidden') !== '1'; } catch { return false; }
}

export function TabPreview({ id, label }: { id: string; label: string }) {
  const [text, setText] = useState(() => allowPreview() ? previewLines(id) : '');
  useEffect(() => {
    function refresh() {
      setText(document.hidden || !allowPreview() ? '' : previewLines(id));
    }
    refresh();
    const timer = window.setInterval(refresh, 1200);
    document.addEventListener('visibilitychange', refresh);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, [id]);
  return <div className="tab-snapshot" role="tooltip"><strong>{label}</strong><pre>{text || '暂无可见输出'}</pre></div>;
}
