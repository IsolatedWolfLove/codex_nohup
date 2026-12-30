import { AppearanceSettings, ThemePicker, useTerminalAppearance } from './Appearance';
import { mobile, practicing } from './guide/events';
import { closeMinutes } from './idle-tabs';
import { CopySettings } from './CopySettings';
import { openCopyMode } from './terminal-copy-events';
import { openTerminalFiles } from './terminal-attachments';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Activity, ClipboardList, Columns2, Copy, FolderOpen, Grid2X2, Minus, Network, Paperclip, Plus, Rows2, Settings2, Square, X } from 'lucide-react';
import type { RendererMode } from './terminal-rendering';
import type { PredictionMode } from './terminal-prediction';
import type { Layout } from './workspace';

export function Dialog({ title, children, close, busy, className = '', focusInput = true }: { title: string; children: ReactNode; close: () => void; busy?: boolean; className?: string; focusInput?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    const input = dialog.querySelector('input:not([type=range]):not([type=checkbox])');
    if (focusInput && !(practicing && mobile) && input instanceof HTMLInputElement) { input.focus(); input.select(); }
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className={`app-dialog ${className}`} aria-label={title} onCancel={event => {
    event.preventDefault(); event.stopPropagation();
    if (!busy) close();
  }}>
    <header><h2>{title}</h2><button className="icon" disabled={busy} aria-label="关闭" onClick={close}><X size={18}/></button></header>
    {children}
  </dialog>;
}

interface Tools {
  onGuide?: () => void;
  activity: ReactNode;
  server: string;
  scope: string;
  terminalId?: string;
  remote: boolean;
  files: () => void;
  forwards: () => void;
  monitor: () => void;
  layout: Layout;
  setLayout: (layout: Layout) => void;
  removePane: () => void;
  renderer: RendererMode;
  setRenderer: (value: RendererMode) => void;
  idleMinutes: number;
  setIdleMinutes: (minutes: number) => void;
  lowLatency: boolean;
  setLowLatency: (value: boolean) => void;
  shade: number;
  setShade: (value: number) => void;
  fontSize: number;
  setFontSize: (size: number) => void;
  mode: PredictionMode;
  setMode: (mode: PredictionMode) => void;
  onReturn: () => void;
}

const layouts = [
  ['single', '单屏', Square, '保留当前会话，返回单屏'],
  ['columns', '左右分屏', Columns2, '在当前窗口右侧新增一个分屏'],
  ['rows', '上下分屏', Rows2, '在当前窗口下方新增一个分屏'],
  ['grid', '网格', Grid2X2, '平铺已有分屏'],
  ['remove', '减少分屏', Minus, '移除当前分屏，保留会话和标签'],
] as const;

export function TerminalTools(props: Tools) {
  const { glassActive } = useTerminalAppearance();
  const [settings, setSettings] = useState(false);
  const [choosingLayout, setChoosingLayout] = useState(false);
  const LayoutIcon = layouts.find(([value]) => value === props.layout)![2];
  function layoutButtons(compact: boolean) {
    return layouts.map(([value, label, Icon, title]) => <button key={value} title={title} aria-label={label}
      className={compact ? 'secondary' : undefined}
      disabled={props.layout === 'single' && (value === 'remove' || value === 'grid')}
      aria-pressed={value === 'single' || value === 'grid' ? props.layout === value : undefined}
      onClick={() => {
        setChoosingLayout(false);
        if (value === 'remove') props.removePane();
        else props.setLayout(value);
        props.onReturn();
      }}><Icon size={compact ? 16 : 15}/>{compact && label}</button>);
  }
  return <div className="layout-toolbar">
    {!mobile && <button className="attach-files" title="发文件给 AI" aria-label="发文件给 AI"
      disabled={!props.terminalId} onClick={() => openTerminalFiles(props.terminalId!)}><Paperclip size={16}/><span>发文件给 AI</span><small>附件</small></button>}
    <button title="SFTP 文件" aria-label="SFTP 文件" disabled={!props.remote} onClick={props.files}><FolderOpen size={16}/><span>SFTP 文件</span><small>文件</small></button>
    <button title="端口转发" aria-label="端口转发" disabled={!props.remote} onClick={props.forwards}><Network size={16}/><span>端口转发</span><small>转发</small></button>
    <button title="资源监控" aria-label="资源监控" disabled={!props.remote} onClick={props.monitor}><Activity size={17}/><span>资源监控</span><small>监控</small></button>
    <button title="复制模式 (Ctrl+Shift+Space)" aria-label="复制模式" disabled={!props.terminalId} onClick={() => openCopyMode(props.terminalId!)}><Copy size={16}/><span>复制模式</span><small>复制</small></button>
    <button title="剪贴板历史 (Ctrl+Shift+H)" aria-label="剪贴板历史" disabled={!props.terminalId}
      onClick={() => window.dispatchEvent(new CustomEvent('nohop:history', { detail: props.terminalId }))}><ClipboardList size={16}/><small>历史</small></button>
    {props.activity}
    <button className="layout-picker" title="终端布局" aria-label="终端布局" onClick={() => setChoosingLayout(true)}><LayoutIcon size={16}/><small>布局</small></button>
    {choosingLayout && <Dialog title="终端布局" close={() => setChoosingLayout(false)}>
      <div className="layout-options">{layoutButtons(true)}</div>
    </Dialog>}
    <div className="segments" role="group" aria-label="终端布局">{layoutButtons(false)}</div>
    <button aria-label="终端设置" title="终端设置" onClick={() => setSettings(true)}><Settings2 size={17}/><span>终端设置</span><small>设置</small></button>
    {settings && <Dialog title="终端设置" close={() => { setSettings(false); props.onReturn(); }}>
      <div className="settings">
        {props.onGuide && <button className="secondary" onClick={() => { setSettings(false); props.onGuide?.(); }}>使用引导</button>}
        <ThemePicker/>
        <AppearanceSettings/>
        <div>终端字号<span className="stepper">
          <button className="icon" disabled={props.fontSize <= 10} aria-label="缩小字号" onClick={() => props.setFontSize(props.fontSize - 1)}><Minus size={15}/></button>
          <output>{props.fontSize} px</output>
          <button className="icon" disabled={props.fontSize >= 26} aria-label="放大字号" onClick={() => props.setFontSize(props.fontSize + 1)}><Plus size={15}/></button>
        </span></div>
        {import.meta.env.MODE !== 'android' && <label>远程输入预测<select aria-label="输入预测" value={props.mode} onChange={event => props.setMode(event.target.value as PredictionMode)}>
          <option value="auto">自动</option><option value="off">关闭</option>
        </select></label>}
        <label>后台标签自动关闭<select aria-label="后台标签自动关闭" value={props.idleMinutes} onChange={event => props.setIdleMinutes(Number(event.target.value))}>
          {closeMinutes.map(n => <option value={n} key={n}>{n ? n + ' 分钟' : '永不关闭'}</option>)}
        </select></label>
        <small>从上次切走开始计时。仅关闭标签，保留会话。可见分屏和独立窗口不计时。</small>
        <label>终端渲染<select value={props.renderer} onChange={event => props.setRenderer(event.target.value as RendererMode)}>
          <option value="auto">自动检测</option><option value="dom">DOM 兼容模式</option><option value="webgl">WebGL 加速</option>
        </select></label>
        <label>终端背景<select value={props.lowLatency ? 'solid' : 'image'} onChange={event => props.setLowLatency(event.target.value === 'solid')}>
          <option value="solid">{glassActive ? '跟随页面' : '极速纯色'}</option><option value="image">晚霞壁纸</option>
        </select></label>
        {!props.lowLatency && <label>背景遮罩<input type="range" min="15" max="90" value={props.shade} onChange={event => props.setShade(Number(event.target.value))}/><output>{props.shade}%</output></label>}
        <CopySettings key={props.scope} scope={props.scope} server={props.server}/>
        <small>{practicing ? '设置仅在本次练习中生效。' : '设置自动保存在当前设备。'}</small>
      </div>
    </Dialog>}
  </div>;
}
