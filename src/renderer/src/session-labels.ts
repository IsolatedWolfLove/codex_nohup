import type { ConnectInput, ConnectionInfo, PersistentSession } from '../../shared/contracts';
import { indexSessions } from './recovery';
import { sessionHostKey, sessionLabel } from './workspace';

// The verified SSH route includes the account and host keys. It survives
// closing a connection and opening it again with a different connection ID.
export function labelKey(input: ConnectInput, info: ConnectionInfo) {
  const host = input.local ? 'local' : info.serverIdentity || sessionHostKey(input);
  return 'nohop.sessionLabels.' + info.backend + '.' + host;
}

export class SessionLabels {
  private names = new Map<string, string>();
  private aliases = new Map<string, string>();

  constructor(readonly key: string, private report: (error: string) => void) {
    try {
      const stored = JSON.parse(localStorage.getItem(key) ?? '[]');
      if (Array.isArray(stored)) for (const pair of stored) {
        if (!Array.isArray(pair) || typeof pair[0] !== 'string') continue;
        const label = sessionLabel(pair[1]);
        if (label) this.names.set(pair[0], label);
      }
    } catch { /* Keep working with in-memory labels. */ }
  }

  get(name: string) { return this.names.get(this.aliases.get(name) ?? name); }

  set(name: string, value?: string) {
    const label = sessionLabel(value);
    const target = this.aliases.get(name) ?? name;
    if (label === this.names.get(target)) return;
    if (label) this.names.set(target, label);
    else this.names.delete(target);
    this.save();
  }

  // Only a successful, current listing can retire a label. Don't discard
  // edits for a session opened while an older listing was in flight.
  reconcile(items: PersistentSession[], protectedNames: Set<string>) {
    if (!this.names.size && !items.some(s => s.backend === 'screen')) return;
    const live = indexSessions(items);
    this.aliases.clear();
    for (const [alias, matches] of live) {
      if (matches.length === 1 && matches[0].name !== alias) this.aliases.set(alias, matches[0].name);
    }
    let changed = false;
    for (const [name, label] of this.names) {
      const canonical = this.aliases.get(name);
      if (canonical) this.names.set(canonical, label);
      if (canonical || (!live.has(name) && !protectedNames.has(name))) {
        this.names.delete(name);
        changed = true;
      }
    }
    if (changed) this.save();
  }

  private save() {
    try {
      if (this.names.size) localStorage.setItem(this.key, JSON.stringify([...this.names]));
      else localStorage.removeItem(this.key);
    } catch { this.report('会话备注仅在当前页面生效'); }
  }
}
