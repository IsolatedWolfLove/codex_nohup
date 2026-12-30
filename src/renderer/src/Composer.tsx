import { useState, type RefObject } from 'react';
import { Bookmark, ChevronLeft, ListPlus, Send, Trash2 } from 'lucide-react';
import type { Activity } from './activity';
import type { DraftAction } from './terminal-input';
import { Dialog } from './TerminalTools';
import { fields, fillTemplate, icons, readTemplates, safeDraft, templateKey, type Template } from './command-templates';
import { haptic } from './feedback';
import { guideAction, practiceChapter } from './guide/events';
import { usePracticeFields } from './guide/fields';
import './composer.css';

export interface ComposerProps {
  draft: RefObject<string>;
  target: string;
  codexRun?: Activity;
  submit: (value: string, action: DraftAction) => boolean;
  dismiss: () => void;
}

export function Composer({ draft, target, submit, dismiss, codexRun }: ComposerProps) {
  const example = usePracticeFields();
  const [text, setText] = useState(draft.current || example.draft || '');
  const [templates, setTemplates] = useState(readTemplates);
  const [saving, save] = useState(false);
  const [template, setTemplate] = useState<Template>();
  const [values, setValues] = useState(new Map<string, string>());
  const [pending, confirm] = useState<{ action: DraftAction; run?: Activity }>();
  const queueing = pending?.action === 'queue';
  const changed = queueing && (!codexRun || pending.run !== codexRun);
  const [error, report] = useState('');
  function edit(next: string) {
    draft.current = next;
    setText(next); report('');
  }
  function store(next: Template[]) {
    try {
      localStorage.setItem(templateKey, JSON.stringify(next));
      setTemplates(next); save(false); report('');
    } catch { report('无法保存，请检查设备存储空间'); }
  }
  function deliver() {
    if (!pending || changed || !safeDraft(text)) return;
    if (!submit(text, pending.action)) {
      report(queueing ? '终端未就绪或未启用括号粘贴模式，未排队。草稿已保留。' : '原会话已不可用，未发送');
      return;
    }
    haptic('confirm'); draft.current = ''; dismiss();
    if (pending.action === 'send') guideAction('composed');
  }
  return <Dialog title="多行输入" className="composer" close={dismiss} focusInput={false}>
    <strong>{target}</strong>
    {pending ? <>
      <pre>{text}</pre>
      {changed ? <p role="alert">Codex 工作状态已变化，未排队。请返回编辑并核对当前会话。</p>
        : queueing ? <p>请确认 Codex 仍在工作，且终端输入框为空。将粘贴草稿并按 Tab，请在终端核对排队提示。</p>
          : <p>{text.includes('\n') && '换行可能直接执行命令。'}{pending.action === 'send' ? '粘贴后还会发送一次回车。' : '将以粘贴方式输入，不追加回车。'}</p>}
      <footer><button className="secondary" onClick={() => { confirm(undefined); report(''); }}>返回编辑</button>
        <button className="primary" disabled={changed} onClick={deliver}>确认{queueing ? '排队' : pending.action === 'send' ? '发送' : '填入'}</button></footer>
    </> : saving ? <form onSubmit={e => {
      e.preventDefault();
      const data = new FormData(e.currentTarget);
      const name = String(data.get('name')).trim();
      if (!name || templates.some(t => t.name === name)) { report('请填写不重复的名称'); return; }
      store([{ name, color: String(data.get('color')), icon: String(data.get('icon')), body: text }, ...templates]);
    }}>
      <p>可用双花括号添加参数，例如 <code>{'cd {{目录}}'}</code>。收藏保存在本机，请勿保存密码。</p>
      <label>命令名称<input name="name" required maxLength={32}/></label>
      <div className="template-style">
        <label>图标<select name="icon">{icons.map(v => <option key={v}>{v}</option>)}</select></label>
        <label>颜色<input name="color" type="color" defaultValue="#58a3ec"/></label>
      </div>
      <footer><button className="secondary" type="button" onClick={() => save(false)}>取消</button>
        <button className="primary">保存收藏</button></footer>
    </form> : template ? <>
      <pre>{template.body}</pre>
      {fields(template.body).map(key => <label key={key}>{key}<input aria-label={key} value={values.get(key) ?? ''}
        onChange={e => setValues(new Map(values).set(key, e.target.value))}/></label>)}
      <p>参数按原文插入。请在发送前检查完整内容和引号。</p>
      <footer><button className="icon" aria-label="删除收藏" onClick={() => {
        store(templates.filter(t => t !== template)); setTemplate(undefined);
      }}><Trash2 size={16}/></button>
        <button className="secondary" onClick={() => setTemplate(undefined)}>取消</button>
        <button className="primary" disabled={fields(template.body).some(k => !values.get(k))}
          onClick={() => { edit(text + (text && !text.endsWith('\n') ? '\n' : '') + fillTemplate(template.body, values)); setTemplate(undefined); }}>
          添加到草稿</button></footer>
    </> : <>
      <div className="template-list">{templates.map(t => <button key={t.name} onClick={() => {
        setValues(new Map()); setTemplate(t); report('');
      }}><b style={{ color: t.color }}>{t.icon}</b>{t.name}</button>)}</div>
      <textarea aria-label="会话草稿" placeholder="输入多行内容，回车换行…" value={text}
        spellCheck={false} autoCapitalize="none" onChange={e => edit(e.target.value)}/>
      <small>{text.length} 字符 · 草稿仅保留到当前终端关闭或重连</small>
      {!!text.trim() && !safeDraft(text) && <p>请移除控制字符。</p>}
      {codexRun && <div className="composer-next">
        <span>Codex 工作中<small>「发送」追加到本轮</small></span>
        <button className="secondary" disabled={!safeDraft(text)} onClick={() => confirm({ action: 'queue', run: codexRun })}>
          <ListPlus size={16}/>排到下一轮</button>
      </div>}
      <footer>
        <button className="icon" onClick={dismiss} aria-label="保留草稿"><ChevronLeft size={16}/></button>
        <button className="icon" aria-label="收藏命令" disabled={!safeDraft(text)} onClick={() => save(true)}><Bookmark size={16}/></button>
        <button className="secondary" disabled={!safeDraft(text)} onClick={() => confirm({ action: 'fill' })}>填入</button>
        <button className="primary" disabled={!safeDraft(text)} onClick={() => {
          if (practiceChapter === 11 && !/^pwd\s*\n\s*ls$/.test(text.trim())) { report('请分两行输入 pwd 和 ls。'); return; }
          confirm({ action: 'send' }); guideAction('draft');
        }}><Send size={15}/>发送</button>
      </footer>
    </>}
    {error && <p role="alert">{error}</p>}
  </Dialog>;
}
