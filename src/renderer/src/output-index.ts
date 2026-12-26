// capture-pane has line order but no wall-clock metadata. Only show times
// actually present in the output. Never feed raw terminal bytes back to a PTY.
const prompt = /^(?:(?:[\w.-]+@[\w.-]+(?::[^$#]*)?|\[[^\]]+\]|(?:PS )?[A-Za-z]:\\[^>]*|[~\/][^$#]*)\s*)?[$#❯➜>]\s+(.+)$/u;
const bad = /(?:\b(?:error|fatal|failed|failure|exception|panic|traceback|timeout|[45]\d\d\s+(?:get|post|put|delete))\b|错误|失败|异常|超时|✗|✕)/i;
const good = /(?:\b(?:success|succeeded|successful|passed|completed|done|built in)\b|成功|完成|通过|✓|✔)/i;
export function canRun(command: string) {
  return !!command.trim() && command.length <= 2048 && !/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/.test(command);
}
type Marker = { row: number; type: 'bad' | 'good' };

// A scrub or playback tick should not walk the whole history again.
export function afterRow(marks: Marker[], row: number) {
  let low = 0, high = marks.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (marks[mid].row > row) high = mid;
    else low = mid + 1;
  }
  return low;
}
export function indexOutput(text: string) {
  const lines = text.split('\n');
  const offsets: number[] = [];
  const marks: Marker[] = [];
  const groups: Record<Marker['type'], Marker[]> = { bad: [], good: [] };
  const commands: { row: number; command: string; end: number }[] = [];
  const bins = Array.from({ length: Math.min(96, lines.length) }, () => ({ density: 0, type: '', row: -1 }));
  let offset = 0;
  lines.forEach((line, row) => {
    offsets.push(offset); offset += line.length + 1;
    const bin = bins[Math.floor(row * bins.length / lines.length)];
    bin.density += Math.min(300, line.length);
    const sample = line.slice(0, 2048);
    const command = line.length <= 2048 ? prompt.exec(line)?.[1] : undefined;
    if (command) {
      if (commands.length) commands[commands.length - 1].end = row;
      commands.push({ row, command, end: lines.length });
    } else {
      const type = bad.test(sample) && !/\b0 (errors?|failed)\b/i.test(sample) ? 'bad' : good.test(sample) ? 'good' : null;
      if (type) {
        const mark: Marker = { row, type };
        marks.push(mark);
        groups[type].push(mark);
        if (bin.type !== 'bad') { bin.type = type; bin.row = row; }
      }
    }
  });
  const peak = Math.max(...bins.map(bin => bin.density), 1);
  return { lines, offsets, bins, peak, marks, groups, commands };
}
