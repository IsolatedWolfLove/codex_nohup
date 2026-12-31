export type AuthMethod = 'auto' | 'password' | 'privateKey' | 'agent';

export interface ConnectInput {
  local?: boolean;
  connectionId: string;
  alias?: string;
  host: string;
  port: number;
  username: string;
  authMethod: AuthMethod;
  password?: string;
  privateKeyPath?: string;
  privateKeyPaths?: string[];
  proxyJump?: string;
  passphrase?: string;
  proxyJumpHost?: string;
  proxyJumpPort?: number;
  proxyJumpUser?: string;
  proxyJumpKey?: string;
}
export interface HostReachability { latencyMs: number; issue?: string }
export interface SSHHost { alias: string; host: string; user?: string; port: number; identity?: string; proxyJump?: string }
export interface SSHKeyInfo {
  name: string;
  path: string;
  publicKey: string;
  fingerprint: string;
  algorithm: string;
  encrypted: boolean;
  isDefault: boolean;
}
export interface CredentialRequest { id: string; kind: string; prompt: string; secret: boolean }

export type RemotePlatform = 'linux' | 'windows';
export type SessionBackend = 'tmux' | 'screen' | 'conpty' | 'local' | 'none';

export interface ConnectionInfo {
  instanceId?: string;
  serverIdentity?: string;
  connectionId: string;
  platform: RemotePlatform;
  backend: SessionBackend;
  host: string;
}

export interface ConnectionProgress {
  connectionId: string;
  phase: 'prepare' | 'dial' | 'handshake' | 'verify' | 'auth' | 'probe';
  hop: number;
  jumps: number;
}

export interface PersistentSession {
  name: string;
  attached: boolean;
  createdAt?: number;
  windows?: number;
  backend: SessionBackend;
}

export interface CreateSessionInput {
  existingOnly?: boolean;
  connectionId: string;
  name: string;
  cwd?: string;
  cols?: number;
  rows?: number;
}

export interface TerminalOpened {
  terminalId: string;
  sessionName: string;
  backend: SessionBackend;
}

export interface TerminalScrollState { lines: number; position: number; rows: number }

export type AITool = 'codex' | 'claude' | 'agy';
export type AIPhase = 'running' | 'background' | 'waiting' | 'failed' | 'done' | 'cancelled' | 'test';
export type AIIssue = 'missing' | 'modified' | 'rules' | 'outdated' | 'config' | 'storage' | 'runtime';
export type AIHealth = Partial<Record<AITool, 'ok' | AIIssue>>;
export interface AIStatus {
  sessionName: string; tool: AITool; phase: Exclude<AIPhase, 'test'>; eventId: string; at: number; start?: number;
}
export interface AIIntegration {
  tool: AITool; found: boolean; enabled: boolean; updateAvailable?: boolean; updateError?: string; error?: string; issue?: AIIssue;
  repairToken?: string; backupName?: string;
}
export interface TerminalDrop { id: string; request: string; file: string; number: number; count: number; size: number; sent: number; done: boolean; paths?: string[]; error?: string }

export type TerminalEvent =
  | { type: 'latency'; terminalId: string; connectionId: string; latencyMs: number }
  | { type: 'ai'; terminalId: string; connectionId: string; instanceId?: string; tool: AITool; phase: AIPhase | 'idle';
      sessionName?: string; eventId?: string; at?: number; start?: number }
  | { type: 'ai-snapshot' | 'ai-health'; terminalId: string; connectionId: string; instanceId?: string; health: AIHealth; snapshot?: AIStatus[] }
  | { type: 'resource-error'; connectionId: string; terminalId: string; message: string }
  | { type: 'ai-offline'; terminalId: string; connectionId: string; instanceId?: string }
  | { type: 'disconnected'; connectionId: string; terminalId: string }
  | { type: 'data'; terminalId: string; data: string; replay?: boolean; moreReplay?: boolean; through?: number; view?: string }
  | { type: 'parked'; terminalId: string }
  | { type: 'exit'; terminalId: string }
  | { type: 'error'; terminalId: string; message: string };

export interface UpdateInfo {
  tag: string;
  available: boolean;
  packages: { name: string; label: string }[];
  notes: string;
}

export interface RemoteFile {
 name: string;
 path: string;
 isDir: boolean;
 size: number;
 modified: number;
}
export interface RemoteDirectory {
 path: string;
 parent: string;
 entries: RemoteFile[];
}

export interface DownloadProgress {
 requestId: string;
 stage: 'uploading' | 'downloading' | 'packing' | 'choosing' | 'saving';
 transferred?: number;
 total?: number;
 bytesPerSecond?: number;
}

export interface FilePreview {
 name: string;
 kind: 'text' | 'markdown' | 'pdf' | 'image';
 mime: string;
 data: string;
 truncated: boolean;
 version?: string;
}

export interface TemporaryFile {
  kind: 'images' | 'uploads';
  path: string;
  size: number;
  modified: number;
}
export interface UploadChoice { id: string; name: string; size: number }

export interface ResourceSample {
  cpu: number | null;
  cores: number;
  uptime: number;
  load: number[];
  memory: number;
  available: number;
  swap: number;
  swapFree: number;
  disks: { name: string; total: number; used: number; free: number }[];
  gpus: { name: string; utilization: number | null; used: number; total: number; temperature: number | null; power: number | null }[];
  network: { name: string; received: number; sent: number; rx: number | null; tx: number | null }[];
  read: number | null;
  write: number | null;
}

export interface PortForwardInput {
 direction: 'local' | 'remote';
 listenHost: string;
 listenPort: number;
 targetHost: string;
 targetPort: number;
}
export interface PortForward extends PortForwardInput {
 id: string;
 lastError: string;
}
