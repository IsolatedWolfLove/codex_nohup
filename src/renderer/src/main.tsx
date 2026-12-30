import { openTerminalFiles } from './terminal-attachments';
import { openCopyMode } from './terminal-copy-events';
import { tabDescription } from './workspace';
import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import '@xterm/xterm/css/xterm.css';
import './styles.css';
import './appearance.css';
import { AppearanceProvider } from './Appearance';
import { GuidedApp } from './guide/GuidedApp';
import { TerminalPane } from './TerminalPane';
import type { RendererMode } from './terminal-rendering';
import type { OpenTerminal } from './use-workspace';
const closeNativeWindow = async () => {
  if (import.meta.env.MODE !== 'android') await (await import('./native-runtime')).closeNativeWindow();
};

type DetachedTerminal = OpenTerminal & {
  server: string;
  scope: string;
  renderer?: RendererMode;
  predictionEnabled?: boolean;
  lowLatency?: boolean;
  fontSize?: number;
  wallpaperShade?: number;
};

function Detached({ initial }: { initial: DetachedTerminal }) {
  const [item, setItem] = useState(initial);
  useEffect(() => window.runtime.EventsOn('terminal:updated', (payload: string) => {
    const next = JSON.parse(payload);
    if (next.key !== initial.key) return;
    if (next.closed) void closeNativeWindow();
    else setItem(next);
  }), [initial.key]);

  return <div className={item.lowLatency === false ? 'detached-terminal with-wallpaper' : 'detached-terminal'}
    style={{ '--terminal-shade': (item.wallpaperShade ?? 45) / 100 } as React.CSSProperties}>
    <div className="detached-heading">
      <strong>{tabDescription(item)}</strong>
      <button disabled={!item.id} onClick={() => openTerminalFiles(item.id)}>发文件给 AI</button>
      <button disabled={!item.id} onClick={() => openCopyMode(item.id)}>复制模式</button>
      <button onClick={() => void closeNativeWindow()}>放回主窗口</button>
    </div>
    {item.id
      ? <TerminalPane key={item.id} item={item} server={item.server} scope={item.scope} renderer={item.renderer}
          fontSize={item.fontSize} lowLatency={item.lowLatency} predictionEnabled={item.predictionEnabled === true}
          active focused onFocus={() => {}}/>
      : <div className="terminal-empty">{item.restoreError
        ? <><p role="alert">{item.restoreError}</p>
            <button className="secondary" onClick={() => void closeNativeWindow()}>放回主窗口重试</button></>
        : '正在恢复连接…'}</div>}
  </div>;
}

async function start() {
  if (import.meta.env.MODE === 'android') {
    const { installAndroidRuntime } = await import('./android-runtime');
    installAndroidRuntime();
  } else { (await import('./native-runtime')).installNativeRuntime(); }
  const detachedPayload = import.meta.env.MODE === 'android' ? null : new URLSearchParams(location.search).get('terminal');
  const detached = detachedPayload ? JSON.parse(detachedPayload) as DetachedTerminal : null;
  const resize = () => {
    const height = window.visualViewport?.height ?? window.innerHeight;
    document.documentElement.style.setProperty('--app-height', `${height}px`);
    const touch = import.meta.env.MODE === 'android' || window.matchMedia('(pointer: coarse)').matches;
    document.documentElement.classList.toggle('short-screen', touch && height <= 420);
  };
  resize();
  window.visualViewport?.addEventListener('resize', resize);
  window.addEventListener('resize', resize);
  const native = window.runtime as unknown as { WindowMinimise?: () => void; WindowToggleMaximise?: () => void; Quit?: () => void };
  const framed = import.meta.env.MODE !== 'android' && !!native?.WindowMinimise;
  if (framed) document.body.classList.add('custom-frame');
  ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><AppearanceProvider>
    {framed && <div className="window-controls" onDoubleClick={() => native.WindowToggleMaximise?.()}>
      <span><img src="./appicon.png" alt=""/>Nohop Codex</span>
      <button aria-label="最小化" onClick={() => native.WindowMinimise?.()}>—</button>
      <button aria-label="最大化或还原" onClick={() => native.WindowToggleMaximise?.()}>□</button>
      <button aria-label="关闭窗口" onClick={() => native.Quit?.()}>×</button>
    </div>}
    {detached ? <Detached initial={detached}/> : <GuidedApp/>}
  </AppearanceProvider></React.StrictMode>);
}
void start();
