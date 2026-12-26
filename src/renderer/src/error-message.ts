export function errorMessage(error: unknown, fallback = import.meta.env.DEV
  ? '未收到应用后端的响应，请在 Nohop Codex 客户端中重试。'
  : '操作失败，请重试。'): string {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return message.trim() ? message : fallback;
}
