import type { DesktopApi } from '../../../shared/desktop-api';
import type { ConnectionProgress, CredentialRequest, DownloadProgress, PortForward, SSHHost, TerminalEvent } from '../../../shared/contracts';
import { scenario, hostInput, sampleKey } from './scenario';
import { attachment, dev, home, monitorCommand, Shell, web, pathOf } from './shell';

function channel<T>() {
  const listeners = new Set<(value: T) => void>();
  return {
    listen(callback: (value: T) => void) {
      listeners.add(callback);
      return () => { listeners.delete(callback); };
    },
    emit(value: T) { listeners.forEach(listener => listener(value)); },
  };
}

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const noop = async () => {};
const unavailable = async (): Promise<never> => { throw Error('此操作未包含在模拟练习中。'); };
const key = { name: 'demo_ed25519', path: sampleKey, algorithm: 'ED25519',
  publicKey: '示例公钥 · 不可用于认证', fingerprint: 'SHA256:DEMO-dev-2841', encrypted: false, isDefault: false };
const host = (alias: string): SSHHost => ({ alias, host: alias, port: 22, user: 'demo' });
const scroll = async () => ({ rows: 24, lines: 0, position: 0 });
function encode(text: string) {
  const bytes = new TextEncoder().encode(text.replaceAll('\n', '\r\n'));
  let data = '';
  for (let i = 0; i < bytes.length; i += 8192) data += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(data);
}

type View = { shell: Shell; connectionId: string; terminalId: string; view?: string };

