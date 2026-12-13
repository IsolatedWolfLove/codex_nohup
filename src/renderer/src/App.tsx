import { ConnectionCenter } from './ConnectionCenter';
import { SessionSwitcher } from './SessionSwitcher';
import { Dialog, TerminalTools } from './TerminalTools';
import { suggestSessionName } from './workspace';
import { TerminalTab } from './TerminalTab';
import { detachTerminal, syncDetached } from './native-runtime';
import { RemotePathInput } from './RemotePathInput';
import { sessionDirectory } from './path-completion';
import { PortForwards } from './PortForwards';
import { FileBrowser } from './FileBrowser';
import { MobileKeys } from './MobileKeys';
import { desktop, decodeTerminalData } from './desktop-api';
import { useWorkspace, type OpenTerminal } from './use-workspace';
import { bindTerminalScrolling } from './terminal-scrolling';
import { bindTerminalLayout } from './terminal-layout';
import { bindTerminalRendering } from './terminal-rendering';
import { bindTerminalPrediction } from './terminal-prediction-view';
import { predictionStorageKey, readPredictionMode, type PredictionMode } from './terminal-prediction';
import { useCallback, useEffect, useRef, useState } from 'react';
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
import { ArrowUpRight, Copy, PanelLeft, Search, KeyRound, LogOut, ClipboardPaste, Plus, RefreshCw, Server, SquareTerminal, Trash2, X } from 'lucide-react';
import type { RemoteDirectory, AuthMethod, CredentialRequest, PersistentSession, SSHHost, SSHKeyInfo, TerminalEvent, TerminalScrollState } from '../../shared/contracts';


