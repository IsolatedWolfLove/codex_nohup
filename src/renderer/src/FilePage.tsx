import { useEffect, useState, type ComponentProps } from 'react';

type Browser = typeof import('./FileBrowser')['FileBrowser'];

// Keep Markdown and the file tools out of the terminal entry point.
// A failed chunk load leaves the workspace usable and can be retried.
export function FilePage(props: ComponentProps<Browser>) {
  const [View, setView] = useState<Browser>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    void import('./FileBrowser').then(module => {
      if (current) setView(() => module.FileBrowser);
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [attempt]);
  if (View) return <View {...props}/>;
  return <main className="files-page">
    <header className="files-header"><button onClick={props.onBack}>返回终端</button>
      <span role="status">{failed ? '文件浏览器加载失败' : '正在打开文件浏览器…'}</span>
      {failed && <button onClick={() => { setFailed(false); setAttempt(attempt + 1); }}>重试</button>}
    </header>
  </main>;
}