// A complete DesktopApi implementation. Unsupported operations fail locally.
// No method refers to the native transport, the OS clipboard or a file picker.
export function createPractice(chapter: number, step: string, vertical: boolean, action: (value: string) => void) {
  const { storage, files, sessions } = scenario(chapter, step, vertical, action);
  const hosts = [host(web)];
  if (chapter !== 1 || step !== 'save') hosts.unshift(host(dev));
  const connections = new Map<string, string>();
  const forwards = new Map<string, PortForward[]>();
  const views = new Map<string, View>();
  const events = channel<TerminalEvent>(), progress = channel<ConnectionProgress>();
  const credentials = channel<CredentialRequest>(), cancellations = channel<string>(), transfers = channel<DownloadProgress>();
  const trust = new Map<string, (accept: boolean) => void>();
  const stopped = new Set<string>(), offsets = new Map<string, number>();
  let timeout = chapter === 5 && step === 'timeout';
  let trusted = chapter !== 1, clipboard = '', serial = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  let disposed = false;
  const server = (id: string) => {
    const host = connections.get(id.split(':')[0]);
    if (!host) throw Error('模拟主机未连接');
    return host;
  };
  const directory = (id: string) => files.get(server(id))!;
  function send(view: View, text: string, replay = false) {
    if (view.view && text) events.emit({ type: 'data', terminalId: view.terminalId, data: encode(text), view: view.view, replay });
  }
  function signal(view: View) {
    if (view.shell.phase) events.emit({ type: 'ai', tool: 'codex', connectionId: view.connectionId,
      terminalId: view.terminalId, phase: view.shell.phase });
  }
  function tick() {
    let active = false;
    for (const view of views.values()) {
      if (!view.view || !view.shell.streaming) continue;
      const phase = view.shell.phase;
      send(view, view.shell.tick());
      if (phase !== view.shell.phase) signal(view);
      active ||= view.shell.streaming;
    }
    if (!active) { clearInterval(timer); timer = undefined; }
  }
  function watch(view: View) {
    if (view.shell.streaming) timer ??= setInterval(tick, 250);
  }
  function close(id: string) {
    connections.delete(id); forwards.delete(id);
    for (const [key, view] of views) if (view.connectionId === id) views.delete(key);
    trust.get(id)?.(false); trust.delete(id); cancellations.emit(id);
  }
  async function download(_id: string, _path: string, requestId: string) {
    const resumed = offsets.has(requestId) || requestId === 'practice-download';
    let value = offsets.get(requestId) ?? (resumed ? 35 : 0);
    stopped.delete(requestId);
    while (value < 100 && !disposed) {
      await pause(160);
      if (stopped.delete(requestId)) throw Error('已暂停');
      // The tutorial holds the first download until the learner pauses it.
      value = Math.min(chapter === 9 && !resumed ? 65 : 100, value + (resumed ? 10 : 4));
      offsets.set(requestId, value);
      transfers.emit({ requestId, stage: 'downloading', total: 100, transferred: value });
    }
    offsets.delete(requestId);
  }
  const api: DesktopApi = {
    appVersion: async () => '', checkForUpdate: unavailable, openUpdate: unavailable,
    notifyTerminal: noop,
    configureAI: async () => [{ tool: 'codex', found: true, enabled: true, updateAvailable: false }],
    listSSHHosts: async () => [...hosts],
    listSSHKeys: async () => [key],
    choosePrivateKey: async () => key.path,
    importSSHKey: unavailable, generateSSHKey: unavailable, deleteSSHKey: unavailable,
    addSSHHost: async (alias, command) => {
      if (alias !== dev || !/^ssh\s+demo@dev-server$/.test(command)) throw Error('请使用 ssh demo@dev-server 和别名 dev-server。');
      if (!hosts.some(h => h.alias === dev)) hosts.unshift(host(dev));
    },
    parseSSHCommand: async command => {
      if (chapter === 11 && !command.includes(key.path)) throw Error('请选择示例密钥 demo_ed25519。');
      if (!/^ssh\s+demo@dev-server(?:\s+-i\s+"\/example\/demo_ed25519")?$/.test(command)) throw Error('请填写 ssh demo@dev-server。');
      return { ...hostInput(dev), privateKeyPath: key.path };
    },
    getSSHConfig: async () => hosts.map(h => 'Host ' + h.alias + '\n  User demo').join('\n'),
    saveSSHConfig: unavailable,
    checkSSHHosts: async names => Object.fromEntries(names.map(name => [name, { latencyMs: name === dev ? 12 : 38 }])),
    onConnectionProgress: progress.listen, onCredentialRequest: credentials.listen,
    onCredentialCancel: cancellations.listen, onAuthUrl: () => () => {},
    submitCredential: async (id, _value, cancelled) => { trust.get(id)?.(!cancelled); trust.delete(id); },
    connect: async ({ connectionId, host }) => {
      if (!sessions.has(host)) throw Error('请使用 dev-server 或 web-server。');
      progress.emit({ connectionId, hop: 0, jumps: 0, phase: 'dial' });
      if (timeout && host === web) {
        await pause(600); timeout = false; action('timeout');
        throw Error('连接超时 · 请检查网络和 SSH 端口后重试。');
      }
      if (!trusted && host === dev) {
        progress.emit({ connectionId, hop: 0, jumps: 0, phase: 'verify' });
        const accepted = await new Promise<boolean>(resolve => {
          trust.set(connectionId, resolve);
          credentials.emit({ id: connectionId, kind: 'hostkey', secret: false, prompt: 'dev-server · 示例指纹\n' + key.fingerprint });
        });
        if (!accepted) throw Error('未信任示例指纹');
        trusted = true;
      }
      connections.set(connectionId, host);
      setTimeout(() => {
        if (connections.has(connectionId)) events.emit({ type: 'latency', connectionId, terminalId: '', latencyMs: chapter === 5 ? 320 : 16 });
      }, 100);
      return { connectionId, host, platform: 'linux', backend: 'tmux', instanceId: String(++serial), serverIdentity: host };
    },
    disconnect: async id => close(id.split(':')[0]),
    listSessions: async id => [...sessions.get(server(id))!].map(([name, shell]) =>
      ({ name, backend: 'tmux', windows: 1, attached: [...views.values()].some(view => view.shell === shell) })),
    openSession: async ({ connectionId, name, cwd, existingOnly }) => {
      const host = server(connectionId);
      const list = sessions.get(host)!;
      let shell = list.get(name);
      if (!shell) {
        if (existingOnly) throw Error('模拟会话不存在');
        shell = new Shell(host, files.get(host)!, action);
        shell.cwd = shell.files.list(cwd || home).path;
        if (chapter === 2) shell.line = monitorCommand;
        list.set(name, shell);
      }
      const terminalId = 'practice-' + ++serial;
      views.set(terminalId, { shell, connectionId, terminalId });
      return { terminalId, sessionName: name, backend: 'tmux' };
    },
    confirmKill: async () => false, killSession: unavailable,
    closeTerminal: async id => { views.delete(id); },
    readyTerminal: noop, resizeTerminal: noop, setTerminalBackground: noop, ackTerminal: noop,
    getTerminalScrollState: scroll, scrollTerminal: scroll,
    terminalSnapshot: async id => views.get(id)?.shell.display ?? '',
    terminalDirectory: async id => views.get(id)?.shell.cwd ?? home,
    onTerminalEvent: events.listen,
    readyTerminalView: async (id, token) => {
      const view = views.get(id);
      if (!view || view.view === token) return;
      view.view = token;
      view.shell.tick();
      send(view, view.shell.display, true);
      signal(view); watch(view);
    },
    writeTerminal: async (id, data) => {
      const view = views.get(id);
      if (!view) return;
      const phase = view.shell.phase;
      send(view, view.shell.input(data));
      if (view.shell.phase !== phase) signal(view);
      watch(view);
    },
    sampleResources: async () => ({
      cpu: chapter === 5 ? 96 : 18, load: chapter === 5 ? [7.8, 6.9, 5.1] : [0.6, 0.5, 0.8],
      cores: 4, memory: 8 * 1024 ** 3, available: 3 * 1024 ** 3, swap: 0, swapFree: 0,
      uptime: 60120, network: [], disks: [], gpus: [], read: 0, write: 0,
    }),
    stopResources: noop,
    listPortForwards: async id => [...forwards.get(id.split(':')[0]) ?? []],
    startPortForward: async (id, input) => {
      const connection = id.split(':')[0];
      const items = forwards.get(connection) ?? [];
      const rule = { ...input, id: String(++serial), lastError: '' };
      forwards.set(connection, [...items, rule]);
      return rule;
    },
    stopPortForward: async (id, key) => {
      const connection = id.split(':')[0];
      forwards.set(connection, forwards.get(connection)?.filter(item => item.id !== key) ?? []);
    },
    listFiles: async (id, path) => directory(id).list(path),
    listFilesTask: async (id, path) => directory(id).list(path),
    resolveHome: async () => home,
    fileMetadata: async (id, path) => directory(id).metadata(pathOf(path)),
    previewFile: async (id, path) => {
      const file = directory(id).metadata(path);
      return { name: file.name, kind: 'text', mime: 'text/plain', version: String(file.modified),
        data: directory(id).read(path), truncated: false };
    },
    saveTextFile: async (id, path, version, text) => {
      if (String(directory(id).metadata(path).modified) !== version) throw Error('文件已经更改，请重新打开。');
      return directory(id).save(path, text);
    },
    deleteFile: async (id, path) => directory(id).remove(path),
    listTemporaryFiles: async () => [], cleanTemporaryFiles: noop,
    setTransferMode: noop, onDownloadProgress: transfers.listen,
    stageDownload: download, cancelDownload: async id => { stopped.add(id); },
    forgetDownload: async id => { offsets.delete(id); },
    saveDownload: async () => '模拟下载目录',
    selectUploads: unavailable, resumeUpload: unavailable, forgetUpload: noop,
    downloadFile: unavailable, downloadFolder: unavailable, uploadFile: unavailable,
    uploadImage: unavailable, uploadImageTask: unavailable, uploadCameraPhoto: unavailable,
    selectTerminalFiles: async () => [{ id: 'report', name: 'report.txt', size: 8 }],
    uploadTerminalFile: async (id, _token, requestId) => {
      await pause(280);
      if (stopped.delete(requestId)) throw Error('已取消');
      transfers.emit({ requestId, stage: 'uploading', total: 8, transferred: 8 });
      views.get(id)?.shell.files.save(attachment, 'Build 24');
      return attachment;
    },
    releaseTerminalFiles: noop, clipboardGetImage: async () => '',
    clipboardSetText: async text => { clipboard = text; }, clipboardGetText: async () => clipboard,
  };
  return {
    api, storage,
    loseConnection() {
      for (const connectionId of [...connections.keys()]) {
        close(connectionId);
        events.emit({ type: 'disconnected', connectionId, terminalId: '' });
      }
    },
    dispose() { disposed = true; clearInterval(timer); views.clear(); storage.clear(); },
  };
}
