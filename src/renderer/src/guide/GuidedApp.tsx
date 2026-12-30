import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, BookOpen, Check, ChevronRight, Monitor, RotateCcw, X } from 'lucide-react';
import { App } from '../App';
import { useTerminalAppearance } from '../Appearance';
import { chapter, numberOf, titles } from './chapters';
import { mobile } from './events';
import { guideKey, readProgress, savePosition, skipAll, type Position, type Status } from './progress';
import { StepGuide } from './StepGuide';
import './guide.css';

const statuses: Record<Status, string> = { learning: '学习中', skipped: '已跳过', done: '已完成' };

function Sheet({ title, name, close, children }: { title: string; name: string; close(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = ref.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog className={'guide-dialog ' + name} aria-label={title} ref={ref}
    onCancel={event => { event.preventDefault(); close(); }}>{children}</dialog>;
}

type Controls = Omit<Parameters<typeof StepGuide>[0], 'frame'>;

function Practice({ finished, returnToCatalog, ...props }: Controls & { finished: boolean; returnToCatalog(): void }) {
  const { id, index } = props.position;
  const lesson = chapter(id);
  const { light } = useTerminalAppearance();
  // Normal advancement must keep the same document and the same process.
  // Back, resume and restart mount a fresh sample at the requested checkpoint.
  const [source] = useState(() => {
    const params = new URLSearchParams({ chapter: String(id), step: lesson.steps[index].id, theme: light ? 'light' : 'dark' });
    if (document.documentElement.hasAttribute('data-still')) params.set('still', '1');
    return import.meta.env.BASE_URL + 'practice.html?' + params;
  });
  const [frame, loaded] = useState<HTMLIFrameElement>();
  const [error, fail] = useState(false);
  return <Sheet title="模拟环境" name={'practice-shell' + (!mobile && id >= 11 ? ' phone' : '')} close={props.exit}>
    <div className="practice-header">
      <strong><Monitor size={16}/>模拟环境</strong>
      <small>{lesson.scope}</small>
      <button onClick={props.exit}>退出练习<X size={15}/></button>
    </div>
    <div className="practice-view">
      <iframe src={source} title="离线练习工作区" onError={() => fail(true)} onLoad={event => {
        const node = event.currentTarget;
        if (node.contentDocument?.documentElement.dataset.practice === 'ready') loaded(node);
        else fail(true);
      }}/>
      {!frame && <div role="status">{error ? <button onClick={props.restart}>练习加载失败，重新加载</button> : '正在加载离线练习…'}</div>}
    </div>
    {finished ? <section className="guide-tip guide-finished" role="status">
      <div className="guide-count"><Check size={16}/><strong>{numberOf(id)}　{lesson.title} · 已完成</strong></div>
      <nav><button onClick={props.restart}>重新学习</button>
        <button className="secondary" onClick={returnToCatalog}>返回目录</button></nav>
    </section> : frame && <StepGuide {...props} key={index} frame={frame}/>}
  </Sheet>;
}

function initialState() {
  try { return readProgress(localStorage); }
  catch { return { welcome: false, progress: {} }; }
}

export function GuidedApp() {
  const [initial] = useState(initialState);
  const [progress, setProgress] = useState(initial.progress);
  const [screen, show] = useState<'welcome' | 'catalog' | 'session' | 'finished' | 'closed'>(initial.welcome ? 'welcome' : 'closed');
  const [mounted, mount] = useState(!initial.welcome);
  const [confirm, ask] = useState(false);
  const [temporary, warn] = useState(false);
  const [real, selectReal] = useState(false);
  const [position, move] = useState<Position>({ id: 1, real: false, index: 0, course: true });
  const [revision, reset] = useState(0);
  const [summary, report] = useState('');
  function save(next: typeof progress) {
    setProgress(next);
    try { localStorage.setItem(guideKey, JSON.stringify(next)); }
    catch { warn(true); }
  }
  function exit() { save(progress); mount(true); show('closed'); }
  function catalog(message = '') { save(progress); report(message); show('catalog'); }
  function start(id: number, live: boolean, course = false, resume = false) {
    const stored = progress[id];
    const index = resume && stored?.status === 'learning' && stored.real === live &&
      stored.index < chapter(id, live).steps.length ? stored.index : 0;
    const next = { id, real: live, index, course };
    save(savePosition(progress, next, 'learning'));
    if (live) mount(true);
    selectReal(live); move(next); show('session'); reset(n => n + 1);
  }
  function change(index: number) {
    const next = { ...position, index };
    move(next); save(savePosition(progress, next, 'learning'));
    if (index < position.index) reset(n => n + 1);
  }
  function advance(skipped = false) {
    const { id, index, real, course } = position;
    const { steps } = chapter(id, real);
    if (!skipped && index + 1 < steps.length) { change(index + 1); return; }
    const next = savePosition(progress, position, skipped ? 'skipped' : 'done');
    if (course && id === 1) {
      const second = { ...position, id: 2, index: 0 };
      save(savePosition(next, second, 'learning')); move(second); reset(n => n + 1);
    } else {
      // Leave the result of the last command, restore or send operation
      // visible until the user has had a chance to inspect it.
      save(next);
      show(!real && !skipped && !course && !steps[index].check ? 'finished' : 'catalog');
      report(numberOf(id) + '　' + titles[id - 1] + (skipped ? ' · 已跳过' : ' · 已完成'));
    }
  }
  const active = screen === 'session' || screen === 'finished';
  const controls: Controls = {
    position, exit, next: () => advance(), back: () => change(Math.max(0, position.index - 1)),
    skip: () => advance(true), skipAll: () => ask(true),
    restart: () => start(position.id, position.real, position.course),
  };
  const completed = Object.values(progress).filter(item => item.status === 'done').length;
  return <>
    {mounted && <App onGuide={active ? undefined : () => catalog()} coveredByPractice={active && !position.real}/>}
    {!mounted && !active && <div className="guide-sky" aria-hidden/>}
    {screen === 'welcome' && <Sheet name="guide-welcome" title="首次使用" close={exit}>
      <div className="guide-brand"><BookOpen size={19}/>Nohop Codex</div>
      <h1>首次使用</h1>
      <p>通过模拟服务器练习 SSH 连接、会话创建和断线恢复。练习过程无需联网，不会影响实际服务器。</p>
      <button className="primary" onClick={() => start(1, false, true)}>开始模拟练习<ArrowRight size={17}/></button>
      <nav><button onClick={() => start(1, true, true)}>使用自己的服务器</button>
        <button onClick={() => catalog()}>查看全部章节</button><button onClick={() => ask(true)}>全部跳过</button></nav>
    </Sheet>}
    {screen === 'catalog' && <Sheet name="guide-catalog" title="使用引导" close={exit}>
      <header><h2>使用引导</h2><span>已完成 {completed} / {titles.length}</span>
        <button className="icon" aria-label="关闭引导" onClick={exit}><X size={18}/></button></header>
      <div className="guide-modes">
        <button aria-pressed={!real} onClick={() => selectReal(false)}>模拟练习</button>
        <button aria-pressed={real} onClick={() => selectReal(true)}>真实环境</button>
      </div>
      <p>{real ? '操作会实际影响设备和服务器。请使用获准的测试环境，按需确认系统权限。' : '使用内置示例，退出后清除练习数据。学习进度保存在本机。'}</p>
      {(temporary || summary) && <small role="status">{temporary ? '本机存储不可用，进度仅在本次运行中保留。' : summary}</small>}
      <ol>{titles.map((title, i) => {
        const id = i + 1;
        const item = progress[id];
        const resume = item?.status === 'learning' && item.real === real;
        return <li key={id} data-status={item?.status || 'new'}>
          <button data-chapter={id} onClick={() => start(id, real, resume && item.course, resume)}>
            <b>{item?.status === 'done' ? <Check size={17}/> : numberOf(id)}</b>
            <span>{title}</span>
            <small>{item ? statuses[item.status] : '未学习'}{resume && ' · 继续'}</small>
            <ChevronRight size={15}/>
          </button>
          {item && <button aria-label={'重新学习 ' + title} title="重新学习" onClick={() => start(id, real)}><RotateCcw size={15}/></button>}
        </li>;
      })}</ol>
      <nav><button onClick={() => ask(true)}>全部跳过</button>
        <button className="secondary" onClick={exit}>{mounted ? '返回工作区' : '进入连接中心'}</button></nav>
    </Sheet>}
    {active && (position.real ? <StepGuide {...controls} key={revision + '-' + position.index}/>
      : <Practice {...controls} key={revision} finished={screen === 'finished'} returnToCatalog={() => show('catalog')}/>)}
    {confirm && <Sheet name="guide-confirm" title="全部跳过" close={() => ask(false)}>
      <h2>全部跳过</h2><p>未完成的章节将标为已跳过，不再自动提示。以后可从「使用引导」重新学习。</p>
      <nav><button className="secondary" onClick={() => ask(false)}>取消</button>
        <button className="primary" onClick={() => { save(skipAll(progress)); ask(false); mount(true); show('closed'); }}>确认跳过</button></nav>
    </Sheet>}
  </>;
}