function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function TerminalView({ item, active, focused, fontSize = 14, lowLatency = true, predictionEnabled, onFocus }: { item: OpenTerminal; active: boolean; focused: boolean; fontSize?: number; lowLatency?: boolean; predictionEnabled: boolean; onFocus: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const fit = useRef<(() => void) | null>(null);
  const scrolling = useRef<ReturnType<typeof bindTerminalScrolling> | null>(null);
  const prediction = useRef<ReturnType<typeof bindTerminalPrediction> | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const [scrollState, setScrollState] = useState<TerminalScrollState>({ lines: 0, position: 0, rows: 24 });
  const [scrollError, setScrollError] = useState('');
  const menu = useRef<HTMLDivElement>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; canCopy: boolean } | null>(null);

  const copySelection = useCallback(() => {
    const instance = terminal.current;
    const selected = instance?.getSelection();
    if (selected) void desktop.clipboardSetText(selected).catch((error) => instance?.writeln(`\r\n${errorMessage(error)}`));
    setContextMenu(null);
    instance?.focus();
  }, []);

  const uploading = useRef(false);
  const uploadImage = useCallback(async (data: string) => {
    const instance = terminal.current;
    if (uploading.current) return;
    uploading.current = true;
    setScrollError('正在上传截图…');
    try {
      const path = await desktop.uploadImage(item.id, data);
      // Paste a quoted path only. Never submit or execute the AI prompt.
      if (terminal.current === instance) { prediction.current?.reset(true); instance?.paste("'" + path.replaceAll("'", (item.backend === 'conpty' || item.backend === 'local') ? "''" : "'\\''") + "' "); }
      setScrollError('截图已上传，图片路径已粘贴；请在 AI 中提交。');
    } catch (error) { setScrollError(errorMessage(error)); }
    finally { uploading.current = false; }
  }, [item.id, item.backend]);

  const pasteClipboard = useCallback(() => {
    const instance = terminal.current;
    setContextMenu(null); instance?.focus();
    void (async () => {
      const image = await desktop.clipboardGetImage();
      if (terminal.current !== instance) return;
      if (image) { await uploadImage(image); return; }
      const value = await desktop.clipboardGetText();
      if (value && terminal.current === instance) { prediction.current?.reset(true); instance?.paste(value); }
      else if (!value) setScrollError('剪贴板没有可粘贴的内容。');
    })().catch((error) => setScrollError(errorMessage(error)));
  }, [uploadImage]);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const onPaste = (event: ClipboardEvent) => {
      const image = Array.from(event.clipboardData?.items ?? []).find(item => item.type.startsWith('image/'))?.getAsFile();
      if (!image) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (image.size > 20 * 1024 * 1024) { setScrollError('截图不能超过 20 MiB'); return; }
      const reader = new FileReader();
      reader.onload = () => void uploadImage(String(reader.result).split(',')[1]);
      reader.readAsDataURL(image);
    };
    element.addEventListener('paste', onPaste, true);
    return () => element.removeEventListener('paste', onPaste, true);
  }, [uploadImage]);

  useEffect(() => {
    if (!contextMenu) return;
    const closeOnPointer = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) setContextMenu(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('pointerdown', closeOnPointer);
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      window.removeEventListener('pointerdown', closeOnPointer);
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [contextMenu]);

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
    const addon = new FitAddon();
    instance.loadAddon(addon); instance.open(surface.current);
    let webglActive = false;
    let webgl: WebglAddon | null = null;
    if (hardwareAcceleratedWebgl()) {
      try {
        webgl = new WebglAddon();
        webgl.onContextLoss(() => {
          webglActive = false;
          webgl?.dispose();
          webgl = null;
        });
        instance.loadAddon(webgl);
        webglActive = true;
      } catch {
        webglActive = false;
        webgl?.dispose();
        webgl = null;
      }
    }
    // Always keep the force-repaint workaround: shell autosuggestions (zsh ghost
    // text) and Tab completion redraw via cursor-only/erase sequences that some
    // WebViews drop. Gating this on the renderer once hid those suggestions.
    void webglActive;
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
    () => desktop.readyTerminal(item.id), rendering.refresh,
    (error) => setScrollError(errorMessage(error)), initialSynced);
    const scheduleFit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => layout.fit());
    };
    terminal.current = instance; fit.current = scheduleFit;
    // Register prediction's capture listeners before the scroller, which stops
    // wheel propagation after taking ownership of the event.
    const predictor = bindTerminalPrediction(instance, surface.current,
      data => desktop.writeTerminal(item.id, data),
      error => instance.writeln(`\r\n${errorMessage(error)}`),
      () => activeRef.current && document.visibilityState === 'visible');
    prediction.current = predictor;
    const scroller = bindTerminalScrolling(instance, surface.current, item.backend, item.id, desktop,
      (state) => { if (state.position < state.lines) predictor.reset(true); setScrollState(state); setScrollError(''); },
      (error) => setScrollError(errorMessage(error)), () => activeRef.current);
    scrolling.current = scroller;
    scheduleFit();
    void document.fonts.ready.then(() => { if (!disposed) scheduleFit(); });
    instance.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true;
      const copy = (event.ctrlKey && event.shiftKey && event.code === 'KeyC') || (event.ctrlKey && event.code === 'Insert');
      const paste = (event.ctrlKey && event.shiftKey && event.code === 'KeyV') || (event.shiftKey && event.code === 'Insert');
      if (copy) {
        event.preventDefault();
        event.stopPropagation();
        copySelection();
        return false;
      }
      if (paste) {
        event.preventDefault();
        event.stopPropagation();
        pasteClipboard();
        return false;
      }
      return true;
    });
    const unsubscribe = desktop.onTerminalEvent((event: TerminalEvent) => {
      if (event.type === 'disconnected' && event.connectionId === item.connectionId) { predictor.stop(); return; }
      if (event.terminalId !== item.id) return;
      if (event.type === 'data') predictor.write(decodeTerminalData(event.data));
      if (event.type === 'error' || event.type === 'exit') predictor.stop();
      if (event.type === 'error') instance.writeln(`\r\n\x1b[31m${event.message}\x1b[0m`);
      if (event.type === 'exit') instance.writeln('\r\n\x1b[90m[终端已关闭，可从会话列表重新进入仍在运行的会话]\x1b[0m');
    });
    const observer = new ResizeObserver(scheduleFit);
    observer.observe(surface.current);
    // Restoring a minimized window can invalidate the canvas without changing size.
    const onVisible = () => { if (document.visibilityState === 'visible') scheduleFit(); };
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
      scroller.dispose(); scrolling.current = null;
      webgl?.dispose();
      unsubscribe(); predictor.dispose(); prediction.current = null; instance.dispose(); terminal.current = null; fit.current = null;
    };
  }, [item.id, item.backend, copySelection, pasteClipboard]);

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
    if (active) fit.current?.();
    else setContextMenu(null);
    if (focused) terminal.current?.focus();
  }, [active, focused, item.id]);
  return <div ref={host} className={`terminal-host ${active ? 'active' : ''}`} onPointerDown={onFocus} onFocusCapture={onFocus} onContextMenu={(event) => {
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    setContextMenu({
      x: Math.max(0, Math.min(event.clientX - bounds.left, bounds.width - 150)),
      y: Math.max(0, Math.min(event.clientY - bounds.top, bounds.height - 86)),
      canCopy: terminal.current?.hasSelection() ?? false,
    });
  }}>
    <div ref={surface} className="terminal-surface" />
    <MobileKeys send={data => { terminal.current?.input(data, true); terminal.current?.focus(); }} paste={pasteClipboard} copy={copySelection} />
    <input className="terminal-scrollbar" type="range" min={0} max={Math.max(1, scrollState.lines)} step={1}
      value={scrollState.position} disabled={scrollState.lines === 0} aria-label="终端滚动条" aria-orientation="vertical"
      aria-valuetext={scrollState.position === scrollState.lines ? '最新输出' : `历史第 ${scrollState.position + 1} 行`}
      onChange={(event) => { prediction.current?.reset(true); scrolling.current?.setPosition(Number(event.target.value)); }} />
    {scrollError && <div className="terminal-scroll-error" role="status">{scrollError}</div>}
    {contextMenu && <div ref={menu} className="terminal-context-menu" style={{ left: contextMenu.x, top: contextMenu.y }} role="menu">
      <button type="button" role="menuitem" disabled={!contextMenu.canCopy} onClick={copySelection}><Copy size={15} />复制</button>
      <button type="button" role="menuitem" onClick={pasteClipboard}><ClipboardPaste size={15} />粘贴</button>
    </div>}
  </div>;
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
    try { await detachTerminal(JSON.stringify({ ...item, fontSize, lowLatency, wallpaperShade, predictionEnabled: predictionAllowed(item) })); }
    catch (error) { setDetached(current => { const next = new Set(current); next.delete(item.key); return next; }); setMessage(errorMessage(error)); }
    finally { detaching.current.delete(item.key); }
  }
  const opening = useRef(new Set<string>());

  const [forwardServer, setForwardServer] = useState<{ id: string; name: string } | null>(null);
  const [fileServer, setFileServer] = useState<{ id: string; name: string } | null>(null);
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
  const { servers, terminals, setTerminals, selected, setSelected, activeId, setActiveId, layout, setLayout, addServer, removeServer, recover } = useWorkspace(setMessage, estimateGrid);
  const [predictionMode, setPredictionMode] = useState<PredictionMode>(() => readPredictionMode());
  const changePredictionMode = (mode: PredictionMode) => {
    setPredictionMode(mode);
    try { localStorage.setItem(predictionStorageKey, mode); } catch { /* The in-memory setting still works. */ }
  };
  function predictionAllowed(item: OpenTerminal) {
    return import.meta.env.MODE !== 'android' && predictionMode === 'auto' && servers.some(s => s.input.connectionId === item.connectionId && !s.input.local && s.info !== null);
  }
  useEffect(() => {
    detached.forEach(key => {
      const item = terminals.find(t => t.key === key);
      void syncDetached(JSON.stringify(item ? { ...item, fontSize, lowLatency, wallpaperShade, predictionEnabled: predictionAllowed(item) } : { key, closed: true })).catch(error => setMessage(errorMessage(error)));
    });
  }, [terminals, detached, servers, predictionMode, fontSize, lowLatency, wallpaperShade]);
  const server = servers.find(s => s.input.connectionId === selected);
  const connected = server?.info ?? null;
  const tabsRef = useRef(terminals);
  tabsRef.current = terminals;
  const active = terminals.find(t => t.key === activeId && t.connectionId === selected) ?? terminals.find(t => t.connectionId === selected);
  const activeKeyRef = useRef(active?.key);
  activeKeyRef.current = active?.key;
  const [refreshing, setRefreshing] = useState(false);
  const [sessions, setSessions] = useState<PersistentSession[]>([]);
  const [showConnections, setShowConnections] = useState(false);
  const [busy, setBusy] = useState(false);
  const [host, setHost] = useState(''); const [port, setPort] = useState(22); const [username, setUsername] = useState('');
  const [authMethod, setAuthMethod] = useState<AuthMethod>('password'); const [password, setPassword] = useState('');
  const [privateKeyPath, setPrivateKeyPath] = useState(''); const [passphrase, setPassphrase] = useState('');
  const [newName, setNewName] = useState('nohop-work'); const [cwd, setCwd] = useState('~');
  const [homeDirectory, setHomeDirectory] = useState<RemoteDirectory | null>(null);
  const homeFetchedFor = useRef<string | null>(null);
  useEffect(() => {
    setCwd('~'); setHomeDirectory(null); homeFetchedFor.current = null;
  }, [selected, connected, server?.input.local]);
  const ensureHomeDirectory = useCallback(() => {
    if (!selected || !connected || server?.input.local || homeFetchedFor.current === selected) return;
    const targetId = selected;
    homeFetchedFor.current = targetId;
    void desktop.listFiles(targetId, '').then(directory => {
      if (selectedRef.current === targetId) setHomeDirectory(directory);
    }).catch(() => { if (homeFetchedFor.current === targetId) homeFetchedFor.current = null; /* Retry on focus; manual paths still work. */ });
  }, [selected, connected, server?.input.local]);
  // Preload working-directory folder suggestions as soon as the server connects,
  // so completion is instant on focus. The fetch is non-blocking and never delays
  // session creation; focus retries it if the connect-time load failed.
  useEffect(() => { ensureHomeDirectory(); }, [ensureHomeDirectory]);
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
    if (selected !== selectedRef.current) return;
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
  }, [connected, selected]);

  useEffect(() => { setSessions([]); void refresh(); }, [refresh]);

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
      const item = { key: crypto.randomUUID(), connectionId, cwd: '', id: opened.terminalId, name: opened.sessionName, backend: opened.backend, cols: grid?.cols, rows: grid?.rows };
      setTerminals(current => [...current, item]); setActiveId(item.key); setMessage('');
      const currentSessions = await desktop.listSessions(connectionId);
      if (selectedRef.current === connectionId) setSessions(currentSessions);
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
  function startSession() {
    if (!canCreate) return;
    setNewName(suggestSessionName([...sessions, ...terminals.filter(t => t.connectionId === selected)].map(t => t.name)));
    setMessage('');
    setSidebarOpen(false); setCreating(true);
  }
  function cancelSession() {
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
  }, [active?.key]);

  async function open(name: string, create = false) {
    if (!connected || !selected) return;
    const existing = terminals.find(t => t.name === name && t.connectionId === selected);
    if (existing) {
      setCreating(false); activate(existing);
      return;
    }
    const openingKey = JSON.stringify([selected, name]);
    if (opening.current.has(openingKey)) return;
    opening.current.add(openingKey);
    setBusy(true); setMessage(`正在进入 ${name}…`);
    try {
      let workingDirectory = create ? cwd.trim() : '';
      if (create && !server?.input.local) {
        const needsHome = !workingDirectory || workingDirectory === '~' || workingDirectory.startsWith('~/') || !/^(?:\/|[a-z]:[\\/])/i.test(workingDirectory);
        if (needsHome) {
          const home = homeDirectory ?? await desktop.listFiles(selected!, '');
          workingDirectory = sessionDirectory(workingDirectory, home.path);
        }
      } else if (server?.input.local && workingDirectory === '~') workingDirectory = '';
      const grid = estimateGrid();
      const result = await desktop.openSession({ connectionId: selected!, name, cwd: workingDirectory, cols: grid?.cols, rows: grid?.rows });
      const item = { key: crypto.randomUUID(), connectionId: selected!, cwd: workingDirectory, id: result.terminalId, name: result.sessionName, backend: result.backend, cols: grid?.cols, rows: grid?.rows };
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
      const tabs = tabsRef.current;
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
    <ConnectionCenter hosts={hosts} busy={busy} message={message} onBack={servers.length ? () => { setShowConnections(false); focusTerminal(); } : undefined}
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
  const serverName = server?.input.alias || server?.input.host || '';
  const serverLabel = (id: string) => {
    const input = servers.find(s => s.input.connectionId === id)?.input;
    return input?.alias || input?.host || '';
  };
  const choices = [
    ...terminals.map(item => ({ server: serverLabel(item.connectionId), name: item.name, opened: true, select: () => activate(item) })),
    ...sessions.filter(session => !terminals.some(t => t.connectionId === selected && t.name === session.name))
      .map(session => ({ server: serverName, name: session.name, opened: false, select: () => void open(session.name) })),
  ];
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
            <span><strong>{s.input.alias || s.input.host}</strong><small>{s.info ? `${s.info.platform === 'linux' ? 'Linux' : 'Windows'} · ${s.info.backend}` : s.status}</small></span>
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
        return <div className={`session-card ${current ? 'selected' : ''}`} key={session.name}>
          <button className="row-main" aria-current={current} onClick={() => { setSidebarOpen(false); void open(session.name); }}>
            <SquareTerminal size={17}/><span><strong>{session.name}</strong><small>{session.attached ? '已连接' : '可恢复'}{session.windows ? ` · ${session.windows} 窗口` : ''}</small></span>
          </button>
          <button className="icon danger" title="终止会话和其中的进程" aria-label={`终止会话 ${session.name}`} onClick={() => void kill(session.name)}><Trash2 size={15}/></button>
        </div>;
      })}{!sessions.length && <p className="empty">{refreshing ? '正在读取会话…' : '还没有持久会话'}</p>}</div>
      <footer>
        {server?.input.local && connected?.backend === 'local' && <p className="local-session-note">关闭标签后继续运行。断开本机或退出应用会结束会话。</p>}
        <button className="primary" disabled={!canCreate} title="Ctrl+Shift+T" onClick={startSession}><Plus size={17}/>新建会话</button>
      </footer>
    </aside>
    <section className="terminal-area" inert={showConnections || undefined}>
      <div className="tab-bar">
        <button className="icon desktop-toggle" aria-label="切换侧栏" title="切换侧栏" aria-expanded={!collapsed} onClick={() => { setCollapsed(!collapsed); focusTerminal(); }}><PanelLeft size={17}/></button>
        <button className="icon mobile-menu" aria-label="服务器和会话" aria-expanded={sidebarOpen} onClick={() => { stackRef.current?.querySelector<HTMLTextAreaElement>('.focused textarea')?.blur(); setSidebarOpen(true); }}><PanelLeft size={18}/></button>
        <nav aria-label="终端标签">{terminals.map(item => {
          const title = `${serverLabel(item.connectionId)} · ${item.name}`;
          return <TerminalTab key={item.key} active={active?.key === item.key} enabled={!isAndroid && !!item.id} onDetach={() => void detach(item)}
            onClose={() => void closeTerminal(item.key)} onKill={() => void kill(item.name, item.connectionId)}>
            <button className="tab-select" aria-label={title} title={title} aria-current={active?.key === item.key} onClick={() => activate(item)}>
              <SquareTerminal size={15}/><span><span className="tab-server">{serverLabel(item.connectionId)} · </span>{item.name}</span>
            </button>
            {!isAndroid && <button className="tab-action" title="脱出为独立窗口" aria-label="脱出为独立窗口" disabled={!item.id} onClick={() => void detach(item)}><ArrowUpRight size={15}/></button>}
            <button className="tab-action" title="关闭标签，会话继续运行" aria-label={`关闭标签 ${item.name}`} onClick={() => void closeTerminal(item.key)}><X size={15}/></button>
          </TerminalTab>;
        })}</nav>
        <button className="icon" title="新建会话 (Ctrl+Shift+T)" aria-label="新建会话" disabled={!canCreate} onClick={startSession}><Plus size={18}/></button>
        <button className="icon switch-button" title="切换会话 (Ctrl+Shift+P)" aria-label="切换会话" onClick={() => setSwitching(true)}><Search size={16}/><kbd>Ctrl ⇧ P</kbd></button>
      </div>
      <TerminalTools remote={remote} layout={layout} setLayout={setLayout} onReturn={focusTerminal}
        files={() => setFileServer({ id: selected!, name: serverName })} forwards={() => setForwardServer({ id: selected!, name: serverName })}
        fontSize={fontSize} setFontSize={setFontSize} shade={wallpaperShade} setShade={setWallpaperShade}
        lowLatency={lowLatency} setLowLatency={setLowLatency} mode={predictionMode} setMode={changePredictionMode}/>
      <div ref={stackRef} className={`terminal-stack layout-${layout}`}>
        {terminals.map(item => {
          const focused = active?.key === item.key;
          const visible = layout !== 'single' || focused;
          return <div key={item.key} className={`terminal-pane ${visible ? 'visible' : ''} ${focused ? 'focused' : ''}`}>
            <div className="pane-title" onClick={() => activate(item)}>{serverLabel(item.connectionId)} · {item.name}</div>
            {detached.has(item.key) ? <div className="terminal-empty"><h2>{item.name}</h2><p>已在独立窗口中打开</p><button className="secondary" onClick={() => void detach(item)}>显示窗口</button></div>
              : item.id ? <TerminalView item={item} focused={focused} active={visible} lowLatency={lowLatency} fontSize={fontSize}
                predictionEnabled={predictionAllowed(item)} onFocus={() => { setActiveId(item.key); setSelected(item.connectionId); }}/>
                : <div className="terminal-empty">等待恢复远端会话…</div>}
          </div>;
        })}
        {(!terminals.length || (!active && layout === 'single')) && <div className="terminal-empty welcome">
          <span className="entry-icon"><SquareTerminal size={26}/></span>
          <h2>{serverName}</h2>
          <p>{!connected ? server?.status : connected.backend === 'none' ? '请安装 tmux 或 screen 后重新连接。'
            : sessions.length ? '选择已有会话继续工作，或新建一个会话。' : '新建会话，打开第一个终端。'}</p>
          <div>{!!sessions.length && <button className="secondary" onClick={() => setSwitching(true)}><Search size={16}/>选择会话</button>}
            <button className="primary" disabled={!canCreate} onClick={startSession}><Plus size={17}/>新建会话</button></div>
        </div>}
      </div>
      <div className="status" role="status"><i className={connected ? 'online' : ''}/><span>{message || `${serverName} · ${server?.status}`}</span>
        <small>复制 Ctrl+Shift+C　 粘贴 Ctrl+Shift+V</small>
      </div>
    </section>
    {creating && <Dialog title="新建会话" busy={busy} close={cancelSession}>
      <form onSubmit={event => { event.preventDefault(); if (canCreate && newName.trim()) void open(newName.trim(), true); }}>
        <p>{serverName} · {connected?.backend}</p>
        <label>会话名称<input required value={newName} onChange={e => setNewName(e.target.value)} /></label>
        <label onFocusCapture={ensureHomeDirectory}>工作目录{server?.input.local
          ? <input value={cwd} onChange={e => setCwd(e.target.value)} placeholder="~" />
          : <RemotePathInput key={selected} connectionId={selected ?? ''} directory={homeDirectory} home={homeDirectory?.path} value={cwd} onChange={setCwd} directoriesOnly label="工作目录" placeholder="~" disabled={!connected} />}</label>
        {message && <p className="message" role="status">{message}</p>}
        <footer><button className="secondary" type="button" disabled={busy} onClick={cancelSession}>取消</button>
          <button className="primary" disabled={!canCreate || !newName.trim()}>{busy ? '正在进入…' : '创建并进入'}</button></footer>
      </form>
    </Dialog>}
    {switching && <SessionSwitcher choices={choices} close={() => { setSwitching(false); focusTerminal(); }}/>}
  </main>;
  return <>{forwardServer && <PortForwards key={forwardServer.id} connectionId={forwardServer.id} serverName={forwardServer.name} onBack={() => { setForwardServer(null); focusTerminal(); }} />}{fileServer && <FileBrowser key={fileServer.id} connectionId={fileServer.id} serverName={fileServer.name} onBack={() => { setFileServer(null); focusTerminal(); }} />}<div style={{ display: fileServer || forwardServer ? 'none' : 'contents' }}>{servers.length > 0 && workspace}{(servers.length === 0 || showConnections) && login}</div>    {credential && <Dialog key={credential.id} title={credential.kind === 'hostkey' ? '首次连接服务器' : credential.kind === 'passphrase' ? 'SSH 私钥口令' : 'SSH 认证'} close={() => answerCredential(true)}><form className="auth-form" onSubmit={(event) => { event.preventDefault(); answerCredential(false); }}><p>{credential.prompt}</p>{credential.kind !== 'hostkey' && <input autoFocus type={credential.secret ? 'password' : 'text'} value={credentialValue} onChange={(event) => setCredentialValue(event.target.value)} />}<footer><button type="button" className="secondary" onClick={() => answerCredential(true)}>取消</button><button className="primary">{credential.kind === 'hostkey' ? '信任并连接' : '确认'}</button></footer></form></Dialog>}
  </>;
}
