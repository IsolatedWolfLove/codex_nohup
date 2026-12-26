import type { Layout } from './workspace';

export interface Pane { id: number; key: string | null }
type Node = Pane | { axis: Exclude<Layout, 'single'>; children: Node[] };
export interface PaneView { root: Node; focus: number }
export interface PaneBox extends Pane { x: number; y: number; width: number; height: number }

export const singlePane = (key: string | null): PaneView => ({ root: { id: 0, key }, focus: 0 });
export const paneLayout = ({ root }: PaneView): Layout => 'axis' in root ? root.axis : 'single';

export function leaves(node: Node): Pane[] {
  return 'id' in node ? [node] : node.children.flatMap(leaves);
}

export const focusedPane = (view: PaneView) => leaves(view.root).find(p => p.id === view.focus)!;

// The tree controls geometry only. Terminal DOM nodes stay siblings keyed by tab,
// so even a nested split never remounts xterm or disrupts the PTY.
export function paneBoxes(node: Node, x = 0, y = 0, width = 1, height = 1): PaneBox[] {
  if ('id' in node) return [{ ...node, x, y, width, height }];
  const count = node.children.length;
  const cols = node.axis === 'columns' ? count : node.axis === 'rows' ? 1 : Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);
  return node.children.flatMap((child, i) => {
    const row = Math.floor(i / cols);
    const w = width / Math.min(cols, count - row * cols);
    const h = height / rows;
    return paneBoxes(child, x + (i % cols) * w, y + row * h, w, h);
  });
}

function edit(node: Node, update: (pane: Pane) => Node | null): Node | null {
  if ('id' in node) return update(node);
  const children: Node[] = [];
  for (const child of node.children) {
    const next = edit(child, update);
    if (!next) continue;
    // Repeated splits along one axis divide the available space evenly.
    if ('axis' in next && next.axis === node.axis && node.axis !== 'grid') children.push(...next.children);
    else children.push(next);
  }
  return children.length > 1 ? { axis: node.axis, children } : children[0] ?? null;
}

export function changeLayout(view: PaneView, layout: Layout): PaneView {
  const panes = leaves(view.root);
  if (layout === 'single') {
    const focused = focusedPane(view);
    const pane = focused.key ? focused : panes.slice(0, panes.indexOf(focused)).reverse().find(p => p.key)
      ?? panes.find(p => p.key) ?? focused;
    return { root: pane, focus: pane.id };
  }
  if (layout === 'grid') {
    return panes.length < 2 ? view : { root: { axis: 'grid', children: panes }, focus: view.focus };
  }
  const focus = Math.max(...panes.map(p => p.id)) + 1;
  const root = edit(view.root, pane => pane.id !== view.focus ? pane
    : { axis: layout, children: [pane, { id: focus, key: null }] })!;
  return { root, focus };
}

export function selectPane(view: PaneView, key: string, target = view.focus): PaneView {
  const panes = leaves(view.root);
  const existing = panes.find(p => p.key === key);
  if (existing) return existing.id === view.focus ? view : { ...view, focus: existing.id };
  if (!panes.some(p => p.id === target)) return view;
  return { root: edit(view.root, p => p.id === target ? { ...p, key } : p)!, focus: target };
}

export function removePanes(view: PaneView, remove: (pane: Pane) => boolean): PaneView {
  const before = leaves(view.root);
  if (!before.some(remove)) return view;
  const root = edit(view.root, p => remove(p) ? null : p);
  if (!root) return singlePane(null);
  // Removing a newly added pane returns focus to the pane it was split from.
  const index = before.findIndex(p => p.id === view.focus);
  const focus = before.slice(0, index + 1).reverse().find(p => !remove(p)) ?? leaves(root)[0];
  return { root, focus: focus.id };
}

// Validate saved trees and remap duplicate SSH sessions to the surviving tab.
export function restorePanes(saved: unknown, active: string | null, keys: Map<string, string>): PaneView {
  if (!saved || typeof saved !== 'object' || !('root' in saved) || !('focus' in saved)) return singlePane(active);
  const ids = new Set<number>();
  const used = new Set<string>();
  function read(node: unknown, depth: number): Node | null {
    if (!node || typeof node !== 'object' || depth > 64) return null;
    if ('axis' in node && 'children' in node && Array.isArray(node.children)) {
      if (node.axis !== 'rows' && node.axis !== 'columns' && node.axis !== 'grid') return null;
      const children = node.children.map(child => read(child, depth + 1)).filter(child => child !== null);
      return children.length > 1 ? { axis: node.axis, children } : children[0] ?? null;
    }
    if (!('id' in node) || !('key' in node) || typeof node.id !== 'number' || !Number.isSafeInteger(node.id)
      || node.id < 0 || ids.has(node.id)) return null;
    const key = typeof node.key === 'string' ? keys.get(node.key) : undefined;
    if (node.key !== null && (!key || used.has(key))) return null;
    ids.add(node.id);
    if (key) used.add(key);
    return { id: node.id, key: key ?? null };
  }
  const root = read(saved.root, 0);
  if (!root) return singlePane(active);
  const panes = leaves(root);
  const focus = panes.find(p => p.id === saved.focus) ?? panes.find(p => p.key === active) ?? panes[0];
  return { root, focus: focus.id };
}

// Dropping an already visible session swaps the slots instead of duplicating it.
export function dropPane(view: PaneView, key: string, target: number, axis: 'rows' | 'columns'): PaneView {
  const destination = leaves(view.root).find(p => p.id === target);
  if (!destination) return view;
  if (destination.key === key) return { ...view, focus: target };
  if (destination.key && paneLayout(view) === 'single') return selectPane(changeLayout(view, axis), key);
  return {
    root: edit(view.root, p => p.id === target ? { ...p, key } : p.key === key ? { ...p, key: destination.key } : p)!,
    focus: target,
  };
}
