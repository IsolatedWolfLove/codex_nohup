import type { ComponentProps } from 'react';
import type { FileBrowser } from './FileBrowser';
import { useLazyView } from './use-lazy-view';

const loadBrowser = () => import('./FileBrowser').then(module => module.FileBrowser);

export function FilePage(props: ComponentProps<typeof FileBrowser>) {
  const { View, failed, retry } = useLazyView(loadBrowser);
  if (View) return <View {...props}/>;
  return <main className="files-page">
    <header className="files-header"><button onClick={props.onBack}>返回终端</button>
      <span role="status">{failed ? '文件浏览器加载失败' : '正在打开文件浏览器…'}</span>
      {failed && <button onClick={retry}>重试</button>}
    </header>
  </main>;
}
