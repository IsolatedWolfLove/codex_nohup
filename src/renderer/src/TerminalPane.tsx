import type { ComponentProps } from 'react';
import type { TerminalView } from './TerminalView';
import { useLazyView } from './use-lazy-view';

const loadTerminal = () => import('./TerminalView').then(module => module.TerminalView);

// Start fetching xterm alongside the first session request. The pane still
// owns error reporting and retry, and the connection screen stays lazy.
export function prepareTerminal() {
  void loadTerminal().catch(() => {});
}

// The backend replays buffered output when the mounted xterm reports ready.
export function TerminalPane(props: ComponentProps<typeof TerminalView>) {
  const { View, failed, retry } = useLazyView(loadTerminal);
  if (View) return <View {...props}/>;
  return <div className="terminal-empty" role="status">
    {failed ? <><p>终端组件加载失败</p><button className="secondary" onClick={retry}>重试</button></>
      : '正在加载终端…'}
  </div>;
}
