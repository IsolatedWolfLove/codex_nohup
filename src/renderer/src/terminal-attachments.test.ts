import { describe, expect, it, vi } from 'vitest';
import { pasteAttachments } from './terminal-attachments';

describe('terminal attachment insertion', () => {
  it('sends one quoted paste per file without any keystrokes to submit', () => {
    const paste = vi.fn();
    pasteAttachments(["/a/图 1.jpg", "/a/b'c.txt", '/a/$HOME.png'], 'tmux', paste);
    expect(paste.mock.calls).toEqual([["'/a/图 1.jpg' "], ["'/a/b'\\''c.txt' "], ["'/a/$HOME.png' "]]);
  });
  it('checks every name before modifying the prompt', () => {
    const paste = vi.fn();
    for (const path of ['', '/foo/\ncommand', 'x\r', '\x1b[1~', '/y/\x80']) {
      expect(() => pasteAttachments(['/valid.jpg', path], 'tmux', paste)).toThrow();
    }
    expect(paste).not.toHaveBeenCalled();
  });
  it('quotes PowerShell paths, spaces and apostrophes', () => {
    const paste = vi.fn();
    pasteAttachments(["C:/My Files/it's.py", '/C:/logs/data.csv'], 'conpty', paste);
    expect(paste.mock.calls).toEqual([["'C:/My Files/it''s.py' "], ["'C:/logs/data.csv' "]]);
  });
});
