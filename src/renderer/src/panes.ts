import type { Layout } from './workspace';

export interface Pane { id: number; key: string | null }
type Node = Pane | { axis: Exclude<Layout, 'single'>; children: Node[]; sizes?: number[] };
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
export interface Divider {
  path: number[]; index: number; horizontal: boolean;
  x: number; y: number; span: number; pair: number; ratio: number;
}

// Materialize the rows of a grid only when a user customizes a divider.
function gridRows(children: Node[]): Node {
  const cols = Math.ceil(Math.sqrt(children.length));
  const rows: Node[] = [];
  for (let i = 0; i < children.length; i += cols) {
    const part = children.slice(i, i + cols);
    rows.push(part.length === 1 ? part[0] : { axis: 'columns', children: part });
  }
  return rows.length === 1 ? rows[0] : { axis: 'rows', children: rows };
}

export function paneBoxes(node: Node, x = 0, y = 0, width = 1, height = 1, handles?: Divider[], path: number[] = []): PaneBox[] {
  if ('id' in node) return [{ ...node, x, y, width, height }];
  if (node.axis === 'grid') return paneBoxes(gridRows(node.children), x, y, width, height, handles, path);
  const horizontal = node.axis === 'rows';
  const total = node.sizes?.reduce((a, b) => a + b, 0) ?? node.children.length;
  const unit = (horizontal ? height : width) / total;
  let offset = 0;
  return node.children.flatMap((child, i) => {
    const size = (node.sizes?.[i] ?? 1) * unit;
    const left = x + (horizontal ? 0 : offset), top = y + (horizontal ? offset : 0);
    if (handles && i) {
      const previous = (node.sizes?.[i - 1] ?? 1) * unit;
      handles.push({ path, index: i, horizontal, x: left, y: top, span: horizontal ? width : height,
        pair: previous + size, ratio: previous / (previous + size) });
    }
    offset += size;
    return paneBoxes(child, left, top, horizontal ? width : size, horizontal ? size : height, handles, [...path, i]);
  });
}

// Keep minimum canvas dimensions independent of the divider position.
// Otherwise dragging one side would enlarge the scrollable area underneath it.
export function paneGeometry(root: Node) {
  const handles: Divider[] = [];
  const boxes = paneBoxes(root, 0, 0, 1, 1, handles);
  function minimum(node: Node): [number, number] {
    if ('id' in node) return [1, 1];
    if (node.axis === 'grid') return minimum(gridRows(node.children));
    const children = node.children.map(minimum);
    const count = children.length;
    return [Math.max(...children.map(c => c[0])) * (node.axis === 'columns' ? count : 1),
      Math.max(...children.map(c => c[1])) * (node.axis === 'rows' ? count : 1)];
  }
  const [cols, rows] = minimum(root);
  return { boxes, handles, cols, rows };
}

export function resizePair(view: PaneView, divider: Divider, ratio: number): PaneView {
  if (!Number.isFinite(ratio) || ratio < .18 || ratio > .82) return view;
  const { path, index } = divider;
  function resize(node: Node, depth: number): Node {
    if ('id' in node) return node;
    if (node.axis === 'grid') return resize(gridRows(node.children), depth);
    if (depth < path.length) return { ...node, children: node.children.map((child, i) =>
      i === path[depth] ? resize(child, depth + 1) : child) };
    if (index < 1 || index >= node.children.length) return node;
    const sizes = node.sizes?.slice() ?? node.children.map(() => 1);
    const pair = sizes[index - 1] + sizes[index];
    sizes[index - 1] = pair * ratio;
    sizes[index] = pair * (1 - ratio);
    return { ...node, sizes };
  }
  return { ...view, root: resize(view.root, 0) };
}

function edit(node: Node, update: (pane: Pane) => Node | null): Node | null {
  if ('id' in node) return update(node);
  const children: Node[] = [];
  for (const child of node.children) {
    const next = edit(child, update);
    if (!next) continue;
    // Repeated splits along one axis divide the available space evenly.
    if (!node.sizes && 'axis' in next && !next.sizes && next.axis === node.axis && node.axis !== 'grid') children.push(...next.children);
    else children.push(next);
  }
  const sizes = node.sizes && children.length === node.children.length ? node.sizes : undefined;
  return children.length > 1 ? { axis: node.axis, children, ...(sizes && { sizes }) } : children[0] ?? null;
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
      const sizes = 'sizes' in node && Array.isArray(node.sizes) && children.length === node.children.length &&
        node.sizes.length === children.length && node.sizes.every(v => Number.isFinite(v) && v >= .001 && v <= children.length)
        ? node.sizes : undefined;
      return children.length > 1 ? { axis: node.axis, children, ...(sizes && { sizes }) } : children[0] ?? null;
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
