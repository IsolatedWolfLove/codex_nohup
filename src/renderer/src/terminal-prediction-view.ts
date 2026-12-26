import type { Terminal } from '@xterm/xterm';
import { bindTerminalInput } from './terminal-input';
import { TerminalPredictor, terminalInputWriter, type EchoScreen } from './terminal-prediction';

export function captureEchoScreen(terminal: Terminal): EchoScreen {
  const buffer = terminal.buffer.active;
  const line = buffer.getLine(buffer.baseY + buffer.cursorY);
  let hidden = false;
  const cells = Array.from({ length: terminal.cols }, (_, x) => {
    const cell = line?.getCell(x);
    hidden ||= !!cell?.isInvisible();
    const width = cell?.getWidth() ?? 1;
    return { text: cell?.getChars() || (width === 0 ? '' : ' '), width };
  });
  return {
    cells, x: buffer.cursorX, y: buffer.cursorY, baseY: buffer.baseY,
    cols: terminal.cols, buffer: buffer.type,
    editable: !!line && !hidden && buffer.viewportY === buffer.baseY &&
      !terminal.modes.insertMode && terminal.modes.wraparoundMode &&
      // Unicode customization is a proposed API. Without it, xterm 6 uses
      // Unicode 6; never access the guarded getter on a default Terminal.
      (!terminal.options.allowProposedApi || terminal.unicode.activeVersion === '6'),
  };
}

