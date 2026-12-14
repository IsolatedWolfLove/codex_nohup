export function quotePaths(paths: string[], backend: string) {
  const powershell = backend === 'conpty' || backend === 'local';
  if (paths.some(path => !path || /[\x00-\x1f\x7f-\x9f]/.test(path))) throw Error('路径为空或包含控制字符');
  return paths.map(path => "'" + (powershell ? path.replace(/['\u2018\u2019\u201a\u201b]/g, c => c + c)
    : path.replaceAll("'", "'\\''")) + "'").join(' ') + ' ';
}

// Event delivery is synchronous. Only the live, focused terminal in this
// window can accept a picker request or a confirmed set of remote paths.
export const attachmentEvent = 'nohop:terminal-files';
export type AttachmentRequest = { id: string; paths?: string[] };
export function openTerminalFiles(id: string, paths?: string[]) {
  return !window.dispatchEvent(new CustomEvent<AttachmentRequest>(attachmentEvent, {
    detail: { id, paths }, cancelable: true,
  }));
}

export function pasteAttachments(paths: string[], backend: string, paste: (text: string) => void) {
  // Check every path before writing anything. Separate bracketed pastes let
  // Codex recognize each image individually, including in mixed selections.
  const parts = paths.map(path => {
    // An OpenSSH SFTP root may spell a drive path as /C:/... .
    const file = backend === 'conpty' ? path.replace(/^\/([a-z]:[\\/])/i, '$1') : path;
    return quotePaths([file], backend);
  });
  for (const part of parts) paste(part);
}
