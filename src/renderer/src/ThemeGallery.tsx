import { profiles, defaultProfile, type Profile } from './visual-profile';
export function ThemeGallery({ profile: p, light, update }: {
  profile: Profile; light: boolean; update: (value: Partial<Profile>, origin?: HTMLElement) => void;
}) {
  return <details className="theme-gallery">
    <summary>主题库与自定义　<small>{p.theme}</small></summary>
    <div className="theme-grid">
      {Object.entries(profiles).map(([name, a]) => <button key={name} type="button"
        aria-pressed={p.theme === name} onClick={e => update({ theme: name as Profile['theme'], accent: '', backdrop: '' }, e.currentTarget)}>
        <i style={{ background: 'linear-gradient(120deg,' + a[2] + ',' + a[3] + ')' }}><b style={{ background: a[0] }}/></i>{name}
      </button>)}
    </div>
    <label>强调色<input type="color" value={p.accent || profiles[p.theme][light ? 1 : 0]}
      onChange={e => update({ accent: e.target.value })}/></label>
    <label>背景色<input type="color" value={p.backdrop || profiles[p.theme][2]}
      onChange={e => update({ backdrop: e.target.value })}/></label>
    {([['opacity', '玻璃不透明度', 35, 95], ['radius', '面板圆角', 0, 26], ['motion', '动效强度', 0, 150]] as const)
      .map(([key, label, min, max]) => <label key={key}>{label}
        <input type="range" min={min} max={max} value={p[key]} onChange={e => update({ [key]: Number(e.target.value) })}/>
        <output>{p[key]}{key === 'radius' ? 'px' : '%'}</output></label>)}
    <button className="secondary" onClick={() => update({ ...defaultProfile, bottom: p.bottom, haptics: p.haptics })}>还原主题与性能设置</button>
  </details>;
}
