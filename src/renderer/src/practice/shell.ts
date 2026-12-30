import type { AIPhase, RemoteFile } from '../../../shared/contracts';

export const home = '/home/demo';
export const attachment = home + '/uploads/report.txt';
export const question = '请检查这份报告';
export const monitorCommand = './monitor.sh';
export const dev = 'dev-server';
export const web = 'web-server';
const buildLog = '14:25:11 compiling assets\n14:25:12 ERROR: missing script "buld"\n14:25:13 build failed';
const help = '练习命令：ls、cd、pwd、cat、tail、ps、clear、./monitor.sh、npm run build、codex。Ctrl+C 停止。';
const formatTime = (time: number) => new Date(time).toTimeString().slice(0, 8);

export function pathOf(value: string, base = home) {
  const path = value.replace(/^~(?=\/|$)/, home);
  const parts: string[] = [];
  for (const name of (path.startsWith('/') ? path : base + '/' + path).split('/')) {
    if (name === '..') parts.pop();
    else if (name && name !== '.') parts.push(name);
  }
  return '/' + parts.join('/');
}

export class Files {
  private entries = new Map<string, string | null>([
    ['/', null], ['/home', null], [home, null], [home + '/reports', null], [home + '/uploads', null],
    [home + '/reports/notes.txt', 'Build 24\nStatus: pending\n'],
    [home + '/reports/build.log', buildLog], [home + '/monitor.sh', '# 练习脚本：每两秒输出 CPU 使用率'],
    [home + '/access.log', '14:30:00 GET / 200\n14:30:03 GET /api/reports 200'],
  ]);
  private modified = new Map<string, number>();
  private created = Date.now();
  metadata(path: string): RemoteFile {
    const value = this.entries.get(path);
    if (value === undefined) throw Error('找不到文件或目录：' + path);
    return { path, name: path.split('/').pop() || '/', isDir: value === null,
      size: new TextEncoder().encode(value || '').length, modified: this.modified.get(path) ?? this.created };
  }
  list(value: string) {
    const path = pathOf(value);
    if (!this.metadata(path).isDir) throw Error('不是目录：' + path);
    const entries = [...this.entries.keys()].filter(key => key !== path && pathOf('..', key) === path);
    return { path, parent: pathOf('..', path), entries: entries.map(key => this.metadata(key)) };
  }
  read(path: string) {
    const data = this.entries.get(path);
    if (data == null) throw Error('无法读取文件：' + path);
    return data;
  }
  save(path: string, text: string) {
    const version = Math.max(Date.now(), (this.modified.get(path) ?? this.created) + 1);
    this.modified.set(path, version);
    this.entries.set(path, text);
    return String(version);
  }
  remove(path: string) {
    if (this.metadata(path).isDir) throw Error('练习目录不可删除');
    this.entries.delete(path);
  }
}

