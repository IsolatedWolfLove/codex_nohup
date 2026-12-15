import { useEffect, useState } from 'react';

// Keep the loader stable at module scope. A failed import only affects the
// pane that needs it, and closing the pane while loading discards the result.
export function useLazyView<T>(load: () => Promise<T>) {
  const [View, setView] = useState<T>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    void load().then(component => {
      if (current) setView(() => component);
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [load, attempt]);

  return {
    View, failed,
    retry() { setFailed(false); setAttempt(value => value + 1); },
  };
}
