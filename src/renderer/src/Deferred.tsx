import type { ComponentType } from 'react';
import { useLazyView } from './use-lazy-view';
import { Dialog } from './TerminalTools';

export function deferred<P extends object>(load: () => Promise<ComponentType<P>>) {
  return function Deferred(props: P & { dismiss: () => void }) {
    const { View, failed, retry } = useLazyView(load);
    if (View) return <View {...props}/>;
    if (!failed) return null;
    return <Dialog title="加载失败" close={props.dismiss}>
      <button className="secondary" onClick={retry}>重试</button>
    </Dialog>;
  };
}
