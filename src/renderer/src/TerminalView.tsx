import { observeTraffic } from './visual-profile';
import { mobile, practicing } from './guide/events';
import { useTerminalAppearance } from './Appearance';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import type { TerminalEvent, TerminalScrollState } from '../../shared/contracts';
import { desktop } from './desktop-api';
import type { Activity } from './activity';
import { pasteDraft } from './terminal-input';
import { errorMessage } from './error-message';
import { MobileKeys } from './MobileKeys';
import { registerPreview } from './terminal-previews';
import { bufferPoint } from './terminal-copy';
import type { FileAction } from './remote-paths';
import { bindTerminalAlerts } from './terminal-alerts';
import { bindTerminalGraphics } from './terminal-graphics';
import { bindTerminalLayout, rememberTerminalCellSize } from './terminal-layout';
import { bindTerminalOutput } from './terminal-output';
import { bindTerminalPrediction } from './terminal-prediction-view';
import { bindTerminalRendering, type RendererMode } from './terminal-rendering';
import { bindTerminalScrolling } from './terminal-scrolling';
import { TerminalAttachments } from './TerminalAttachments';
import { TerminalDrop } from './TerminalDrop';
import { useTerminalAttachments } from './use-terminal-attachments';
import { useTerminalClipboard } from './use-terminal-clipboard';
import type { OpenTerminal } from './use-workspace';
import { tabDescription } from './workspace';

const lightTerminalTheme = {
  foreground: '#1c304a', cursor: '#006b78', cursorAccent: '#ffffff', selectionBackground: '#3a88ec4d',
  black: '#19263b', red: '#b02645', green: '#097347', yellow: '#8e5707', blue: '#185aba', magenta: '#8437ac', cyan: '#006b7e', white: '#53667f',
  brightBlack: '#69788c', brightRed: '#c32b53', brightGreen: '#007450', brightYellow: '#905a00', brightBlue: '#005fcb', brightMagenta: '#883bbb', brightCyan: '#00748b', brightWhite: '#293d59',
};
const darkTerminalTheme = {
  foreground: '#e1e9f2', cursor: '#65e1cc', cursorAccent: '#0b121a', selectionBackground: '#6094cb68',
  black: '#282234', red: '#f38ba8', green: '#a6e3a1', yellow: '#f9e2af', blue: '#89b4fa', magenta: '#cba6f7', cyan: '#94e2d5', white: '#ddd6ee',
  brightBlack: '#9385a8', brightRed: '#ffadc1', brightGreen: '#c2f0b6', brightYellow: '#ffedc4', brightBlue: '#b4d2ff', brightMagenta: '#e0c2ff', brightCyan: '#b2f0e6', brightWhite: '#ffffff',
};

function terminalTheme(light: boolean, solid: boolean, oled: boolean) {
  const palette = light ? lightTerminalTheme : darkTerminalTheme;
  return { ...palette, background: solid ? (oled ? '#000000' : palette.cursorAccent) : '#00000000' };
}

interface TerminalViewProps {
  item: OpenTerminal;
  codexRun?: Activity;
  server: string;
  scope: string;
  active: boolean;
  focused: boolean;
  fontSize?: number;
  lowLatency?: boolean;
  renderer?: RendererMode;
  predictionEnabled: boolean;
  onFocus: () => void;
  onToggleFocus?: () => void;
  onFile?: FileAction;
  onRetry?: () => void;
}