export function bindTerminalPrediction(
  terminal: Terminal, surface: HTMLElement,
  send: (data: string) => Promise<void>, fail: (error: unknown) => void,
  isVisible: () => boolean,
) {
  const predictor = new TerminalPredictor();
  predictor.setEnabled(false);
  const layer = document.createElement('div');
  layer.className = 'terminal-prediction';
  layer.setAttribute('aria-hidden', 'true');
  surface.append(layer);
  let disposed = false;
  let stopped = false;
  let enabled = false;
  let userInput = false;
  let parsing = 0;
  let timeout: ReturnType<typeof setTimeout> | undefined;

  const screen = surface.querySelector<HTMLElement>('.xterm-screen');
  const cursor = document.createElement('span');
  cursor.className = 'terminal-predicted-cursor';
  const mask = document.createElement('span');
  mask.className = 'terminal-prediction-mask';
  const tiles: HTMLSpanElement[] = [];
  const paint = () => {
    if (disposed) return;
    const overlay = enabled && !ime.composing && isVisible() ? predictor.overlay() : null;
    if (!overlay || !screen) {
      if (layer.firstChild) {
        layer.replaceChildren();
        tiles.length = 0;
        surface.classList.remove('has-prediction');
      }
      return;
    }
    // Measure once per burst. xterm resizes clear the prediction. Position tiles
    // relative to the screen so appending another glyph needs no layout read.
    if (!layer.firstChild) {
      const bounds = screen.getBoundingClientRect();
      const parent = surface.getBoundingClientRect();
      Object.assign(layer.style, {
        left: `${bounds.left - parent.left}px`, top: `${bounds.top - parent.top}px`,
        width: `${bounds.width}px`, height: `${bounds.height}px`,
        fontFamily: terminal.options.fontFamily, fontSize: `${terminal.options.fontSize}px`,
        fontWeight: String(terminal.options.fontWeight),
        lineHeight: `${bounds.height / terminal.rows}px`,
      });
      layer.style.setProperty('--cell-bg', terminal.options.allowTransparency ? 'var(--terminal)' : terminal.options.theme?.background ?? 'var(--terminal)');
      layer.append(mask, cursor);
      surface.classList.add('has-prediction');
    }
    const place = (node: HTMLElement, x: number, width = 1) => {
      node.style.left = `${100 * x / terminal.cols}%`;
      node.style.top = `${100 * overlay.y / terminal.rows}%`;
      node.style.width = `${100 * width / terminal.cols}%`;
      node.style.height = `${100 / terminal.rows}%`;
    };
    while (tiles.length > overlay.cells.length) tiles.pop()!.remove();
    overlay.cells.forEach((cell, index) => {
      if (!tiles[index]) {
        const tile = document.createElement('span');
        tile.className = 'terminal-predicted-cell';
        tiles.push(tile);
        layer.append(tile);
      }
      const tile = tiles[index];
      if (tile.textContent !== cell.text) tile.textContent = cell.text;
      place(tile, cell.x, cell.width);
    });
    // Mask a TUI's inverse-space cursor after a speculative backspace.
    const actual = terminal.buffer.active;
    const cursorCell = actual.getLine(actual.baseY + actual.cursorY)?.getCell(actual.cursorX);
    mask.hidden = actual.cursorX === overlay.x || actual.cursorX >= terminal.cols ||
      !!cursorCell?.getChars().trim() ||
      overlay.cells.some(cell => actual.cursorX >= cell.x && actual.cursorX < cell.x + cell.width);
    if (!mask.hidden) place(mask, actual.cursorX);
    place(cursor, overlay.x);
  };
  const armTimeout = () => {
    clearTimeout(timeout);
    const deadline = predictor.deadline;
    if (deadline !== null) timeout = setTimeout(() => {
      predictor.expire(performance.now()); paint(); armTimeout();
    }, Math.max(1, deadline - performance.now()));
  };
  const reset = (waitForOutput = false) => {
    predictor.reset(waitForOutput); clearTimeout(timeout); paint();
  };
  const writer = terminalInputWriter(send, error => { reset(true); fail(error); });
  const markUserInput = () => {
    userInput = true;
    queueMicrotask(() => { userInput = false; });
  };
  const keydown = (event: KeyboardEvent) => {
    markUserInput();
    if (event.ctrlKey || event.altKey || event.metaKey ||
        (event.key.length !== 1 && !['Backspace', 'Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(event.key))) reset(true);
  };
  const textInput = (inputType: string) => {
    if (inputType === 'insertFromPaste') { reset(true); return; }
    markUserInput();
  };
  const paste = () => reset(true);
  const leave = () => reset();
  const ime = bindTerminalInput(terminal, surface, { keydown, textInput, repaint: paint });
  surface.addEventListener('paste', paste, true);
  surface.addEventListener('wheel', paste, true);
  surface.addEventListener('touchstart', paste, true);
  surface.addEventListener('focusout', leave, true);
  const visibility = () => { if (document.visibilityState !== 'visible') leave(); };
  document.addEventListener('visibilitychange', visibility);

  const input = terminal.onData(data => {
    // DSR and device replies also use onData. They must be sent, but must not
    // enter the predictor or establish that a program echoes user input.
    // Start the PTY write before reading cells or updating the preview.
    writer.write(data);
    if (userInput && enabled) {
      userInput = false;
      if (!ime.composing && !parsing && isVisible()) predictor.input(data, captureEchoScreen(terminal), performance.now());
      else predictor.reset(true);
      paint(); armTimeout();
    }
  });
  const key = terminal.onKey(markUserInput);
  const resize = terminal.onResize(() => reset());
  const scroll = terminal.onScroll(() => reset());
  const buffer = terminal.buffer.onBufferChange(() => reset());

  return {
    setEnabled(value: boolean) {
      enabled = value && !stopped; predictor.setEnabled(enabled); paint(); armTimeout();
    },
    reset,
    stop() {
      stopped = true; enabled = false;
      writer.dispose(); predictor.setEnabled(false); reset(true);
    },
    write(data: Uint8Array, parsed?: () => void) {
      if (disposed) return;
      parsing++;
      terminal.write(data, () => {
        if (disposed) return;
        parsing--;
        parsed?.();
        if (enabled && predictor.needsObservation) {
          predictor.observe(captureEchoScreen(terminal), performance.now());
          paint(); armTimeout();
        }
      });
    },
    dispose() {
      disposed = true;
      clearTimeout(timeout); writer.dispose(); predictor.reset();
      input.dispose(); key.dispose(); resize.dispose(); scroll.dispose(); buffer.dispose();
      ime.dispose();
      surface.removeEventListener('paste', paste, true);
      surface.removeEventListener('wheel', paste, true);
      surface.removeEventListener('touchstart', paste, true);
      surface.removeEventListener('focusout', leave, true);
      document.removeEventListener('visibilitychange', visibility);
      surface.classList.remove('has-prediction'); layer.remove();
    },
  };
}
