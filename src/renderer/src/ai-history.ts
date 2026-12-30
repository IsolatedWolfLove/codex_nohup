import type { AITool } from '../../shared/contracts';
import type { ServerConnection } from './use-workspace';

// Only verified routes (including the SSH account) and the local machine may
// share preferences across logins. Older clients keyed them by connection ID.
export const legacyMonitorKey = (server: ServerConnection) => 'nohop.ai.enabled.' + JSON.stringify([
  server.input.connectionId, server.info?.host, server.input.port, server.input.username,
]);
export function monitorKey(server: ServerConnection) {
  const identity = server.input.local ? 'local' : server.info?.serverIdentity;
  return identity ? 'nohop.ai.enabled.host.' + identity : legacyMonitorKey(server);
}

// The host keeps at most 100 outcomes per tool. Acknowledging random event
// IDs locally lets each device catch up independently, even with clock skew.
export class ReceivedResults {
  private received = new Map<string, Set<string>>();

  take(server: ServerConnection, results: { tool: AITool; eventId: string }[]) {
    const accepted = new Set<string>();
    const changed = new Set<string>();
    for (const { tool, eventId } of results) {
      const key = 'nohop.ai.received.v1.' + monitorKey(server) + '.' + tool;
      let ids = this.received.get(key);
      if (!ids) {
        ids = new Set<string>();
        try {
          const stored = JSON.parse(localStorage.getItem(key) || '[]');
          if (Array.isArray(stored)) for (const id of stored.slice(-128)) {
            if (typeof id === 'string' && id.length === 32) ids.add(id);
          }
        } catch { /* In-memory deduplication still works without local storage. */ }
        this.received.set(key, ids);
      }
      if (ids.has(eventId)) continue;
      ids.add(eventId);
      if (ids.size > 128) ids.delete(ids.values().next().value!);
      accepted.add(eventId);
      changed.add(key);
    }
    for (const key of changed) {
      try { localStorage.setItem(key, JSON.stringify([...this.received.get(key)!])); } catch { /* Session only. */ }
    }
    return accepted;
  }
}