export function TerminalView({
  item, server, scope, active, focused, codexRun, fontSize = 14, lowLatency = true,
  renderer = 'auto', predictionEnabled, onFocus, onFile, onToggleFocus, onRetry,
}: TerminalViewProps) {
  const { light, glassActive, oled } = useTerminalAppearance();
  // Let xterm draw the glyphs over a static backing in both DOM and WebGL.
  const solid = lowLatency && !glassActive;
  const draft = useRef('');
  const closed = useRef(false);
  const surface = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const fit = useRef<(() => void) | null>(null);
  const scrolling = useRef<ReturnType<typeof bindTerminalScrolling> | null>(null);
  const prediction = useRef<ReturnType<typeof bindTerminalPrediction> | null>(null);
  const graphics = useRef<((mode: RendererMode) => void) | null>(null);
  const modeRef = useRef(renderer);
  modeRef.current = renderer;
  const activeRef = useRef(active);
  activeRef.current = active;
  const [scrollState, setScrollState] = useState<TerminalScrollState>({ lines: 0, position: 0, rows: 24 });
  const [viewRevision, setViewRevision] = useState(0);
  const [outputError, setOutputError] = useState('');
  const automaticReplay = useRef(true);
  const [scrollError, setScrollError] = useState('');
  const [inputReady, setInputReady] = useState(false);
  const resetPrediction = useCallback(() => prediction.current?.reset(true), []);
  const { imageProgress, imageNotice, cancelImage, uploadImage, insert } =
    useTerminalAttachments(item, active && !item.ended, terminal, resetPrediction);
  const clipboard = useTerminalClipboard(item, server, scope, focused, terminal, resetPrediction, uploadImage, onFile);

  useEffect(() => {
    if (!surface.current) return;
    const instance = new Terminal({
      cols: item.cols ?? 120,
      rows: item.rows ?? 32,
      cursorBlink: !lowLatency,
      convertEol: false,
      fontFamily: 'JetBrains Mono, Cascadia Code, monospace',
      fontSize,
      lineHeight: 1.12,
      allowTransparency: !solid,
      theme: terminalTheme(light, solid, oled),
    });
    const view = crypto.randomUUID();
    const addon = new FitAddon();
    instance.loadAddon(addon); instance.open(surface.current);
    const unregister = registerPreview(item.id, instance);
    const visible = () => activeRef.current && document.visibilityState === 'visible';
    const rendererControl = bindTerminalGraphics(instance, visible, () => fit.current?.());
    graphics.current = rendererControl.update;
    const rendering = bindTerminalRendering(instance, visible);
    let frame = 0;
    let disposed = false;
    const initialSynced = item.cols && item.rows ? `${item.cols}:${item.rows}` : '';
    const layout = bindTerminalLayout(() => {
      if (!activeRef.current || !surface.current?.clientWidth || !surface.current.clientHeight) return null;
      addon.fit();
      rememberTerminalCellSize(instance);
      return { cols: instance.cols, rows: instance.rows };
    }, (cols, rows) => desktop.resizeTerminal(item.id, cols, rows),
    () => desktop.readyTerminalView(item.id, view), rendering.refresh,
    (error) => setScrollError(errorMessage(error)), initialSynced);
    const scheduleFit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => layout.fit());
    };
    terminal.current = instance; fit.current = scheduleFit;
    // Register prediction's capture listeners before the scroller, which stops
    // wheel propagation after taking ownership of the event.
    const predictor = bindTerminalPrediction(instance, surface.current,
      data => { scrolling.current?.input(); return desktop.writeTerminal(item.id, data); },
      error => instance.writeln(`\r\n${errorMessage(error)}`),
      visible);
    prediction.current = predictor;
    const copyEvents = clipboard.bind(instance, surface.current);
    const alerts = bindTerminalAlerts(instance, item.id);
    // Replaying an old tmux device query in a detached window would otherwise
    // type its response into the current prompt, next to the user's attachments.
    instance.parser.registerCsiHandler({ final: 'c' }, () => alerts.replay);
    instance.parser.registerCsiHandler({ prefix: '>', final: 'c' }, () => alerts.replay);
    const scroller = bindTerminalScrolling(instance, surface.current, item.backend, item.id, desktop,
      (state) => { if (state.position < state.lines) predictor.reset(true); setScrollState(state); setScrollError(''); },
      (error) => setScrollError(errorMessage(error)), visible);
    scrolling.current = scroller;
    scheduleFit();
    void document.fonts.ready.then(() => { if (!disposed) scheduleFit(); });
    closed.current = false;
    let initialized = false;
    setInputReady(false);
    const output = bindTerminalOutput(view, (data, event, parsed) => {
      if (!event.replay && activeRef.current) observeTraffic(data.length);
      rendering.observe(data);
      // A background tab starts its PTY view only when it first becomes
      // visible. Let xterm parse its paste mode before attaching an image.
      const complete = initialized || event.moreReplay ? parsed : () => {
        parsed();
        if (!initialized && !disposed) { initialized = true; setInputReady(true); }
      };
      if (event.replay) {
        copyEvents.startReplay();
        alerts.replay = true;
        instance.write(data, () => {
          if (!event.moreReplay) { copyEvents.finishReplay(); alerts.replay = false; }
          complete();
        });
      } else predictor.write(data, complete);
    }, through => desktop.ackTerminal(item.id, view, through), error => {
      if (disposed || closed.current) return;
      closed.current = true;
      predictor.stop();
      setInputReady(false);
      // A fresh view replays retained history from the same PTY. Never
      // reconnect SSH, start another process or resend keyboard input.
      if (automaticReplay.current) {
        automaticReplay.current = false;
        setViewRevision(n => n + 1);
      } else setOutputError(errorMessage(error));
    });
    const unsubscribe = desktop.onTerminalEvent((event: TerminalEvent) => {
      if (event.type === 'disconnected' && event.connectionId === item.connectionId) { closed.current = true; alerts.stop(); copyEvents.stop(); predictor.stop(); return; }
      if (event.terminalId !== item.id) return;
      if (event.type === 'data') output.receive(event);
      if (event.type === 'error' || event.type === 'exit') { closed.current = true; alerts.stop(); copyEvents.stop(); predictor.stop(); }
      if (event.type === 'error') instance.writeln(`\r\n\x1b[31m${event.message}\x1b[0m`);
      if (event.type === 'exit') instance.writeln('\r\n\x1b[90m[终端已关闭，可从会话列表重新进入仍在运行的会话]\x1b[0m');
    });
    const observer = new ResizeObserver(scheduleFit);
    observer.observe(surface.current);
    // Restoring a minimized window can invalidate the canvas without changing size.
    const onVisible = () => {
      graphics.current?.(modeRef.current);
      scroller.visibilityChanged();
      if (document.visibilityState === 'visible') scheduleFit();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', scheduleFit);
    return () => {
      disposed = true;
      unregister();
      cancelAnimationFrame(frame);
      layout.dispose();
      rendering.dispose();
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', scheduleFit);
      alerts.dispose(); copyEvents.dispose(); scroller.dispose(); scrolling.current = null;
      rendererControl.dispose(); graphics.current = null;
      unsubscribe(); output.dispose(); predictor.dispose(); prediction.current = null; instance.dispose(); terminal.current = null; fit.current = null;
    };
  }, [item.id, item.backend, clipboard.bind, viewRevision]);

  useEffect(() => {
    prediction.current?.setEnabled(predictionEnabled && active);
  }, [predictionEnabled, active, item.id, item.backend, viewRevision]);

  useEffect(() => {
    const instance = terminal.current;
    if (!instance) return;
    instance.options.cursorBlink = !lowLatency;
    instance.options.allowTransparency = !solid;
    instance.options.theme = terminalTheme(light, solid, oled);
  }, [lowLatency, light, solid, oled]);

  useEffect(() => {
    if (!terminal.current || terminal.current.options.fontSize === fontSize) return;
    prediction.current?.reset();
    terminal.current.options.fontSize = fontSize;
    fit.current?.();
  }, [fontSize]);

  useEffect(() => {
    graphics.current?.(renderer);
    scrolling.current?.visibilityChanged();
    if (active) fit.current?.();
    if (focused && !(practicing && mobile)) terminal.current?.focus();
  }, [active, focused, renderer, item.id, viewRevision]);
  return <div className={`terminal-host ${active ? 'active' : ''}${scrollState.lines ? ' has-history' : ''}`} onPointerDown={onFocus} onFocusCapture={onFocus}>
    <div ref={surface} className="terminal-surface" id={'drop-' + item.id} data-file-drop-target={item.ended || practicing ? undefined : true}
      onDoubleClick={e => {
        const t = terminal.current;
        if (!onToggleFocus || !t || e.button !== 0 || t.modes.mouseTrackingMode !== 'none' || t.buffer.active.type === 'alternate') return;
        const { col, row } = bufferPoint(t, e.clientX, e.clientY);
        if (t.buffer.active.getLine(row)?.translateToString(true, col).trim() === '') {
          t.clearSelection(); onToggleFocus();
        }
      }}
      data-drop-label={'松开以' + (item.local ? '插入本地路径' : '上传文件并插入路径') + ' · ' + server + ' · ' + tabDescription(item)} />
    {!item.ended && !practicing && import.meta.env.MODE !== 'android' && <TerminalDrop id={item.id} backend={item.backend} terminal={terminal} reset={resetPrediction}/>}
    {active && !item.ended && <MobileKeys draft={draft} target={server + ' · ' + tabDescription(item)}
      codexRun={inputReady && focused ? codexRun : undefined}
      submit={(value, action) => {
        const instance = terminal.current;
        if (!instance || !activeRef.current || !focused || closed.current) return false;
        if (action === 'queue' && (!inputReady || !codexRun)) return false;
        resetPrediction();
        return pasteDraft(instance, value, action);
      }} send={clipboard.send} paste={clipboard.paste} copy={clipboard.copy}>
      <TerminalAttachments terminalId={item.id} target={server + ' · ' + tabDescription(item)} focused={focused}
        local={!!item.local} mobile={mobile} ready={inputReady} disabled={!!imageProgress}
        insert={insert}/>
    </MobileKeys>}
    <div className="terminal-scroll-track">
      <input className="terminal-scrollbar" type="range" min={0} max={Math.max(1, scrollState.lines)} step={1}
        value={scrollState.position} disabled={scrollState.lines === 0} aria-label="终端滚动条" aria-orientation="vertical"
        aria-valuetext={scrollState.position === scrollState.lines ? '最新输出' : `历史第 ${scrollState.position + 1} 行`}
        onKeyDown={event => {
          const delta = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 :
            event.key === 'PageUp' ? -scrollState.rows : event.key === 'PageDown' ? scrollState.rows : 0;
          if (!delta) return;
          event.preventDefault();
          prediction.current?.reset(true);
          scrolling.current?.setPosition(Math.max(0, Math.min(scrollState.lines, scrollState.position + delta)));
        }}
        onChange={event => { prediction.current?.reset(true); scrolling.current?.setPosition(Number(event.target.value)); }} />
    </div>
    {(imageProgress || imageNotice) && <div className="drop-queue" role="status"><div>
      <span>{imageProgress || imageNotice}</span>
      {imageProgress && <button type="button" className="secondary" onClick={cancelImage}>取消</button>}
    </div></div>}
    {item.ended && onRetry && <div className="terminal-scroll-error" role="status">
      {item.restoreError || '正在检查原会话…'} <button type="button" className="secondary" disabled={!item.restoreError} onClick={onRetry}>重新进入</button>
    </div>}
    {!item.ended && outputError && <div className="terminal-scroll-error" role="alert">
      {outputError} <button type="button" className="secondary" onClick={() => {
        setOutputError(''); setViewRevision(n => n + 1);
      }}>重新同步输出</button>
    </div>}
    {!item.ended && !outputError && scrollError && <div className="terminal-scroll-error" role="status">{scrollError}</div>}
    {clipboard.ui}
  </div>;
}