type Stream = 'monitor' | 'build' | 'requests';
const samples = [12, 16, 13, 15, 11, 18, 14];
export class Shell {
  cwd = home;
  history = '';
  line = '';
  last = 'ls reports';
  phase?: AIPhase;
  private codex = false;
  private job?: { stream: Stream; start: number; count: number };
  private waitingAt = 0;
  constructor(readonly host: string, readonly files: Files, readonly action: (name: string) => void) {}
  get prompt() { return this.codex ? 'codex › ' : 'demo@' + this.host + ':' + this.cwd.replace(/^\/home\/demo(?=\/|$)/, '~') + '$ '; }
  get display() { return this.history + (this.job || this.phase === 'running' ? '' : this.prompt + this.line); }
  get streaming() { return !!this.job || this.phase === 'running'; }
  private append(text: string) {
    this.history = (this.history + text).split('\n').slice(-600).join('\n');
    return text;
  }
  seedBuild() { this.append(this.prompt + 'npm run buld\n' + buildLog + '\n'); }
  seedCodex(waiting = false) {
    this.codex = true;
    this.append(this.prompt + '请检查练习报告\n');
    if (waiting) { this.phase = 'waiting'; this.append('读取 reports/notes.txt？[y/n]\n'); }
  }
  start(stream: Stream, start = Date.now()) {
    this.job = { stream, start, count: 0 };
    return this.tick();
  }
  tick(now = Date.now()) {
    if (this.phase === 'running' && now >= this.waitingAt) {
      this.phase = 'waiting';
      this.line = 'y';
      return this.append('读取 reports/notes.txt？[y/n]\n') + this.prompt + this.line;
    }
    if (!this.job) return '';
    const { stream, start } = this.job;
    const total = 1 + Math.floor((now - start) / 2000);
    // Only materialize the tail after a long sleep. Use wall time rather
    // than missed interval callbacks, including while the PTY was detached.
    this.job.count = Math.max(this.job.count, total - 500);
    let text = '';
    while (this.job.count < total) {
      const n = this.job.count++;
      const time = formatTime(start + n * 2000);
      if (stream === 'monitor') text += 'PID 2841    ' + time + '    CPU ' + samples[n % samples.length] + '%\n';
      else if (stream === 'build') text += time + '  build  step ' + (n % 100 + 1) + '/100\n';
      else text += time + '  GET ' + ['/api/reports', '/', '/health'][n % 3] + ' 200   ' + (18 + n % 11) + 'ms\n';
    }
    return text ? this.append(text) : '';
  }
  private execute(command: string) {
    const [cmd, ...args] = command.split(/\s+/);
    const arg = args.filter(a => !a.startsWith('-')).at(-1)?.replace(/^['"]|['"]$/g, '') || '';
    const file = pathOf(arg, this.cwd);
    if (!command) return '';
    if (this.codex) {
      if (command.includes(attachment)) {
        this.action('sent'); this.phase = 'done';
        return '已收到示例报告，文件路径已确认。';
      }
      if (this.phase === 'waiting') {
        if (!/^[yn]$/i.test(command)) return '请输入 y 或 n。';
        this.phase = 'done'; this.action('answered');
        return command.toLowerCase() === 'y' ? '已读取报告。本轮结束。' : '已拒绝读取。本轮结束。';
      }
      return '请插入示例附件路径，或按 Ctrl+C 返回 shell。';
    }
    switch (cmd) {
      case 'pwd': return this.cwd;
      case 'cd':
        this.cwd = this.files.list(arg ? file : home).path;
        return '';
      case 'ls': {
        if (!this.files.metadata(file).isDir) return arg;
        const list = this.files.list(file);
        if (list.path === home + '/reports') this.action('reports');
        return list.entries.map(entry => entry.name + (entry.isDir ? '/' : '')).join('  ');
      }
      case 'cat': return this.files.read(file).trimEnd();
      case 'tail':
        if (args.includes('-f') && file.endsWith('access.log')) { this.start('requests'); return ''; }
        return this.files.read(file).trimEnd().split('\n').slice(-10).join('\n');
      case 'ps': return '  PID TTY      CMD\n 2790 pts/1    bash\n 3012 pts/1    ps';
      case monitorCommand:
        this.start('monitor'); this.action('sampling'); return '';
      case 'npm':
        if (command === 'npm run build') { this.action('built'); return 'Build completed · 100%'; }
        if (command === 'npm run buld') return buildLog;
        return help;
      case 'codex':
        this.codex = true; this.phase = 'running'; this.waitingAt = Date.now() + 1600;
        this.action('working'); return 'Codex 正在检查练习项目…';
      default: return help;
    }
  }
  input(raw: string) {
    let output = '';
    const redraw = () => '\r\x1b[2K' + this.prompt + this.line;
    const data = raw.replace(/\x1b\[20[01]~/g, '').replace(/\r\n/g, '\r');
    for (const key of data.match(/\x1b\[[0-9;]*[a-zA-Z~]|[\s\S]/gu) ?? []) {
      if (key === '\x03') {
        const prefix = this.job || this.phase === 'running' ? '' : this.prompt + this.line;
        this.append(prefix + '^C\n');
        this.job = undefined; this.codex = false; this.phase = undefined; this.line = '';
        output += '^C\n' + this.prompt;
        this.action('interrupt');
      } else if (this.streaming) continue;
      else if (key === '\r' || key === '\n') {
        const command = this.line.trim();
        if (command) this.last = command;
        this.append(this.prompt + this.line + '\n');
        this.line = '';
        if (command === 'clear') {
          this.history = ''; output += '\x1b[2J\x1b[H' + this.prompt;
          continue;
        }
        let result: string;
        try { result = this.execute(command); }
        catch (error) { result = error instanceof Error ? error.message : String(error); }
        output += '\n';
        if (this.job) output += this.history.trimEnd().split('\n').at(-1) + '\n';
        if (result) output += this.append(result + '\n');
        if (!this.streaming) output += this.prompt;
      } else if (key === '\x15' || key === '\x1b[B') {
        this.line = ''; output += redraw();
      } else if (key === '\x1b[A') {
        this.line = this.last; output += redraw();
      } else if (key === '\x7f' || key === '\b') {
        this.line = [...this.line].slice(0, -1).join(''); output += redraw();
      } else if (key >= ' ' && this.line.length < 2048) {
        this.line += key; output += key;
      }
    }
    return output;
  }
}
