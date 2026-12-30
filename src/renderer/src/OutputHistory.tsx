import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react';
import { Dialog } from './TerminalTools';
import { guideAction } from './guide/events';
import { usePracticeFields } from './guide/fields';
import { afterRow, canRun, indexOutput } from './output-index';
import './output-history.css';

interface Props {
  text: string; title: string; cards: boolean;
  copy: (value: string) => Promise<boolean>;
  jump: (start: number, end: number) => void;
  run?: (command: string, enter: boolean) => void;
  live: () => void; dismiss: () => void;
}

export function OutputHistory({ text, title, cards, copy, jump, run, live, dismiss }: Props) {
  const { lines, offsets, marks, groups, bins, commands, peak } = useMemo(() => indexOutput(text), [text]);
  const last = lines.length - 1;
  const [row, seek] = useState(last);
  const [playing, play] = useState(false);
  const [showCards, view] = useState(cards);
  const [page, setPage] = useState(0);
  const [draft, edit] = useState<string>();
  const { correct } = usePracticeFields();
  const [notice, report] = useState('');
  const time = lines[row].slice(0, 100).match(/\b\d\d?:\d\d:\d\d\b/)?.[0];
  const start = Math.max(0, row - 16);
  const at = afterRow(marks, row);
  const marked = marks[at - 1]?.row === row ? marks[at - 1] : undefined;
  const prev = marks[at - (marked ? 2 : 1)];
  const next = marks[at];
  const end = commands.length - page * 12;
  const subset = showCards ? commands.slice(Math.max(0, end - 12), end).reverse() : [];
  function go(position: number) { play(false); seek(position); }
  function locate(n: number) { jump(offsets[n], offsets[n] + lines[n].length); }
  function copyText(value: string) {
    void copy(value).then(ok => report(ok ? '已复制' : '复制失败'));
  }
  useEffect(() => {
    if (!playing) return;
    if (row >= last) { play(false); return; }
    const step = Math.max(1, Math.ceil(last / 180));
    const id = setTimeout(() => seek(Math.min(next?.row ?? last, row + step)), marked ? 720 : 135);
    return () => clearTimeout(id);
  }, [row, playing, last, next, marked]);
  return createPortal(<Dialog title="终端历史" className="output-history" close={dismiss} focusInput={false}>
    <div className="output-actions">
      <button aria-pressed={!showCards} onClick={() => { view(false); report(''); }}>历史回放</button>
      <button data-guide="cards" aria-pressed={showCards} onClick={() => { view(true); play(false); }}>命令卡片</button>
      <button onClick={live}>返回实时</button>
    </div>
    <p className="output-summary">{title} · {showCards ? commands.length + ' 条命令' : '只读 · 按行序回看'}</p>
    {!showCards ? <>
      <div className="output-log" ref={log => { if (log) log.scrollTop = log.scrollHeight; }}>
        {lines.slice(start, row + 1).map((line, i) => <div className={start + i === row ? 'current ' + (marked?.type || '') : ''} key={start + i}>
          <small>{start + i + 1}</small><code>{line.length > 1500 ? line.slice(0, 1500) + '…' : line || ' '}</code>
        </div>)}
      </div>
      <div className="output-actions">
        <button aria-label="上一个标记" disabled={!prev} onClick={() => prev && go(prev.row)}><ChevronLeft size={16}/></button>
        <button disabled={!last} aria-label={playing ? '暂停回放' : '播放历史'} onClick={() => {
          if (row >= last) seek(0); play(!playing);
        }}>{playing ? <Pause size={16}/> : <Play size={16}/>}</button>
        <button aria-label="下一个标记" disabled={!next} onClick={() => next && go(next.row)}><ChevronRight size={16}/></button>
        <span>{time && time + ' · '}{row + 1}/{lines.length}</span>
        <button onClick={() => locate(row)}>定位原文</button>
      </div>
      <div className="output-timeline">
        {bins.map(({ type, density, row: mark }, i) => <button key={i} tabIndex={-1}
          aria-label={'跳到第 ' + (1 + (mark >= 0 ? mark : Math.floor(i * lines.length / bins.length))) + ' 行'}
          onClick={() => go(mark >= 0 ? mark : Math.floor(i * lines.length / bins.length))}>
          <i className={type} style={{ height: 12 + density / peak * 88 + '%', opacity: i > Math.floor(row * bins.length / lines.length) ? .42 : 1 }}/>
        </button>)}
      </div>
      <input type="range" aria-label="历史时间轴" min={0} max={last} value={row} onChange={e => go(e.currentTarget.valueAsNumber)}/>
      <div className="output-actions">
        {(['bad', 'good'] as const).map(type => {
          const group = groups[type];
          const mark = group[afterRow(group, row)] ?? group[0];
          return <button className={type} key={type} disabled={!mark} onClick={() => mark && go(mark.row)}>
            ● {type === 'bad' ? '报错' : '成功'} {group.length}
          </button>;
        })}
        <button onClick={dismiss}>返回复制</button>
      </div>
    </> : <>
      <div className="command-list">
        {!commands.length && <p>未识别到常见的命令提示符。可返回复制模式手动选取文字。</p>}
        {subset.map(({ row: n, end, command }) => {
          const output = text.slice(offsets[n + 1] ?? text.length, offsets[end] ?? text.length).trimEnd();
          return <article key={n}><details>
            <summary><code>{command}</code></summary>
            <pre>{output.slice(0, 4096) || '没有输出'}{output.length > 4096 && '…（可定位原文）'}</pre>
          </details>
          <div className="output-actions">
            <button onClick={() => locate(n)}>原文</button>
            <button onClick={() => copyText(command)}>复制命令</button>
            <button disabled={!output} onClick={() => copyText(output)}>复制输出</button>
            {run && <button data-guide="reuse" disabled={!canRun(command)}
              onClick={() => edit(correct ? correct(command) : command)}>重新执行</button>}
          </div></article>;
        })}
      </div>
      <div className="output-actions"><button disabled={!page} onClick={() => setPage(page - 1)}>较新</button>
        <span role="status">{notice}</span>
        <button disabled={end <= 12} onClick={() => setPage(page + 1)}>更早</button>
        <button onClick={dismiss}>返回复制</button>
      </div>
      {draft !== undefined && run && <Dialog title="核对历史命令" close={() => edit(undefined)} focusInput={false}>
        <p>将发送到「{title}」的当前光标处。命令根据输出识别，请确认终端正在等待命令且输入行为空。</p>
        <input value={draft} aria-label="待执行命令" maxLength={2048} onChange={e => edit(e.target.value)}/>
        <footer><button className="secondary" disabled={!canRun(draft)} onClick={() => { run(draft, false); guideAction('filled'); }}>仅填入</button>
          <button className="primary" disabled={!canRun(draft)} onClick={() => run(draft, true)}>确认执行</button></footer>
      </Dialog>}
    </>}
  </Dialog>, document.body);
}
