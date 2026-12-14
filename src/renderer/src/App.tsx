import { useTerminalClipboard } from './use-terminal-clipboard';
import { ConnectionCenter } from './ConnectionCenter';
import { SessionSwitcher } from './SessionSwitcher';
import { Dialog, TerminalTools } from './TerminalTools';
import { groupTabs, suggestSessionName, tabDescription, tabLabel, updateTab } from './workspace';
import { TabEditor, GroupButton } from './TabEditor';
import { useUpdates } from './Updates';
import { TerminalTab } from './TerminalTab';
import { TerminalDrop, quotePaths } from './TerminalDrop';
import { ActivityIcon, ActivityPanel } from './ActivityPanel';
import { useActivity } from './use-activity';
import { activityLabel } from './activity';
import { bindTerminalAlerts } from './terminal-alerts';
import { detachTerminal, syncDetached } from './native-runtime';
import { RemotePathInput } from './RemotePathInput';
import { sessionDirectory } from './path-completion';
import { homePath } from './directory-requests';
import { useLatency } from './latency';
import { PortForwards } from './PortForwards';
import { ResourceMonitor } from './ResourceMonitor';
import type { FileLocation } from './FileBrowser';
import { FilePage } from './FilePage';
import { TransferButton, TransferCenter, transferServer, useTransfers } from './TransferCenter';
import { absoluteRemote, joinRemote, parentRemote, workingDirectory, type FileAction } from './remote-paths';
import { canPreview } from './file-preview';
import { MobileKeys } from './MobileKeys';
import { TerminalAttachments } from './TerminalAttachments';
import { openTerminalFiles, pasteAttachments } from './terminal-attachments';
import { flushSync } from 'react-dom';
import { desktop } from './desktop-api';
import { bindTerminalOutput } from './terminal-output';
import { useWorkspace, type OpenTerminal } from './use-workspace';
import { bindTerminalScrolling } from './terminal-scrolling';
import { bindTerminalLayout } from './terminal-layout';
import { bindTerminalRendering, type RendererMode } from './terminal-rendering';
import { bindTerminalPrediction } from './terminal-prediction-view';
import { predictionStorageKey, readPredictionMode, type PredictionMode } from './terminal-prediction';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';
import { Terminal } from '@xterm/xterm';

let lastCellSize = { width: 8.4, height: 18 };

// WebGL only helps when the WebView renders it on the GPU. Many Linux WebKitGTK
// builds expose WebGL2 through software rasterizers (llvmpipe/swiftshader), where
// it is slower than xterm's DOM renderer. Detect that once and fall back to DOM.
let webglHardwareChecked = false;
let webglHardware = false;
function hardwareAcceleratedWebgl(): boolean {
  if (webglHardwareChecked) return webglHardware;
  webglHardwareChecked = true;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { depth: false, antialias: false, failIfMajorPerformanceCaveat: true });
    if (!gl) return (webglHardware = false);
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL) || '') : '';
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    // Unknown renderer (string hidden): stay on the proven DOM renderer.
    webglHardware = renderer !== '' && !/swiftshader|llvmpipe|software|basic render|mesa offscreen/i.test(renderer);
  } catch { webglHardware = false; }
  return webglHardware;
}

const baseTerminalTheme = {
  foreground: '#e1e9f2', cursor: '#65e1cc', cursorAccent: '#0b121a', selectionBackground: '#6094cb68',
  black: '#282234', red: '#f38ba8', green: '#a6e3a1', yellow: '#f9e2af', blue: '#89b4fa', magenta: '#cba6f7', cyan: '#94e2d5', white: '#ddd6ee',
  brightBlack: '#9385a8', brightRed: '#ffadc1', brightGreen: '#c2f0b6', brightYellow: '#ffedc4', brightBlue: '#b4d2ff', brightMagenta: '#e0c2ff', brightCyan: '#b2f0e6', brightWhite: '#ffffff',
};
import { ArrowUpRight, Copy, Ellipsis, PanelLeft, Pencil, Search, KeyRound, LogOut, Plus, RefreshCw, Server, SquareTerminal, Trash2, X } from 'lucide-react';
import type { AuthMethod, CredentialRequest, PersistentSession, SSHHost, SSHKeyInfo, TerminalEvent, TerminalScrollState } from '../../shared/contracts';


