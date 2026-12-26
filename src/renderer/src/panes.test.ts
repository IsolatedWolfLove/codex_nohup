import { describe, expect, it } from 'vitest';
import {
  changeLayout, focusedPane, leaves, paneBoxes, paneLayout, removePanes, selectPane, singlePane, type PaneView,
} from './panes';
import { readWorkspace } from './workspace';

const keys = (view: PaneView) => leaves(view.root).map(p => p.key);
const pair = () => selectPane(changeLayout(singlePane('a'), 'columns'), 'b');

describe('user-selected terminal panes', () => {
  it.each(['columns', 'rows'] as const)('adds one empty pane per click in %s, including consecutive clicks', axis => {
    let view = singlePane('a');
    for (let count = 2; count <= 6; count++) {
      view = changeLayout(view, axis);
      expect(keys(view)).toEqual(['a', ...Array(count - 1).fill(null)]);
      expect(focusedPane(view).key).toBeNull();
      const boxes = paneBoxes(view.root);
      expect(boxes).toHaveLength(count);
      for (const box of boxes) {
        expect(box.width).toBeCloseTo(axis === 'columns' ? 1 / count : 1);
        expect(box.height).toBeCloseTo(axis === 'rows' ? 1 / count : 1);
      }
    }
  });

  it('can split just the selected side and later remove the empty pane', () => {
    const view = changeLayout(selectPane(pair(), 'a'), 'rows');
    expect(paneBoxes(view.root)).toMatchObject([
      { key: 'a', x: 0, y: 0, width: .5, height: .5 },
      { key: null, x: 0, y: .5, width: .5, height: .5 },
      { key: 'b', x: .5, y: 0, width: .5, height: 1 },
    ]);
    const restored = removePanes(view, p => p.id === view.focus);
    expect(paneBoxes(restored.root)).toEqual(paneBoxes(pair().root));
    expect(focusedPane(restored).key).toBe('a');
  });

  it('targets a specific empty or occupied pane without changing the others', () => {
    let view = changeLayout(singlePane('a'), 'columns');
    const middle = view.focus;
    view = changeLayout(view, 'columns');
    const right = view.focus;
    view = selectPane(view, 'b', middle);
    expect(keys(view)).toEqual(['a', 'b', null]);
    view = selectPane(view, 'c', right);
    view = selectPane(view, 'd', middle);
    expect(keys(view)).toEqual(['a', 'd', 'c']);
    expect(view.focus).toBe(middle);
    expect(selectPane(view, 'late', 99)).toBe(view);
    const focused = selectPane(view, 'c');
    expect(focused.root).toBe(view.root);
    expect(focused.focus).toBe(right);
  });

  it('removes only the requested pane, preserves focus and fills the freed space', () => {
    const view = selectPane(changeLayout(pair(), 'columns'), 'c');
    const two = removePanes(view, p => p.key === 'b');
    expect(keys(two)).toEqual(['a', 'c']);
    expect(two.focus).toBe(view.focus);
    expect(paneBoxes(two.root).map(p => [p.x, p.width])).toEqual([[0, .5], [.5, .5]]);
    const one = removePanes(two, p => p.id === two.focus);
    expect(keys(one)).toEqual(['a']);
    expect(paneLayout(one)).toBe('single');
    expect(focusedPane(one).key).toBe('a');
    expect(removePanes(one, p => p.key === 'hidden')).toBe(one);
    expect(removePanes(one, () => true)).toEqual(singlePane(null));
  });

  it('tiles only chosen panes and keeps the selected conversation when returning to single mode', () => {
    const three = selectPane(changeLayout(pair(), 'rows'), 'c');
    const grid = changeLayout(three, 'grid');
    expect(keys(grid)).toEqual(['a', 'b', 'c']);
    expect(grid.focus).toBe(three.focus);
    expect(paneBoxes(grid.root)).toMatchObject([
      { x: 0, y: 0, width: .5, height: .5 }, { x: .5, y: 0, width: .5, height: .5 },
      { x: 0, y: .5, width: 1, height: .5 },
    ]);
    expect(keys(changeLayout(grid, 'single'))).toEqual(['c']);
    expect(keys(changeLayout(changeLayout(three, 'rows'), 'single'))).toEqual(['c']);
    expect(keys(changeLayout(changeLayout(singlePane('a'), 'rows'), 'single'))).toEqual(['a']);
  });
});

describe('saved split workspace', () => {
  const servers = [{ connectionId: 'dev', host: 'dev', username: '', authMethod: 'auto', port: 22 }];
  const tabs = ['a', 'b', 'other'].map(key => ({ key, name: key, connectionId: 'dev', cwd: '' }));
  it('restores a mixed layout including an unassigned pane without pulling in other tabs', () => {
    const view = changeLayout(pair(), 'rows');
    const saved = readWorkspace(JSON.stringify({ servers, tabs, view, layout: 'columns', active: null }))!;
    expect(saved.view).toEqual(view);
    expect(saved.active).toBeNull();
    expect(saved.tabs).toHaveLength(3);
  });
  it('starts legacy workspaces with just their active tab instead of splitting every tab', () => {
    const saved = readWorkspace(JSON.stringify({ servers, tabs, active: 'b', layout: 'columns' }))!;
    expect(saved.view).toEqual(singlePane('b'));
    expect(saved.tabs).toHaveLength(3);
  });
  it('remaps duplicate sessions and drops stale or malformed branches without losing valid panes', () => {
    const view = { focus: 4, root: { axis: 'rows', children: [
      { id: 1, key: 'duplicate' }, { id: 2, key: 'a' }, { id: 3, key: 'missing' },
      { id: 4, key: 'b' }, { id: 4, key: 'other' }, { axis: 'invalid', children: [] }, null,
    ] } };
    const saved = readWorkspace(JSON.stringify({ servers, tabs: [...tabs, { ...tabs[0], key: 'duplicate' }], view }))!;
    expect(keys(saved.view)).toEqual(['a', 'b']);
    expect(saved.active).toEqual('b');
  });
});
