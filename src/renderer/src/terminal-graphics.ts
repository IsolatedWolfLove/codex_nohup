import { WebglAddon } from '@xterm/addon-webgl';
import type { Terminal } from '@xterm/xterm';
import type { RendererMode } from './terminal-rendering';

// WebGL only helps when the WebView renders it on the GPU. Many Linux WebKitGTK
// builds expose WebGL2 through software rasterizers (llvmpipe/swiftshader), where
// it is slower than xterm's DOM renderer. Detect that once and fall back to DOM.
let webglHardwareChecked = false;
let webglHardware = false;
function hardwareAcceleratedWebgl(): boolean {
  if (webglHardwareChecked) return webglHardware;
  webglHardwareChecked = true;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { depth: false, antialias: false, failIfMajorPerformanceCaveat: true });
    if (!gl) return (webglHardware = false);
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL) || '') : '';
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    // Unknown renderer (string hidden): stay on the proven DOM renderer.
    webglHardware = renderer !== '' && !/swiftshader|llvmpipe|software|basic render|mesa offscreen/i.test(renderer);
  } catch { webglHardware = false; }
  return webglHardware;
}

// The terminal owns the scrollback and input. Only the WebGL addon is
// replaced when the renderer preference or visibility changes.
export function bindTerminalGraphics(
  terminal: Pick<Terminal, 'loadAddon'>,
  isVisible: () => boolean,
  onContextLoss: () => void,
) {
  let webgl: WebglAddon | null = null;
  let failed: RendererMode | null = null;
  const dispose = () => {
    const previous = webgl;
    webgl = null;
    previous?.dispose();
  };
  const update = (mode: RendererMode) => {
    if (failed !== mode) failed = null;
    if (!isVisible() || mode === 'dom' ||
        (mode === 'auto' && !hardwareAcceleratedWebgl())) {
      dispose();
      return;
    }
    if (webgl || failed === mode) return;
    try {
      const addon = new WebglAddon();
      webgl = addon;
      addon.onContextLoss(() => {
        if (webgl !== addon) return;
        failed = mode;
        dispose();
        onContextLoss();
      });
      terminal.loadAddon(addon);
    } catch {
      failed = mode;
      dispose();
    }
  };
  return { update, dispose };
}
