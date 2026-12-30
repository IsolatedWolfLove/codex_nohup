import { createRoot } from 'react-dom/client';
import '@xterm/xterm/css/xterm.css';
import '../styles.css';
import '../appearance.css';
import { mobile, guideAction, practiceChapter as id } from '../guide/events';
import { PracticeFields } from '../guide/fields';
import { exampleFields } from './scenario';
import { desktop } from '../desktop-api';
import { AppearanceProvider } from '../Appearance';
import { App } from '../App';
import { createPractice } from './adapter';
import { home } from './shell';

// This entry point never installs Wails. All singletons (including transfer
// and forwarding stores) belong to this document and use the same local API.
const params = new URLSearchParams(location.search);
const step = params.get('step') || '';
const sim = createPractice(id, step, innerWidth < 640 && innerHeight > 430, guideAction);
Object.defineProperty(window, 'localStorage', { value: sim.storage });
Object.assign(desktop, sim.api);
window.runtime = { EventsOn: () => () => {} };
const root = document.documentElement;
root.classList.toggle('android', mobile);
sim.storage.setItem('nohop.theme', params.get('theme') === 'light' ? 'light' : 'dark');
if (params.has('still')) sim.storage.setItem('nohop.buttonEffects', 'simple');
function resize() {
  root.style.setProperty('--app-height', innerHeight + 'px');
  root.classList.toggle('short-screen', (mobile || matchMedia('(pointer: coarse)').matches) && innerHeight <= 420);
}
resize();
window.addEventListener('resize', resize);
// Never navigate the frame to a file dropped from outside the app.
document.addEventListener('dragover', event => event.preventDefault());
document.addEventListener('drop', event => event.preventDefault());
document.addEventListener('nohop:practice-loss', sim.loseConnection);
const app = createRoot(document.getElementById('root')!);
const sampleDownload = id === 9 && ['queue', 'pause'].includes(step) ? home + '/reports/notes.txt' : undefined;
app.render(<PracticeFields value={exampleFields(id)}>
  <AppearanceProvider><App sampleDownload={sampleDownload}/></AppearanceProvider>
</PracticeFields>);
root.dataset.practice = 'ready';
window.addEventListener('pagehide', () => { app.unmount(); sim.dispose(); }, { once: true });
