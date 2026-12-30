import { mobile } from './events';

// Paths run from the outside in. If a dialog has been closed or a lesson was
// resumed, highlight the nearest available control that leads back to the step.
export interface Step {
  id: string;
  title: string;
  hint: string;
  path: string[];
  action?: string;
  check?: string;
  input?: boolean;
  drag?: boolean;
}
export interface Chapter { title: string; scope: string; steps: Step[] }
export const titles = [
  'SSH 主机配置与连接', '远端会话与断线恢复', '会话命名与分组', '分屏与工作区快照',
  '连接诊断与终端设置', 'Codex 状态与提醒', '终端历史与命令复用', 'Codex 附件与路径引用',
  'SFTP 文件管理', 'SSH 端口转发', 'Android 密钥与会话接续', 'Android 自定义快捷键',
];
export const numberOf = (id: number) => String(id).padStart(2, '0');
const guide = (name: string) => '[data-guide="' + name + '"]';
const label = (name: string) => '[aria-label="' + name + '"]';
const step = (id: string, title: string, hint: string, path: string[], options?: Partial<Step>): Step =>
  ({ id, title, hint, path, ...options });
const terminal = ['.terminal-pane.focused .terminal-surface'];
const host = guide('host');
const session = guide('session');
const settings = label('终端设置');
const close = 'dialog[open] > header ' + label('关闭');
const overview = label('会话总览');
const layouts = guide('layouts');
const tools = label('自定义快捷键');
const copy = label('复制模式');
const history = label('历史回放');
const cards = '.output-actions ' + guide('cards');
const edit = label('标签命名与分组');
const files = label('SFTP 文件');
const forwards = label('端口转发');
const report = '.files-name[title$="/reports"]';
const file = '.files-name[title$="/notes.txt"]';
const attachment = label('发文件给 AI');
const quick = '.entry-points .primary';
const compose = label('多行输入');
const wheel = label('拇指轮盘');
const enter = { action: 'enter' };
const connection = { action: 'connected' };
const opened = { action: 'opened' };
const shortcuts = [tools, guide('ctrl-u'), '.shortcuts-modal:has([data-guide=ctrl-u][aria-pressed=true]) footer .primary'];
const running = '.forward-row';
const server = (name: string) => '.host-card[title^="' + name + ' "]';