function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function TerminalView({ item, server, scope, active, focused, fontSize = 14, lowLatency = true, renderer = 'auto', predictionEnabled, onFocus, onFile }: { onFile?: FileAction; item: OpenTerminal; server: string; scope: string; active: boolean; focused: boolean; fontSize?: number; lowLatency?: boolean; renderer?: RendererMode; predictionEnabled: boolean; onFocus: () => void }) {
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
  const [scrollError, setScrollError] = useState('');
  const uploading = useRef<string | null>(null);
  const [imageProgress, setImageProgress] = useState('');
  const [imageNotice, setImageNotice] = useState('');
  const [inputReady, setInputReady] = useState(false);
  const cancelImage = useCallback(() => {
    const request = uploading.current;
    if (!request) return;
    uploading.current = null;
    setImageProgress('');
    setImageNotice('已取消截图上传');
    void desktop.cancelDownload(request).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!active) cancelImage();
    return cancelImage;
  }, [active, cancelImage, item.id]);
  useEffect(() => {
    if (!imageNotice) return;
    const timer = window.setTimeout(() => setImageNotice(''), 4800);
    return () => window.clearTimeout(timer);
  }, [imageNotice]);
  const uploadImage = useCallback(async (data: string) => {
    const instance = terminal.current;
    if (!instance || !activeRef.current || uploading.current) return;
    const request = crypto.randomUUID();
    uploading.current = request;
    setImageNotice('');
    setImageProgress('正在准备截图…');
    const live = () => uploading.current === request && terminal.current === instance && activeRef.current;
    const off = desktop.onDownloadProgress(progress => {
      if (live() && progress.requestId === request && progress.total) {
        setImageProgress('正在上传截图 · ' + Math.floor((progress.transferred || 0) * 100 / progress.total) + '%');
      }
    });
    try {
      const path = await desktop.uploadImageTask(item.id, data, request);
      if (!live()) return;
      // A quoted path only, never an Enter or an unescaped shell fragment.
      const text = quotePaths([path], item.backend).trimEnd();
      prediction.current?.reset(true);
      instance.paste(text);
      setImageNotice('截图路径已粘贴，请确认后提交。');
    } catch (error) { if (live()) setImageNotice(errorMessage(error)); }
    finally {
      off();
      if (uploading.current === request) { uploading.current = null; setImageProgress(''); }
    }
  }, [item.id, item.backend]);

  const clipboard = useTerminalClipboard(item, server, scope, focused, terminal, () => prediction.current?.reset(true), uploadImage, onFile);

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
      allowTransparency: !lowLatency,
      theme: { ...baseTerminalTheme, background: lowLatency ? '#0b121a' : '#00000000' },
    });
    const view = crypto.randomUUID();
    const addon = new FitAddon();
    instance.loadAddon(addon); instance.open(surface.current);
    let webgl: WebglAddon | null = null;
    let failed: RendererMode | null = null;
    const releaseGraphics = () => {
      const previous = webgl;
      webgl = null;
      previous?.dispose();
    };
    graphics.current = mode => {
      if (failed !== mode) failed = null;
      if (!activeRef.current || document.visibilityState !== 'visible' || mode === 'dom' ||
          (mode === 'auto' && !hardwareAcceleratedWebgl())) {
        releaseGraphics();
        return;
      }
      if (webgl || failed === mode) return;
      try {
        const addon = new WebglAddon();
        webgl = addon;
        addon.onContextLoss(() => {
          if (webgl !== addon) return;
          failed = mode;
          releaseGraphics();
          fit.current?.();
        });
        instance.loadAddon(addon);
      } catch {
        failed = mode;
        releaseGraphics();
      }
    };
    // Keep xterm's buffer, selection and subscriptions across renderer changes.
    const rendering = bindTerminalRendering(instance,
      () => activeRef.current && document.visibilityState === 'visible');
    let frame = 0;
    let disposed = false;
    const initialSynced = item.cols && item.rows ? `${item.cols}:${item.rows}` : '';
    const layout = bindTerminalLayout(() => {
      if (!activeRef.current || !surface.current?.clientWidth || !surface.current.clientHeight) return null;
      addon.fit();
      const cell = (instance as unknown as { _core?: { _renderService?: { dimensions?: { css?: { cell?: { width: number; height: number } } } } } })._core?._renderService?.dimensions?.css?.cell;
      if (cell?.width && cell?.height) lastCellSize = { width: cell.width, height: cell.height };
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
      () => activeRef.current && document.visibilityState === 'visible');
    prediction.current = predictor;
    const copyEvents = clipboard.bind(instance, surface.current);
    const alerts = bindTerminalAlerts(instance, item.id);
    // Replaying an old tmux device query in a detached window would otherwise
    // type its response into the current prompt, next to the user's attachments.
    instance.parser.registerCsiHandler({ final: 'c' }, () => alerts.replay);
    instance.parser.registerCsiHandler({ prefix: '>', final: 'c' }, () => alerts.replay);
    const scroller = bindTerminalScrolling(instance, surface.current, item.backend, item.id, desktop,
      (state) => { if (state.position < state.lines) predictor.reset(true); setScrollState(state); setScrollError(''); },
      (error) => setScrollError(errorMessage(error)), () => activeRef.current && document.visibilityState === 'visible');
    scrolling.current = scroller;
    scheduleFit();
    void document.fonts.ready.then(() => { if (!disposed) scheduleFit(); });
    let initialized = false;
    setInputReady(false);
    const output = bindTerminalOutput(view, (data, event, parsed) => {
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
    }, through => desktop.ackTerminal(item.id, view, through), error => setScrollError(errorMessage(error)));
    const unsubscribe = desktop.onTerminalEvent((event: TerminalEvent) => {
      if (event.type === 'disconnected' && event.connectionId === item.connectionId) { alerts.stop(); copyEvents.stop(); predictor.stop(); return; }
      if (event.terminalId !== item.id) return;
      if (event.type === 'data') output.receive(event);
      if (event.type === 'error' || event.type === 'exit') { alerts.stop(); copyEvents.stop(); predictor.stop(); }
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
      cancelAnimationFrame(frame);
      layout.dispose();
      rendering.dispose();
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', scheduleFit);
      alerts.dispose(); copyEvents.dispose(); scroller.dispose(); scrolling.current = null;
      releaseGraphics(); graphics.current = null;
      unsubscribe(); output.dispose(); predictor.dispose(); prediction.current = null; instance.dispose(); terminal.current = null; fit.current = null;
    };
  }, [item.id, item.backend, clipboard.bind]);

  useEffect(() => {
    prediction.current?.setEnabled(predictionEnabled && active);
  }, [predictionEnabled, active, item.id, item.backend]);

  useEffect(() => {
    const instance = terminal.current;
    if (!instance) return;
    instance.options.cursorBlink = !lowLatency;
    instance.options.allowTransparency = !lowLatency;
    instance.options.theme = { ...baseTerminalTheme, background: lowLatency ? '#0b121a' : '#00000000' };
  }, [lowLatency]);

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
    if (focused) terminal.current?.focus();
  }, [active, focused, renderer, item.id]);
  return <div className={`terminal-host ${active ? 'active' : ''}${scrollState.lines ? ' has-history' : ''}`} onPointerDown={onFocus} onFocusCapture={onFocus}>
    <div ref={surface} className="terminal-surface" id={'drop-' + item.id} data-file-drop-target
      data-drop-label={'松开以' + (item.local ? '插入本地路径' : '上传文件并插入路径') + ' · ' + server + ' · ' + tabDescription(item)} />
    {import.meta.env.MODE !== 'android' && <TerminalDrop id={item.id} backend={item.backend} terminal={terminal} reset={() => prediction.current?.reset(true)}/>}
    <MobileKeys send={clipboard.send} paste={clipboard.paste} copy={clipboard.copy}>
      {active &&
        <TerminalAttachments terminalId={item.id} target={server + ' · ' + tabDescription(item)} focused={focused}
          local={!!item.local} mobile={import.meta.env.MODE === 'android'} ready={inputReady} disabled={!!imageProgress} insert={paths => {
            const instance = terminal.current;
            if (!instance || !activeRef.current) throw Error('原终端已关闭');
            prediction.current?.reset(true);
            pasteAttachments(paths, item.backend, text => instance.paste(text));
            setImageNotice('已插入 ' + paths.length + ' 个文件路径，补充问题后按回车提交。');
            if (import.meta.env.MODE !== 'android') requestAnimationFrame(() => {
              if (terminal.current === instance && activeRef.current && !document.querySelector('dialog[open]')) instance.focus();
            });
          }}/>}
    </MobileKeys>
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
    {scrollError && <div className="terminal-scroll-error" role="status">{scrollError}</div>}
    {clipboard.ui}
  </div>;
}

function Latency({ id }: { id: string }) {
  const ms = useLatency(id);
  return <b className={'latency ' + (!ms ? '' : ms < 100 ? 'fast' : ms < 250 ? 'moderate' : 'slow')}
    title="SSH 保活往返延迟，约每 10 秒测量一次">{ms ? ms + ' ms' : '测量中'}</b>;
}