// The real route never writes to a terminal or assumes that the example
// endpoints, keys, files or commands exist on a user's machine.
export function chapter(id: number, real = false): Chapter {
  const text = (demo: string, live: string) => real ? live : demo;
  const dev = real ? host : server('dev-server');
  const web = real ? host : server('web-server');
  const first = titles[id - 1];
  const lesson = (scope: string, ...steps: Step[]): Chapter => ({ title: first, scope, steps });
  const openOverview = () => step('overview', '打开会话总览', '点击标签栏的「会话总览」。', [overview]);
  const openLayouts = () => step('layouts', '查看快照', '在工作区中选择「工作区快照」。', [overview, layouts]);
  const send = (action: string) => real ? enter : { action };
  const submit = mobile && !real ? [guide('enter')] : terminal;
  switch (id) {
    case 1: return lesson('仅校验示例指纹，不写入 SSH 配置。',
      step('save', '保存主机别名', text('核对预填的 ssh demo@dev-server 和别名 dev-server，点「仅保存」。', '填写自己的 SSH 命令和新别名，点击「仅保存」。将修改本机 SSH 配置。'),
        [guide('add'), '.host-form input[name=command]'], { action: 'host-saved' }),
      step('search', '搜索已保存的主机', text('已按 dev 筛选，请核对下方的主机卡片。', '在搜索框输入刚保存的别名。'), [label('搜索 SSH 主机')], real ? { input: true } : { check: '已找到 dev-server' }),
      step('pin', '置顶主机', '点击主机卡片右上角的图钉。置顶主机会排在列表前面。', [text(label('置顶 dev-server'), '.pin-host[aria-pressed=false]')]),
      step('connect', '发起 SSH 连接', text('点击 dev-server 主机卡片。', '确认地址和用户后，点击自己的主机卡片。'), [dev]),
      step('trust', '核对主机指纹', text('确认示例指纹为 SHA256:DEMO-dev-2841，再点击「信任并连接」。', '通过可信渠道核对指纹。一致时才信任并完成认证。已信任的主机会直接连接。'),
        [dev, '.auth-form .primary'], connection));
    case 2: return lesson('进程和断线记录仅在本次练习中保留。',
      step('new', '新建远端会话', '选择已连接的服务器，点击「新建会话」。', [guide('new')]),
      step('create', '创建并进入', '确认未使用的会话名称和工作目录，点击「创建并进入」。', [guide('new'), guide('create')], opened),
      step('monitor', '持续采样', text('已填入 ./monitor.sh。按回车开始采样，每两秒输出一次进程号、时间和 CPU 使用率。', '在可安全断开的测试主机上输入 top 并回车，记下一个持续运行的 PID。'), submit, send('sampling')),
      step('disconnect', '断开服务器连接', '记下进程号，点击服务器旁的「断开连接」。该主机的所有标签会关闭，持久会话仍保留。', [label('断开连接')], { action: 'disconnected' }),
      step('reconnect', '重新连接服务器', text('等待几秒，再点击 dev-server。采样在断线期间继续。', '等待几秒，重新连接同一台服务器。'), [dev], connection),
      step('attach', '恢复标签', '在会话列表中点击刚创建的会话，重新进入原终端。', [session], opened),
      step('pid', '核对进程号', text('检查时间序列，选择断开前后保持不变的 PID。', '与断开前的 PID 对照，确认原进程仍在运行。'), terminal, { check: real ? '已核对进程' : 'pid' }),
      step('stop', '停止采样', (mobile ? '点按快捷栏的 Ctrl+C，' : '按 Ctrl+C，') + text('停止采样并返回命令提示符。', '退出 top，保留当前会话。'), [terminal[0], guide('interrupt')], { action: 'interrupt' }));
    case 3: return lesson('项目会话和备注仅用于练习。',
      step('rename', '为标签命名', '点击当前标签中的铅笔图标。', [edit]),
      step('label', '保存标签名', text('已填入「构建」。点击「保存」，远端会话名称保持不变。', '填写便于识别的标签名，例如「构建」，再保存。远端会话名称保持不变。'), [edit, text('.tab-editor .primary', '.tab-editor input')], { action: 'renamed' }),
      step('switch', '切换会话', '点击标签栏中的「切换会话」。', [label('切换会话')]),
      step('search', '按项目搜索', text('已按 project 筛选，请核对匹配的会话。', '输入会话名或标签名的一部分。'), [label('切换会话'), '.session-switcher input'], real ? { input: true } : { check: '已找到项目会话' }),
      step('visit', '进入搜索结果', '选择一个匹配的会话。', [label('切换会话'), '.session-switcher ' + session]),
      step('group', '批量分组', '在服务器侧栏中点击「分组」。', [label('对话分组')]),
      step('assign', '创建项目分组', text('点「全选」，核对分组名「项目」，再点「创建分组」。', '勾选至少两个会话，填写分组名并保存。新分组默认折叠。'),
        [label('对话分组'), ...(real ? ['.conversation-list'] : ['.conversation-summary button', '.conversation-groups .primary'])], { action: 'grouped' }));
    case 4: return lesson('两台主机分别运行构建任务和请求日志。',
      ...(real ? [step('pair', '选择两个会话', '打开两个会话，在「会话总览」中点击「分屏」，依次选择两个会话。', [overview, '.studio-options .primary'], { action: 'paired' })] : []),
      step('resize', '调整分屏比例', '拖动两个终端之间的分隔线，或选中后用方向键调整。', ['.pane-divider'], { drag: true, action: 'resized' }),
      openOverview(), openLayouts(),
      step('snapshot', '保存当前布局', text('名称已填入「构建与日志」。点「保存快照」记录当前布局。', '输入快照名称并点击「保存快照」。快照记录主机、会话和分屏布局。'), [overview, layouts, text('.workspace-studio form.studio-options .primary', label('快照名称'))], { action: 'snapshot' }),
      step('close', '返回终端', '关闭工作区窗口，准备更改布局。', [overview, close]),
      step('remove', '移出一个分屏', '点击分屏标题右侧的关闭按钮。标签仍会保留。', ['.pane-title button[aria-label^="移出分屏"]']),
      step('restore', '恢复工作区快照', '打开「会话总览」中的「工作区快照」，点击刚才保存的快照旁的「恢复」。', [overview, layouts, guide('restore')]));
    case 5: return lesson('超时、320 ms 延迟和 CPU 高负载均为模拟值。',
      ...(real ? [] : [
        step('timeout', '识别连接超时', '点击 web-server，观察建立网络连接时出现的超时提示。', [web], { action: 'timeout' }),
        step('retry', '重试连接', '确认超时发生在网络连接阶段，再次点击 web-server。', [web], connection),
      ]),
      step('resources', '区分延迟与负载', '查看服务器的 SSH 往返延迟，然后打开「资源监控」。', [label('资源监控')]),
      step('load', '查看主机负载', text('检查 CPU 使用率和负载。CPU 接近满载也会影响终端响应。核对后关闭监控。', '查看 CPU、负载和内存占用后，关闭资源监控。'), [label('资源监控'), '.resource-monitor ' + label('关闭')]),
      step('settings', '打开终端设置', '从工具栏进入「终端设置」。', [settings]),
      step('font', '调整终端字号', '按需放大或缩小字号，查看终端文字变化。', [settings, '.stepper button:enabled']),
      step('finish', '返回工作区', '关闭设置窗口，查看调整后的终端。', [settings, close]));
    case 6: return lesson('仅展示应用内状态，不安装脚本或请求系统权限。',
      step('codex', '观察 Codex 工作状态', text('已填入 codex。按回车启动，观察标签中的工作状态。', '请使用已启用 Codex 集成的测试会话。提交一项需要确认的任务。'), submit, send('working')),
      step('waiting', '定位等待输入的会话', '等待灵动岛出现待确认数量，点击该数字回到会话。', ['.island-toggle', '.island-waiting']),
      step('confirm', '处理等待输入', text('核对模拟请求。已填入 y，可改为 n 拒绝。按回车提交。', '核对请求，按实际需要允许或拒绝。等待本轮结束。'), submit, send('answered')),
      step('feed', '查看执行结果', '点击工具栏的通知铃铛。', [label('AI 工具集成与通知')]),
      step('records', '查看通知记录', '点击「通知记录」，核对等待输入与本轮结束的状态。', ['.feed-bell', guide('records')]),
      step('review', '返回对应会话', '点击通知记录中的一条消息，定位该会话。', ['.feed-bell', guide('records'), '.feed-list > button']));
    case 7: return lesson('示例构建命令仅生成模拟输出。',
      step('copy', '进入复制模式', '在含构建日志的终端点击「复制模式」。', [copy]),
      step('history', '打开终端历史', '点击「历史回放」，按输出顺序查看日志。', [copy, history]),
      step('error', '定位构建错误', '点击「报错」，定位失败的构建记录。', [copy, history, '.output-actions .bad']),
      step('cards', '查看命令卡片', '切换到「命令卡片」，核对产生错误的命令。', [copy, history, cards]),
      step('reuse', '复用历史命令', '在对应的命令卡片中点击「重新执行」，先检查待执行内容。', [copy, history, cards, guide('reuse')]),
      step('correct', '修改并核对命令', text('已将 buld 改为 build。核对 npm run build，点击「确认执行」。', '编辑命令，检查当前会话和光标位置，确认安全后选择「仅填入」。'),
        [copy, history, cards, guide('reuse'), text('[aria-label="核对历史命令"] .primary', label('待执行命令'))], { action: text('built', 'filled') }));
    case 8: return lesson('使用内置附件，无需读取设备文件或连接 Codex。',
      step('pick', '选择 Codex 附件', text('点击「发文件给 AI」，查看内置的示例报告。', '确认当前终端正在等待 Codex 输入，再选择允许上传的文件。'), [attachment]),
      step('upload', '上传并插入路径', '核对目标会话和文件名，点击「上传并插入」。此时只填入路径。', [attachment, '.photo-dialog footer .primary'], { action: 'inserted' }),
      step('send', '确认发送', text('检查附件路径和预填的问题，按回车发送。', '检查引号中的路径，补充问题，再按回车发送。'), submit, send('sent')));
    case 9: return lesson('编辑和传输仅操作内存中的示例文件。',
      step('files', '打开 SFTP 文件', '点击工具栏中的「SFTP 文件」。', [files]),
      step('dir', '进入目录', text('点击 reports 目录。', '选择存放测试文件的目录。'), [files, text(report, guide('directory'))]),
      step('file', '预览文本', text('打开 notes.txt 查看报告。', '打开一份可以安全修改的文本文件。'), [files, report, text(file, guide('file'))]),
      step('edit', '编辑文件', '点击预览窗口中的「编辑」。', [files, report, file, guide('edit-file')]),
      step('save', '保存修改', text('示例状态已改为 reviewed。核对内容后点击「保存」。', '修改一行文字，点击「保存」。'), [files, report, file, guide('edit-file'), text('.preview-actions .primary', '.text-editor')], { action: 'file-saved' }),
      step('download', '下载文件', '点击预览窗口中的「下载」，将文件加入传输队列。', [files, report, file, guide('download')]),
      step('queue', '打开传输中心', '点击传输进度，查看当前任务。', [files, '.transfer-summary, .files-header .transfer-button']),
      step('pause', '暂停传输', '点击任务旁的「暂停」，保留已传输的部分。', [files, '.transfer-summary, .files-header .transfer-button', guide('pause')]),
      step('resume', '继续传输', '点击「继续传输」，观察进度从暂停处继续。', [files, '.transfer-summary, .files-header .transfer-button', guide('resume')]),
      step('ready', '核对传输状态', '等待任务变为「待保存」，然后关闭传输中心。', [files, '.transfer-summary, .files-header .transfer-button', '.transfer-item', 'dialog:has(.transfer-item.ready) > header [aria-label=关闭]']));
    case 10: return lesson('不占用端口，不建立 TCP 连接。',
      step('forwards', '打开端口转发', '在工具栏选择「端口转发」。', [forwards]),
      step('start', '配置本地转发', text('核对 127.0.0.1:8080 到 127.0.0.1:80，点击「启动转发」。', '确认本机回环地址、空闲端口和获准访问的目标，再启动转发。将实际监听端口。'), [forwards, text('.forward-form .primary', '.forward-form')], { action: 'forward-started' }),
      step('loss', '检查监听状态', text('确认规则显示「监听中」，然后模拟一次连接中断。', '确认规则显示「监听中」。如需验证恢复，可在测试环境重连同一主机。'), [forwards, running], { check: real ? '已检查监听' : 'loss' }),
      step('return', '验证规则恢复', '在同一主机重新打开「端口转发」，点击「刷新」检查规则。', [forwards, label('刷新转发列表')]),
      step('stop', '停止转发', '确认规则恢复监听后，停止本次创建的转发。停止后将移除已保存的规则。', [forwards, '.forward-row button[aria-label^="停止"]'], { action: 'forward-stopped' }));
    case 11: return lesson('示例密钥和跨设备接续仅在本机模拟。',
      step('keys', '打开密钥管理', '在连接中心点击「密钥管理」。', ['.entry-points button:not(.primary)']),
      step('inspect', '检查密钥', text('核对 demo_ed25519 示例密钥，关闭密钥管理。请勿输入真实私钥。', '确认已配置需要的密钥，关闭密钥管理。请妥善保管私钥。'), ['.entry-points button:not(.primary)', '.key-manager-header button']),
      step('quick', '选择临时链接', '打开「临时链接」，使用 SSH 命令连接。', [quick]),
      step('auth', '使用本机密钥', text('核对预填的命令和示例密钥 demo_ed25519，再点击「连接」。', '填写自己的 SSH 命令，选择对应的本机密钥并连接。'), [quick, '.manual-form input[name=command]'], connection),
      step('session', '接续远端会话', text('选择 project-mobile，查看另一台设备留下的输出。', '选择已在其他设备创建的远端会话。'), [session], opened),
      step('wheel', '打开拇指轮盘', '点按快捷栏的轮盘按钮。', [wheel]),
      step('key', '滑动选择按键', '从轮盘中心滑向顶部的 ↑ 后松开，或直接点按 ↑，调出上一条命令。', [wheel, '.wheel-hub'], { drag: true, action: 'wheel-key' }),
      step('clear', '清空输入行', '点按快捷栏的 Ctrl+C，清空调出的命令。', [guide('interrupt')], { action: 'interrupt' }),
      step('compose', '打开多行输入', '点击快捷栏左侧的多行输入按钮。', [compose]),
      step('draft', '编辑两行命令', text('已分行填入 pwd 和 ls。点「发送」查看预览。', '分两行输入 pwd 和 ls，点击「发送」查看预览。'), [compose, text('.composer footer .primary', '.composer textarea')], { action: 'draft' }),
      step('send', '核对后发送', text('核对目标会话和命令，点「确认发送」。换行可能直接执行命令。', '核对目标会话和分行输入的 pwd 与 ls，点击「发送」后再「确认发送」。换行可能直接执行命令。'), [compose, '.composer textarea', '.composer pre + p + footer .primary'], { action: 'composed' }));
    default: return lesson('快捷键仅用于本次练习，不修改设备上的快捷栏。',
      step('tools', '打开自定义快捷键', '横向滑动终端快捷栏，点击末尾的「设置」。', [tools]),
      step('ctrl', '选择 Ctrl+U', '在常用组合中点按 Ctrl+U。', [tools, guide('ctrl-u')]),
      step('add', '保存组合按键', '核对当前组合为 Ctrl+U，点击「添加到快捷栏」。', shortcuts, { action: 'added-ctrl' }),
      step('press', '清空当前输入行', '点击新添加的 Ctrl+U，清空光标前的文字。', [tools, guide('clear-line')], { action: 'clear-line' }),
      step('text', '添加常用文本', '再次打开快捷键设置，选择「常用文本」。', [tools, guide('text-key')]),
      step('save', '保存报告命令', text('核对 ls reports 和「发送后回车」，点「添加到快捷栏」。', '确认当前为 shell，添加 ls reports，勾选「发送后回车」。'), [tools, guide('text-key'), text('.shortcuts-modal:has(textarea) footer .primary', '.shortcuts-modal textarea')], { action: 'added-reports' }),
      step('run', '运行报告命令', '在快捷栏点击新建的报告命令。', [tools, guide('reports')], send('reports')),
      step('review', '查看报告', text('核对 reports 目录中的 notes.txt 和 build.log。', '查看终端输出。若当前目录没有 reports，将显示对应的错误。'), terminal, { check: '已查看输出' }));
  }
}