export function App() {
  const [detached, setDetached] = useState<Set<string>>(new Set());
  const detaching = useRef(new Set<string>());
  useEffect(() => window.runtime.EventsOn('terminal:docked', (key: string) => {
    setDetached(current => { const next = new Set(current); next.delete(key); return next; });
    setActiveId(key);
    const tab = tabsRef.current.find(item => item.key === key);
    if (tab) setSelected(tab.connectionId);
  }), []);
  async function detach(item: OpenTerminal) {
    if (detaching.current.has(item.key) || !item.id) return;
    detaching.current.add(item.key);
    setDetached(current => new Set(current).add(item.key));
    try { await detachTerminal(JSON.stringify({ ...item, server: serverLabel(item.connectionId), scope: copyScope(item.connectionId), fontSize, lowLatency, renderer, wallpaperShade, predictionEnabled: predictionAllowed(item) })); }
    catch (error) { setDetached(current => { const next = new Set(current); next.delete(item.key); return next; }); setMessage(errorMessage(error)); }
    finally { detaching.current.delete(item.key); }
  }
  const opening = useRef(new Set<string>());

  const [forwardServer, setForwardServer] = useState<{ id: string; name: string } | null>(null);
  const [fileServer, setFileServer] = useState<FileLocation | null>(null);
  const [transfersOpen, setTransfersOpen] = useState(false);
  const [monitorId, setMonitorId] = useState<string>();
  const showTransfers = () => setTransfersOpen(true);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [switching, setSwitching] = useState(false);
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
    try { const saved = localStorage.getItem('nohop.wallpaperShade'); const value = saved === null ? 45 : Number(saved); return Number.isFinite(value) ? Math.min(90, Math.max(15, value)) : 45; } catch { return 45; }
  });
  useEffect(() => { try { localStorage.setItem('nohop.wallpaperShade', String(wallpaperShade)); } catch { /* Storage may be unavailable in a webview. */ } }, [wallpaperShade]);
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
  const stackRef = useRef<HTMLDivElement>(null);
  const estimateGrid = useCallback(() => {
    const stack = stackRef.current;
    if (!stack || !stack.clientWidth || !stack.clientHeight) return undefined;
    const existing = stack.querySelector<HTMLElement>('.terminal-surface');
    const width = existing?.clientWidth || Math.max(160, stack.clientWidth - 56);
    const height = existing?.clientHeight || Math.max(80, stack.clientHeight - 66);
    return {
      cols: Math.max(20, Math.min(500, Math.floor(width / lastCellSize.width))),
      rows: Math.max(5, Math.min(500, Math.floor(height / lastCellSize.height))),
    };
  }, []);
  const [message, setMessage] = useState('');
  const { servers, terminals, setTerminals, selected, setSelected, activeId, setActiveId, layout, setLayout,
    takeRecoveredList, isCurrentConnection, retryTab, collapsedGroups, setCollapsedGroups, addServer, removeServer, recover } = useWorkspace(setMessage, estimateGrid);
  const queue = useTransfers(servers);
  const [editingTab, setEditingTab] = useState<string>();
  const editing = terminals.find(tab => tab.key === editingTab);
  const updates = useUpdates(focusTerminal);
  const closeEditor = () => { setEditingTab(undefined); focusTerminal(); };
  const [predictionMode, setPredictionMode] = useState<PredictionMode>(() => readPredictionMode());
  const changePredictionMode = (mode: PredictionMode) => {
    setPredictionMode(mode);
    try { localStorage.setItem(predictionStorageKey, mode); } catch { /* The in-memory setting still works. */ }
  };
  function copyScope(id: string) {
    const server = servers.find(s => s.input.connectionId === id);
    return server ? JSON.stringify([id, server.info?.host ?? server.input.host, server.input.port, server.input.username]) : '';
  }
  function predictionAllowed(item: OpenTerminal) {
    return import.meta.env.MODE !== 'android' && predictionMode === 'auto' && servers.some(s => s.input.connectionId === item.connectionId && !s.input.local && s.info !== null);
  }
  useEffect(() => {
    detached.forEach(key => {
      const item = terminals.find(t => t.key === key);
      void syncDetached(JSON.stringify(item ? { ...item, server: serverLabel(item.connectionId), scope: copyScope(item.connectionId), fontSize, lowLatency, renderer, wallpaperShade, predictionEnabled: predictionAllowed(item) } : { key, closed: true })).catch(error => setMessage(errorMessage(error)));
    });
  }, [terminals, detached, servers, predictionMode, fontSize, lowLatency, renderer, wallpaperShade]);
  const server = servers.find(s => s.input.connectionId === selected);
  const connected = server?.info ?? null;
  const tabsRef = useRef(terminals);
  tabsRef.current = terminals;
  const active = terminals.find(t => t.key === activeId && t.connectionId === selected) ?? terminals.find(t => t.connectionId === selected);
  const activeKeyRef = useRef(active?.key);
  activeKeyRef.current = active?.key;
  const [refreshing, setRefreshing] = useState(false);
  const [sessions, setSessions] = useState<PersistentSession[]>([]);
  const [toolsShown, setToolsShown] = useState(false);
  const [showConnections, setShowConnections] = useState(false);
  const activity = useActivity(servers, terminals, showConnections || fileServer || forwardServer || (active && detached.has(active.key)) ? undefined : active?.id,
    item => { setFileServer(null); setForwardServer(null); setShowConnections(false); activate(item); }, setMessage);
  const [busy, setBusy] = useState(false);
  const [host, setHost] = useState(''); const [port, setPort] = useState(22); const [username, setUsername] = useState('');
  const [authMethod, setAuthMethod] = useState<AuthMethod>('password'); const [password, setPassword] = useState('');
  const [privateKeyPath, setPrivateKeyPath] = useState(''); const [passphrase, setPassphrase] = useState('');
  const directoryRequest = useRef(0);
  const [readingDirectory, setReadingDirectory] = useState(false);
  function editDirectory(value: string) {
    directoryRequest.current++; setReadingDirectory(false); setCwd(value);
  }
  const [newName, setNewName] = useState('nohop-work'); const [cwd, setCwd] = useState('~');
  useEffect(() => { editDirectory('~'); }, [selected, connected]);
  const [hosts, setHosts] = useState<SSHHost[]>([]);
  const [sshKeys, setSSHKeys] = useState<SSHKeyInfo[]>([]);
  const [showKeyManager, setShowKeyManager] = useState(false);
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyNotice, setKeyNotice] = useState('');
  const [genKeyName, setGenKeyName] = useState('id_ed25519');
  const [genKeyPassphrase, setGenKeyPassphrase] = useState('');
  const [importKeyName, setImportKeyName] = useState('');
  const [importKeyContent, setImportKeyContent] = useState('');
  const [importKeyPassphrase, setImportKeyPassphrase] = useState('');
  const [showAddHost, setShowAddHost] = useState(false);
  const [sshCommand, setSSHCommand] = useState('');
  const [sshAlias, setSSHAlias] = useState('');
  const [addHostKeyPath, setAddHostKeyPath] = useState('');
  const [addError, setAddError] = useState('');
  const [showManual, setShowManual] = useState(false);
  const [configText, setConfigText] = useState<string | null>(null);
  const [credentials, setCredentials] = useState<CredentialRequest[]>([]);
  const credential = credentials[0];
  const [credentialValue, setCredentialValue] = useState('');

  const isAndroid = import.meta.env.MODE === 'android';
  const loadHosts = useCallback(async () => {
    try { setHosts(await desktop.listSSHHosts()); } catch (error) { setMessage(errorMessage(error)); }
  }, []);
  const loadKeys = useCallback(async () => {
    if (!isAndroid) return [];
    try {
      const keys = await desktop.listSSHKeys();
      setSSHKeys(keys);
      return keys;
    } catch { return []; }
  }, [isAndroid]);

  useEffect(() => { void loadHosts(); if (isAndroid) void loadKeys(); }, [loadHosts, loadKeys, isAndroid]);
  useEffect(() => {
    const offCredential = desktop.onCredentialRequest((request) => { setCredentials(current => [...current, request]); });
    const offUrl = desktop.onAuthUrl(() => setMessage('已在浏览器打开认证页面，完成 approve 后会自动继续连接…'));
    return () => { offCredential(); offUrl(); };
  }, []);

  const selectedRef = useRef(selected); selectedRef.current = selected;
  const refreshId = useRef(0);
  const refresh = useCallback(async () => {
    if (selected !== selectedRef.current || (connected && selected && !isCurrentConnection(selected, connected))) return;
    const id = ++refreshId.current;
    if (!connected) { setSessions([]); setRefreshing(false); return; }
    setRefreshing(true);
    try {
      const items = await desktop.listSessions(selected!);
      if (id === refreshId.current && selectedRef.current === selected) setSessions(items);
    } catch (error) {
      if (id === refreshId.current && selectedRef.current === selected) setMessage(errorMessage(error));
    } finally {
      if (id === refreshId.current) setRefreshing(false);
    }
  }, [connected, selected, isCurrentConnection]);

  useEffect(() => {
    const snapshot = connected && takeRecoveredList(connected);
    if (snapshot) {
      refreshId.current++;
      setSessions(snapshot); setRefreshing(false);
    } else {
      setSessions([]); void refresh();
    }
  }, [refresh, connected, takeRecoveredList]);

  async function connect(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setMessage('正在连接…');
    try {
      const info = await addServer({ connectionId: crypto.randomUUID(), host, port, username, authMethod, password, privateKeyPath, passphrase });
      if (!info) return; setShowConnections(false); setShowManual(false); setPassword(''); setPassphrase(''); setMessage(info.backend === 'none' ? '已连接，但 Linux 服务器未安装 tmux/screen。' : '已连接');
    } catch (error) { setMessage(errorMessage(error)); }
    finally { setBusy(false); }
  }

  async function connectLocal() {
    if (busy) return;
    const existing = servers.find(item => item.input.local);
    if (existing) { selectServer(existing.input.connectionId); setShowConnections(false); focusTerminal(); return; }
    setBusy(true); setMessage('正在打开本机…');
    try {
      const connectionId = crypto.randomUUID();
      const info = await addServer({ connectionId, local: true, alias: '本机', host: '本机', port: 22, username: '', authMethod: 'auto' });
      if (!info) return;
      setShowConnections(false);
      if (info.backend === 'none') { setMessage('本机未安装 tmux / screen，请安装后重新连接。'); return; }
      const grid = estimateGrid();
      const opened = await desktop.openSession({ connectionId, name: 'nohop-work', cols: grid?.cols, rows: grid?.rows });
      if (!isCurrentConnection(connectionId, info)) {
        await desktop.closeTerminal(opened.terminalId).catch(() => undefined);
        return;
      }
      const item = { key: crypto.randomUUID(), connectionId, local: true, cwd: '', id: opened.terminalId, name: opened.sessionName, backend: opened.backend, cols: grid?.cols, rows: grid?.rows };
      setTerminals(current => [...current, item]); setActiveId(item.key); setMessage('');
      const currentSessions = await desktop.listSessions(connectionId);
      if (selectedRef.current === connectionId && isCurrentConnection(connectionId, info)) setSessions(currentSessions);
    } catch (error) { setMessage(errorMessage(error)); }
    finally { setBusy(false); }
  }

  async function connectHost(alias: string) {
    setBusy(true); setMessage(`正在连接 ${alias}…`);
    try {
      const info = await addServer({ connectionId: crypto.randomUUID(), alias, host: alias, port: 22, username: '', authMethod: 'auto' });
      if (!info) return; setShowConnections(false); setMessage(info.backend === 'none' ? '已连接，但 Linux 服务器未安装 tmux/screen。' : '已连接');
    } catch (error) { setMessage(errorMessage(error)); }
    finally { setBusy(false); }
  }

  async function addHost(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setAddError('');
    try {
      const alias = sshAlias.trim();
      const command = isAndroid && addHostKeyPath && !/(?:^|\s)-i(?:\s|$)/.test(sshCommand)
        ? `${sshCommand.trim()} -i "${addHostKeyPath}"`
        : sshCommand;
      await desktop.addSSHHost(alias, command);
      setShowAddHost(false); setSSHCommand(''); setSSHAlias(''); setAddHostKeyPath('');
      await loadHosts();
      await connectHost(alias);
    } catch (error) { setAddError(errorMessage(error)); }
    finally { setBusy(false); }
  }

  async function openKeyManager() {
    setKeyNotice('');
    setShowKeyManager(true);
    const keys = await loadKeys();
    setGenKeyName(keys.some(k => k.name === 'id_ed25519') ? 'nohop_ed25519' : 'id_ed25519');
  }

  async function generateKey(event: React.FormEvent) {
    event.preventDefault();
    if (keyBusy) return;
    setKeyBusy(true); setKeyNotice('');
    try {
      const created = await desktop.generateSSHKey(genKeyName.trim() || 'id_ed25519', genKeyPassphrase, 'nohop-codex');
      setGenKeyPassphrase('');
      const keys = await loadKeys();
      setGenKeyName(keys.some(k => k.name === 'id_ed25519') ? 'nohop_ed25519' : 'id_ed25519');
      setKeyNotice(`已生成密钥 ${created.name}；点击「复制公钥」贴到服务器 ~/.ssh/authorized_keys 即可连接。`);
    } catch (error) { setKeyNotice(errorMessage(error)); }
    finally { setKeyBusy(false); }
  }

  async function importKey(event: React.FormEvent) {
    event.preventDefault();
    if (keyBusy) return;
    setKeyBusy(true); setKeyNotice('');
    try {
      const saved = await desktop.importSSHKey(importKeyName.trim(), importKeyContent, importKeyPassphrase);
      setImportKeyName(''); setImportKeyContent(''); setImportKeyPassphrase('');
      await loadKeys();
      setKeyNotice(`已保存本机私钥 ${saved.name}（${saved.path}）。`);
    } catch (error) { setKeyNotice(errorMessage(error)); }
    finally { setKeyBusy(false); }
  }

  async function importKeyFromFile() {
    if (keyBusy) return;
    setKeyBusy(true); setKeyNotice('');
    try {
      const imported = await desktop.choosePrivateKey();
      if (imported) {
        await loadKeys();
        setKeyNotice(`已导入私钥：${imported}`);
      }
    } catch (error) { setKeyNotice(errorMessage(error)); }
    finally { setKeyBusy(false); }
  }

  async function copyPublicKey(key: SSHKeyInfo) {
    if (!key.publicKey) { setKeyNotice(`密钥 ${key.name} 缺少公钥信息`); return; }
    try {
      await desktop.clipboardSetText(key.publicKey);
      setKeyNotice(`已复制 ${key.name} 的公钥，请添加到服务器 ~/.ssh/authorized_keys。`);
    } catch (error) { setKeyNotice(errorMessage(error)); }
  }

  async function removeKey(name: string) {
    if (keyBusy) return;
    setKeyBusy(true); setKeyNotice('');
    try {
      await desktop.deleteSSHKey(name);
      await loadKeys();
      setKeyNotice(`已删除本机密钥 ${name}`);
    } catch (error) { setKeyNotice(errorMessage(error)); }
    finally { setKeyBusy(false); }
  }

  async function editConfig() {
    try { setConfigText(await desktop.getSSHConfig()); } catch (error) { setMessage(errorMessage(error)); }
  }

  async function saveConfig() {
    if (configText === null) return;
    try { await desktop.saveSSHConfig(configText); setConfigText(null); await loadHosts(); setMessage('SSH config 已保存'); }
    catch (error) { setMessage(errorMessage(error)); }
  }

  function answerCredential(cancelled: boolean) {
    if (!credential) return;
    void desktop.submitCredential(credential.id, credentialValue, cancelled);
    setCredentials(current => current.slice(1)); setCredentialValue('');
  }

  const canCreate = !!connected && connected.backend !== 'none' && !busy;
  function focusTerminal() {
    requestAnimationFrame(() => {
      if (document.querySelector('dialog[open], .modal-backdrop, .connection-overlay')) return;
      stackRef.current?.querySelector<HTMLTextAreaElement>('.focused .xterm-helper-textarea')?.focus({ preventScroll: true });
    });
  }
  function selectServer(id: string) {
    setSelected(id);
    setActiveId(current => terminals.find(t => t.connectionId === id && t.key === current)?.key
      ?? terminals.find(t => t.connectionId === id)?.key ?? null);
    setMessage('');
  }
  function activate(item: OpenTerminal) {
    setSelected(item.connectionId);
    setActiveId(item.key);
    setSidebarOpen(false);
    if (detached.has(item.key)) void detach(item);
    else focusTerminal();
  }
  function startSession(directory?: string) {
    if (!canCreate) return;
    setFileServer(null);
    editDirectory(directory || active?.cwd || '~');
    if (!directory && active?.id && active.backend === 'tmux') {
      const request = directoryRequest.current;
      setReadingDirectory(true);
      void workingDirectory(active).then(value => {
        if (directoryRequest.current === request && selectedRef.current === selected) editDirectory(value || '~');
      });
    }
    setNewName(suggestSessionName([...sessions, ...terminals.filter(t => t.connectionId === selected)].map(t => t.name)));
    setMessage('');
    setSidebarOpen(false); setCreating(true);
  }
  function cancelSession() {
    directoryRequest.current++; setReadingDirectory(false);
    setCreating(false); setMessage(''); focusTerminal();
  }
  useEffect(() => {
    if (fileServer || forwardServer || showConnections || !servers.length) return;
    const shortcuts = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      const dismiss = sidebarOpen && event.key === 'Escape';
      if (!dismiss && (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey)) return;
      if (document.querySelector('dialog[open], .modal-backdrop, .tab-context-menu, .terminal-context-menu')) return;
      if (dismiss) {
        event.preventDefault(); event.stopPropagation(); setSidebarOpen(false); focusTerminal(); return;
      }
      if (event.code === 'KeyT' && canCreate) startSession();
      else if (event.code === 'KeyP') { setSidebarOpen(false); setSwitching(true); }
      else return;
      event.preventDefault(); event.stopPropagation();
    };
    window.addEventListener('keydown', shortcuts, true);
    return () => window.removeEventListener('keydown', shortcuts, true);
  });
  useEffect(() => {
    const tab = stackRef.current?.closest('.terminal-area')?.querySelector('.terminal-tab.active');
    if (!tab?.parentElement) return;
    const reveal = () => tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const observer = new ResizeObserver(reveal);
    observer.observe(tab.parentElement);
    return () => observer.disconnect();
  }, [active?.key, active?.group, active?.label]);

  async function open(name: string, create = false) {
    if (!connected || !selected) return;
    const existing = terminals.find(t => t.name === name && t.connectionId === selected);
    if (existing) {
      setCreating(false); activate(existing);
      if (existing.restoreError) void retryTab(existing);
      return;
    }
    const openingKey = JSON.stringify([selected, name]);
    if (opening.current.has(openingKey)) return;
    opening.current.add(openingKey);
    setBusy(true); setMessage(`正在进入 ${name}…`);
    try {
      let workingDirectory = create ? cwd.trim() : '';
      // Linux resolves home-relative paths in the login shell. The ConPTY
      // agent understands "~/" itself. No SFTP request gates session creation.
      if (create && !server?.input.local) {
        workingDirectory = sessionDirectory(workingDirectory, '~');
      } else if (server?.input.local && workingDirectory === '~') workingDirectory = '';
      const grid = estimateGrid();
      const result = await desktop.openSession({ connectionId: selected, name, cwd: workingDirectory, cols: grid?.cols, rows: grid?.rows, existingOnly: !create });
      if (!isCurrentConnection(selected, connected)) {
        await desktop.closeTerminal(result.terminalId).catch(() => undefined);
        return;
      }
      const item = { key: crypto.randomUUID(), connectionId: selected, local: server?.input.local, cwd: workingDirectory, id: result.terminalId, name: result.sessionName, backend: result.backend, cols: grid?.cols, rows: grid?.rows };
      setTerminals(current => [...current, item]);
      setCreating(false);
      if (selectedRef.current === selected) { activate(item); setMessage(''); }
      window.setTimeout(() => void refresh(), 500);
    } catch (error) { setMessage(errorMessage(error)); }
    finally { opening.current.delete(openingKey); setBusy(false); }
  }

  async function kill(name: string, connectionId = selected!) {
    try {
      if (!await desktop.confirmKill(name)) return;
      await desktop.killSession(connectionId, name);
      const closed = terminals.filter((item) => item.name === name && item.connectionId === connectionId);
      await Promise.all(closed.map((item) => desktop.closeTerminal(item.id).catch(() => undefined)));
      const closedKeys = new Set(closed.map(t => t.key));
      setTerminals(current => current.filter(t => !closedKeys.has(t.key)));
      if (activeKeyRef.current && closedKeys.has(activeKeyRef.current)) {
        const next = tabsRef.current.find(t => !closedKeys.has(t.key) && t.connectionId === connectionId)
          ?? tabsRef.current.find(t => !closedKeys.has(t.key));
        if (next) activate(next); else setActiveId(null);
      }
      await refresh();
    }
    catch (error) { setMessage(errorMessage(error)); }
  }

  async function closeTerminal(key: string) {
    const id = terminals.find(t => t.key === key)?.id;
    if (id) await desktop.closeTerminal(id).catch(() => undefined);
    setTerminals((current) => current.filter((item) => item.key !== key));
    if (activeKeyRef.current === key) {
      const tabs = groupTabs(tabsRef.current).flatMap(section => section.items);
      const index = tabs.findIndex(item => item.key === key);
      const next = tabs[index + 1] ?? tabs[index - 1];
      if (next) activate(next); else setActiveId(null);
    }
    void refresh();
  }

  async function disconnect() {
    if (!selected) return;
    setSidebarOpen(false);
    try {
      await removeServer(selected);
    } catch (error) { setMessage(errorMessage(error)); return; }
    setMessage(server?.input.local ? (connected?.backend === 'local' ? '已断开本机，本地控制台已结束。' : '已断开本机，tmux / screen 会话继续运行。') : '已断开；持久会话仍在服务器运行。');
  }

  const login = <main className={`login-shell ${servers.length ? 'connection-overlay' : ''}`}>
    <ConnectionCenter updateButton={<>{!servers.length && <TransferButton queue={queue} open={showTransfers} pendingOnly/>}{updates.button}</>} hosts={hosts} busy={busy} message={message} onBack={servers.length ? () => { setShowConnections(false); focusTerminal(); } : undefined}
      onLocal={connectLocal} onManual={() => { setMessage(''); setShowManual(true); }} onHost={connectHost}
      onKeys={isAndroid ? openKeyManager : undefined} onEdit={editConfig}
      onAdd={() => { setAddError(''); setAddHostKeyPath(''); setShowAddHost(true); }}/>
    {showManual && <Dialog title="快速连接" busy={busy} close={() => { setShowManual(false); setPassword(''); setPassphrase(''); setMessage(''); }}>
      <form className="manual-form" onSubmit={connect}><label>主机<input value={host} onChange={(e) => setHost(e.target.value)} placeholder="server.example.com" required /></label><div className="row"><label>用户名<input value={username} onChange={(e) => setUsername(e.target.value)} required /></label><label className="port">端口<input required type="number" min="1" max="65535" value={port} onChange={(e) => setPort(Number(e.target.value))} /></label></div><label>认证方式<select value={authMethod} onChange={(e) => setAuthMethod(e.target.value as AuthMethod)}>{isAndroid && <option value="auto">自动（本机密钥 / 密码）</option>}<option value="password">密码</option><option value="privateKey">私钥</option><option value="agent">SSH Agent</option></select></label>{authMethod === 'password' && <label>密码（留空则连接时弹窗）<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>}{authMethod === 'privateKey' && <>{isAndroid && sshKeys.length > 0 && <label>选用本机保存的密钥<select value={sshKeys.some(k => k.path === privateKeyPath) ? privateKeyPath : ''} onChange={(e) => { if (e.target.value) setPrivateKeyPath(e.target.value); }}><option value="">手动输入或从文件选择…</option>{sshKeys.map(k => <option key={k.name} value={k.path}>{k.name}{k.algorithm ? ` (${k.algorithm})` : ''}</option>)}</select></label>}<label>私钥<div className="file-field"><input value={privateKeyPath} onChange={(e) => setPrivateKeyPath(e.target.value)} placeholder={isAndroid ? '~/.ssh/id_ed25519' : ''} /><button type="button" aria-label="选择私钥文件" onClick={async () => { const value = await desktop.choosePrivateKey(); if (value) { setPrivateKeyPath(value); if (isAndroid) void loadKeys(); } }}><KeyRound size={16} /></button></div></label><label>私钥口令（可选）<input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} /></label></>}{message && <p className="message" role="status">{message}</p>}<button className="primary" disabled={busy}>{busy ? '连接中…' : '连接'}</button></form>
    </Dialog>}
    {showAddHost && <div className="modal-backdrop"><form className="credential-modal add-host-modal" onSubmit={addHost}>
      <h3>添加 SSH 主机</h3>
      <p>输入平时使用的 SSH 命令，保存后立即连接。支持密码、私钥和 SSH Agent；需要密码或口令时会弹窗。</p>
      <label>SSH 命令<input autoFocus required disabled={busy} value={sshCommand} onChange={(event) => setSSHCommand(event.target.value)} placeholder="ssh ubuntu@example.com -p 22" /></label>
      <small>指定密钥：ssh -i ~/.ssh/id_ed25519 ubuntu@example.com<br />支持 -p、-l、-i、-J；含空格的路径请加引号。</small>
      {isAndroid && sshKeys.length > 0 && <label>使用本机密钥（可选）<select disabled={busy} value={addHostKeyPath} onChange={(event) => setAddHostKeyPath(event.target.value)}><option value="">自动尝试默认密钥 / 密码</option>{sshKeys.map(k => <option key={k.name} value={k.path}>{k.name}{k.isDefault ? '（默认）' : ''}{k.algorithm ? ` · ${k.algorithm}` : ''}</option>)}</select></label>}
      <label>主机别名<input required disabled={busy} value={sshAlias} onChange={(event) => setSSHAlias(event.target.value)} placeholder="例如：工作服务器" /></label>
      <small>保存到 ~/.ssh/config，以后可从主机列表直接连接。</small>
      {addError && <p className="message" role="alert">{addError}</p>}
      <div><button type="button" disabled={busy} onClick={() => setShowAddHost(false)}>取消</button><button className="primary" disabled={busy}>{busy ? '正在保存…' : '保存并连接'}</button></div>
    </form></div>}
    {isAndroid && showKeyManager && <div className="modal-backdrop"><section className="credential-modal key-manager-modal" aria-label="本机 SSH 密钥管理">
      <div className="key-manager-header">
        <div><h3>本机 SSH 密钥</h3><small>密钥保存在应用私有目录，安卓无需手写 ~/.ssh 文件即可连接。</small></div>
        <button type="button" onClick={() => setShowKeyManager(false)}>关闭</button>
      </div>
      {keyNotice && <p className="message" role="status">{keyNotice}</p>}
      <div className="key-list">
        {sshKeys.map(key => <div className="key-item" key={key.name}>
          <div className="key-item-top">
            <div>
              <strong>{key.name}</strong>
              <span className="key-meta">{key.algorithm || 'KEY'}{key.isDefault ? ' · 默认自动连接' : ''}{key.encrypted ? ' · 已设口令' : ''}</span>
            </div>
            <div className="key-item-actions">
              {key.publicKey && <button type="button" disabled={keyBusy} onClick={() => void copyPublicKey(key)}><Copy size={14} />复制公钥</button>}
              <button type="button" className="danger" disabled={keyBusy} onClick={() => void removeKey(key.name)}><Trash2 size={14} /></button>
            </div>
          </div>
          {key.fingerprint && <small className="key-fingerprint">{key.fingerprint}</small>}
          {key.publicKey && <input className="key-public-preview" readOnly value={key.publicKey} aria-label={`${key.name} 公钥`} onFocus={(e) => e.currentTarget.select()} />}
        </div>)}
        {sshKeys.length === 0 && <p className="empty">还没有保存的本机密钥，可在下方一键生成或粘贴导入。</p>}
      </div>
      <form className="key-section" onSubmit={generateKey}>
        <h4>一键生成 Ed25519 密钥</h4>
        <div className="key-form-row">
          <label>密钥名称<input required disabled={keyBusy} value={genKeyName} onChange={(e) => setGenKeyName(e.target.value)} placeholder="id_ed25519" /></label>
          <label>口令（可选）<input type="password" disabled={keyBusy} value={genKeyPassphrase} onChange={(e) => setGenKeyPassphrase(e.target.value)} placeholder="留空则免口令" /></label>
        </div>
        <button className="primary" disabled={keyBusy}>{keyBusy ? '处理中…' : '生成并保存密钥'}</button>
      </form>
      <form className="key-section" onSubmit={importKey}>
        <div className="key-import-title">
          <h4>粘贴或导入现有私钥</h4>
          <button type="button" disabled={keyBusy} onClick={() => void importKeyFromFile()}>从文件导入…</button>
        </div>
        <div className="key-form-row">
          <label>保存名称<input required disabled={keyBusy} value={importKeyName} onChange={(e) => setImportKeyName(e.target.value)} placeholder="例如：id_ed25519 或 work_key" /></label>
          <label>口令（如有加密可填，用于校验）<input type="password" disabled={keyBusy} value={importKeyPassphrase} onChange={(e) => setImportKeyPassphrase(e.target.value)} placeholder="可选" /></label>
        </div>
        <label>私钥内容<textarea rows={4} required disabled={keyBusy} value={importKeyContent} onChange={(e) => setImportKeyContent(e.target.value)} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----&#10;...&#10;-----END OPENSSH PRIVATE KEY-----" /></label>
        <button className="secondary" type="submit" disabled={keyBusy}>保存粘贴的私钥</button>
      </form>
    </section></div>}
    {configText !== null && <div className="modal-backdrop"><section className="config-modal"><header><div><h2>SSH config</h2><small>~/.ssh/config</small></div><button className="icon" onClick={() => setConfigText(null)}><X size={18}/></button></header><textarea value={configText} onChange={(event) => setConfigText(event.target.value)} spellCheck={false} placeholder={'Host my-server\n  HostName 192.168.1.10\n  User ubuntu\n  IdentityFile ~/.ssh/id_ed25519'} /><footer><button onClick={() => setConfigText(null)}>取消</button><button className="primary" onClick={() => void saveConfig()}>保存配置</button></footer></section></div>}

  </main>;

  const remote = !!server && !!connected && !server.input.local;
  const monitoring = remote && monitorId === selected && !showConnections && !fileServer && !forwardServer;
  useEffect(() => { if (!monitoring) setMonitorId(undefined); }, [monitoring]);
  const serverName = server?.input.alias || server?.input.host || '';
  const serverLabel = (id: string) => {
    const input = servers.find(s => s.input.connectionId === id)?.input;
    return input?.alias || input?.host || '';
  };
  async function terminalFile(tab: OpenTerminal, path: string, download: boolean) {
    const source = servers.find(s => s.input.connectionId === tab.connectionId);
    if (!source?.info || source.input.local) return;
    const target = transferServer(source);
    try {
      const fromHome = /^~(?:[\\/]|$)/.test(path);
      let base = fromHome || absoluteRemote(path) ? '' : await workingDirectory(tab);
      let home: string | undefined;
      if (fromHome || (!absoluteRemote(base) && !absoluteRemote(path))) {
        home = await homePath(target.id);
        base = joinRemote(base, home, home);
      }
      const resolved = joinRemote(path, base, home || '');
      const file = await desktop.fileMetadata(target.id, resolved);
      if (!tabsRef.current.some(t => t.id === tab.id)) return;
      if (download) {
        queue.download(target, [file]);
        setMessage('已添加到传输中心 · ' + file.name);
        return;
      }
      if (activeKeyRef.current !== tab.key) return;
      // Preserve the selected path for preview. A symlink can be read but
      // must not become editable merely because metadata resolved its target.
      setFileServer({ server: target, tab, home, path: file.isDir ? file.path : parentRemote(resolved),
        preview: !file.isDir && canPreview(resolved) ? resolved : undefined });
    } catch (error) { setMessage('SFTP · ' + errorMessage(error)); }
  }
  const choices = [
    ...terminals.map(item => ({ server: serverLabel(item.connectionId), name: tabDescription(item), opened: true, select: () => activate(item) })),
    ...sessions.filter(session => !terminals.some(t => t.connectionId === selected && t.name === session.name))
      .map(session => ({ server: serverName, name: session.name, opened: false, select: () => void open(session.name) })),
  ];
  const covered = !!(fileServer || forwardServer || showConnections);
  const fileTargets = fileServer ? terminals.filter(t =>
    t.id && !t.local && t.connectionId === fileServer.server.id && !detached.has(t.key)) : [];
  function attachRemoteFiles(id: string, paths: string[]) {
    const target = fileTargets.find(t => t.id === id);
    if (!target || !paths.length) throw Error('目标会话已关闭，请重新选择');
    quotePaths(paths, target.backend); // Reject unsafe paths before leaving the file browser.
    // Reattach the focused terminal's input handler before delivering the paths.
    flushSync(() => { setFileServer(null); activate(target); });
    if (!openTerminalFiles(id, paths)) setMessage('目标会话暂不可用，未插入文件路径');
  }
  const workspace = <main style={{ '--terminal-shade': wallpaperShade / 100 } as React.CSSProperties}
    className={`workspace ${sidebarOpen ? 'sidebar-open' : ''} ${collapsed ? 'collapsed' : ''}`}>
    <button className="sidebar-shade" aria-label="关闭服务器列表" onClick={() => setSidebarOpen(false)}/>
    <aside inert={showConnections || undefined}>
      <header className="side-heading">
        <h2>服务器</h2>
        <button className="secondary" onClick={() => { setSidebarOpen(false); setMessage(''); setShowConnections(true); }}><Plus size={15}/>连接</button>
        <button className="icon mobile-menu" aria-label="收起侧栏" onClick={() => setSidebarOpen(false)}><X size={17}/></button>
      </header>
      <div className="server-list">{servers.map(s => {
        const current = selected === s.input.connectionId;
        return <div className={`server-row ${current ? 'selected' : ''}`} key={s.input.connectionId}>
          <button className="row-main" aria-pressed={current} onClick={() => selectServer(s.input.connectionId)}>
            <span className="server-icon">{s.input.local ? <SquareTerminal size={18}/> : <Server size={18}/>}<i className={s.info ? 'online' : ''}/></span>
            <span><strong>{s.input.alias || s.input.host}</strong><small>{s.info ? `${s.info.platform === 'linux' ? 'Linux' : 'Windows'} · ${s.info.backend}` : s.status}
              {s.info && !s.input.local && <Latency id={s.input.connectionId}/>}</small></span>
          </button>
          {!s.info && <button className="icon" title="重试连接" onClick={() => recover(s.input)}><RefreshCw size={15}/></button>}
          {current && <button className="icon danger" title="断开连接" aria-label="断开连接" onClick={() => void disconnect()}><LogOut size={16}/></button>}
        </div>;
      })}</div>
      <div className="session-heading">
        <h2>{server?.input.local ? '本机会话' : '远端会话'} <span className="count">{sessions.length}</span></h2>
        <button className="icon" title="刷新会话" aria-label="刷新会话" disabled={!connected || refreshing} onClick={() => void refresh()}><RefreshCw className={refreshing ? 'spin' : ''} size={15}/></button>
      </div>
      {connected?.backend === 'none' && <p className="backend-warning">未安装 tmux 或 screen，请安装后重新连接。</p>}
      <div className="session-list">{sessions.map(session => {
        const current = active?.name === session.name;
        const tab = terminals.find(t => t.connectionId === selected && t.name === session.name);
        return <div className={`session-card ${current ? 'selected' : ''}`} key={session.name}>
          <button className="row-main" aria-current={current} onClick={() => { setSidebarOpen(false); void open(session.name); }}>
            <SquareTerminal size={17}/><span><strong>{tab ? tabLabel(tab) : session.name}</strong><small>{tab?.group && tab.group + ' · '}{tab?.label && session.name + ' · '}{session.attached ? '已连接' : '可恢复'}{session.windows ? ` · ${session.windows} 窗口` : ''}</small></span>
          </button>
          <button className="icon danger" title="终止会话和其中的进程" aria-label={`终止会话 ${session.name}`} onClick={() => void kill(session.name)}><Trash2 size={15}/></button>
        </div>;
      })}{!sessions.length && <p className="empty">{refreshing ? '正在读取会话…' : '还没有持久会话'}</p>}</div>
      <footer>
        {server?.input.local && connected?.backend === 'local' && <p className="local-session-note">关闭标签后继续运行。断开本机或退出应用会结束会话。</p>}
        <button className="primary" disabled={!canCreate} title="Ctrl+Shift+T" onClick={() => startSession()}><Plus size={17}/>新建会话</button>
      </footer>
    </aside>
    <section className={'terminal-area' + (toolsShown ? ' tools-expanded' : '')} inert={showConnections || undefined}>
      <div className="tab-bar">
        <button className="icon desktop-toggle" aria-label="切换侧栏" title="切换侧栏" aria-expanded={!collapsed} onClick={() => { setCollapsed(!collapsed); focusTerminal(); }}><PanelLeft size={17}/></button>
        <button className="icon mobile-menu" aria-label="服务器和会话" aria-expanded={sidebarOpen} onClick={() => { stackRef.current?.querySelector<HTMLTextAreaElement>('.focused textarea')?.blur(); setSidebarOpen(true); }}><PanelLeft size={18}/></button>
        <nav aria-label="终端标签">{groupTabs(terminals).map(({ name, items }) => {
          const folded = !!name && collapsedGroups.includes(name);
          return <Fragment key={name ? 'group:' + name : 'tab:' + items[0].key}>
            {name && <GroupButton name={name} count={items.length} collapsed={folded}
              toggle={() => setCollapsedGroups(old => folded ? old.filter(g => g !== name) : [...old, name])}/>}
            {items.filter(item => !folded || item.key === active?.key).map(item => {
              const state = activity.signals[item.id];
              const title = `${serverLabel(item.connectionId)} · ${tabDescription(item)}` + (state ? ' · ' + activityLabel(state) : '');
              const edit = () => setEditingTab(item.key);
              return <TerminalTab key={item.key} group={name} onEdit={edit} active={active?.key === item.key} enabled={!isAndroid && !!item.id} onDetach={() => void detach(item)}
                onClose={() => void closeTerminal(item.key)} onKill={() => void kill(item.name, item.connectionId)}>
                <button className="tab-select" aria-label={title} title={title} aria-current={active?.key === item.key} onClick={() => activate(item)} onDoubleClick={edit}>
                  <ActivityIcon value={state} unread={activity.records.some(n => n.id === item.id && n.unread)}/>
                  <span><span className="tab-server">{serverLabel(item.connectionId)} · </span>
                    {name && <span className="tab-group-mobile">{name}</span>}{tabLabel(item)}{item.restoreError && ' · 恢复失败'}</span>
                </button>
                {active?.key === item.key && <button className="tab-action" title="标签命名与分组" aria-label="标签命名与分组" onClick={edit}><Pencil size={14}/></button>}
                {!isAndroid && <button className="tab-action" title="脱出为独立窗口" aria-label="脱出为独立窗口" disabled={!item.id} onClick={() => void detach(item)}><ArrowUpRight size={15}/></button>}
                <button className="tab-action" title="关闭标签，会话继续运行" aria-label={`关闭标签 ${tabLabel(item)}`} onClick={() => void closeTerminal(item.key)}><X size={15}/></button>
              </TerminalTab>;
            })}
          </Fragment>;
        })}</nav>
        <button className="icon" title="新建会话 (Ctrl+Shift+T)" aria-label="新建会话" disabled={!canCreate} onClick={() => startSession()}><Plus size={18}/></button>
        <button className="icon switch-button" title="切换会话 (Ctrl+Shift+P)" aria-label="切换会话" onClick={() => setSwitching(true)}><Search size={16}/><kbd>Ctrl ⇧ P</kbd></button>
        <button type="button" className="icon compact-toggle" aria-label="工具和连接状态" aria-expanded={toolsShown}
          title={message || server?.status} onClick={() => setToolsShown(value => !value)}>
          <Ellipsis size={19}/><i className={connected ? 'online' : ''}/>{message && <b>!</b>}
        </button>
        <TransferButton queue={queue} open={showTransfers} pendingOnly/>
      </div>
      <TerminalTools server={serverName} scope={selected ? copyScope(selected) : ''} terminalId={active && !detached.has(active.key) ? active.id : undefined}
        activity={<ActivityPanel feed={activity} server={server} active={active} onReturn={focusTerminal}/>}
        monitor={() => setMonitorId(selected!)}
        remote={remote} layout={layout} setLayout={setLayout} onReturn={focusTerminal}
        files={() => setFileServer({ server: transferServer(server!), tab: active })} forwards={() => setForwardServer({ id: selected!, name: serverName })}
        fontSize={fontSize} setFontSize={setFontSize} shade={wallpaperShade} setShade={setWallpaperShade}
        renderer={renderer} setRenderer={setRenderer} lowLatency={lowLatency} setLowLatency={setLowLatency} mode={predictionMode} setMode={changePredictionMode}/>
      <div ref={stackRef} className={`terminal-stack layout-${layout}`}>
        {terminals.map(item => {
          const focused = active?.key === item.key;
          const visible = layout !== 'single' || focused;
          return <div key={item.key} className={`terminal-pane ${visible ? 'visible' : ''} ${focused ? 'focused' : ''}`}>
            <div className="pane-title" onClick={() => activate(item)}>{serverLabel(item.connectionId)} · {tabDescription(item)}{activity.signals[item.id] && ' · ' + activityLabel(activity.signals[item.id])}</div>
            {detached.has(item.key) ? <div className="terminal-empty"><h2>{tabLabel(item)}</h2><p>已在独立窗口中打开</p><button className="secondary" onClick={() => void detach(item)}>显示窗口</button></div>
              : item.id ? <TerminalView key={item.id} item={item} server={serverLabel(item.connectionId)} scope={copyScope(item.connectionId)} focused={focused && !covered} active={visible && !covered} renderer={renderer} lowLatency={lowLatency} fontSize={fontSize}
                predictionEnabled={predictionAllowed(item)}
                onFile={item.local ? undefined : (path, download) => void terminalFile(item, path, download)} onFocus={() => { setActiveId(item.key); setSelected(item.connectionId); }}/>
                : <div className="terminal-empty">{item.restoreError ? <>
                  <h2>{tabLabel(item)}</h2><p role="alert">{item.restoreError}</p>
                  <button type="button" className="secondary" onClick={() => void retryTab(item)}>重试此标签</button>
                </> : '等待恢复远端会话…'}</div>}
          </div>;
        })}
        {(!terminals.length || (!active && layout === 'single')) && <div className="terminal-empty welcome">
          <span className="entry-icon"><SquareTerminal size={26}/></span>
          <h2>{serverName}</h2>
          <p>{!connected ? server?.status : connected.backend === 'none' ? '请安装 tmux 或 screen 后重新连接。'
            : sessions.length ? '选择已有会话继续工作，或新建一个会话。' : '新建会话，打开第一个终端。'}</p>
          <div>{!!sessions.length && <button className="secondary" onClick={() => setSwitching(true)}><Search size={16}/>选择会话</button>}
            <button className="primary" disabled={!canCreate} onClick={() => startSession()}><Plus size={17}/>新建会话</button></div>
        </div>}
      </div>
      <div className="status" role="status"><i className={connected ? 'online' : ''}/><span>{message || `${serverName} · ${server?.status}` + (active && activity.signals[active.id] ? ' · ' + activityLabel(activity.signals[active.id]) : '')}</span>
        {remote && selected && <Latency id={selected}/>}
        <TransferButton queue={queue} open={showTransfers}/>
        <small title="按住 Shift 拖动选字">拖动选择　复制 Ctrl+Shift+C　粘贴 Ctrl+Shift+V</small>
        {updates.button}
      </div>
    </section>
    {editing && <TabEditor key={editing.key} tab={editing} tabs={terminals} server={serverLabel(editing.connectionId)} close={closeEditor}
      save={(label, group, whole) => {
        setTerminals(tabs => updateTab(tabs, editing.key, label, group, whole));
        setCollapsedGroups(old => old.filter(g => g !== group.trim() && (!whole || g !== editing.group)));
        closeEditor();
      }}/>}
    {creating && <Dialog title="新建会话" busy={busy} close={cancelSession}>
      <form onSubmit={event => { event.preventDefault(); if (canCreate && !readingDirectory && newName.trim()) void open(newName.trim(), true); }}>
        <p>{serverName} · {connected?.backend}</p>
        <label>会话名称<input required value={newName} onChange={e => setNewName(e.target.value)} /></label>
        <label>工作目录{readingDirectory && ' · 正在读取当前目录…'}{server?.input.local
          ? <input value={cwd} onChange={e => editDirectory(e.target.value)} placeholder="~" />
          : <RemotePathInput key={selected} connectionId={selected ?? ''} directory={null} value={cwd} onChange={editDirectory} directoriesOnly label="工作目录" placeholder="~" disabled={!connected} />}</label>
        {message && <p className="message" role="status">{message}</p>}
        <footer><button className="secondary" type="button" disabled={busy} onClick={cancelSession}>取消</button>
          <button className="primary" disabled={!canCreate || readingDirectory || !newName.trim()}>{busy ? '正在进入…' : '创建并进入'}</button></footer>
      </form>
    </Dialog>}
    {switching && <SessionSwitcher choices={choices} close={() => { setSwitching(false); focusTerminal(); }}/>}
  </main>;
  return <>
    {forwardServer && <PortForwards key={forwardServer.id} connectionId={forwardServer.id} serverName={forwardServer.name}
      onBack={() => { setForwardServer(null); focusTerminal(); }}/>}
    {fileServer && <FilePage key={fileServer.server.id} location={fileServer} queue={queue} showTransfers={showTransfers}
      targets={fileTargets} onAttach={attachRemoteFiles}
      createHere={canCreate && selected === fileServer.server.id ? startSession : undefined}
      onBack={() => { setFileServer(null); focusTerminal(); }}/>}
    <div style={{ display: fileServer || forwardServer ? 'none' : 'contents' }}>
      {servers.length > 0 && workspace}{(servers.length === 0 || showConnections) && login}
    </div>
    {transfersOpen && <TransferCenter queue={queue} close={() => { setTransfersOpen(false); if (!fileServer) focusTerminal(); }}/>}
    {monitoring && <ResourceMonitor id={monitorId} name={serverName} close={() => { setMonitorId(undefined); focusTerminal(); }}/>}
    {credential && <Dialog key={credential.id} title={credential.kind === 'hostkey' ? '首次连接服务器' : credential.kind === 'passphrase' ? 'SSH 私钥口令' : 'SSH 认证'} close={() => answerCredential(true)}><form className="auth-form" onSubmit={(event) => { event.preventDefault(); answerCredential(false); }}><p>{credential.prompt}</p>{credential.kind !== 'hostkey' && <input autoFocus type={credential.secret ? 'password' : 'text'} value={credentialValue} onChange={(event) => setCredentialValue(event.target.value)} />}<footer><button type="button" className="secondary" onClick={() => answerCredential(true)}>取消</button><button className="primary">{credential.kind === 'hostkey' ? '信任并连接' : '确认'}</button></footer></form></Dialog>}
    {updates.dialog}
  </>;
}
