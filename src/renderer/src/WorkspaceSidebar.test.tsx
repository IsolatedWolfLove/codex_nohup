import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { WorkspaceSidebar } from './WorkspaceSidebar';

function findElement(node: ReactNode, predicate: (element: ReactElement<{ children?: ReactNode; onClick?: (event: unknown) => void }>) => boolean): ReactElement<{ children?: ReactNode; onClick?: (event: unknown) => void }> | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<{ children?: ReactNode; onClick?: (event: unknown) => void }>(child)) continue;
    if (predicate(child)) return child;
    const match = findElement(child.props.children, predicate);
    if (match) return match;
  }
  return undefined;
}

describe('WorkspaceSidebar', () => {
  it('calls create with no arguments instead of forwarding the click event', () => {
    const create = vi.fn();
    const tree = WorkspaceSidebar({
      servers: [],
      sessions: [],
      terminals: [],
      highlights: new Map(),
      signals: {},
      selected: null,
      refreshing: false,
      canCreate: true,
      inert: false,
      selectServer: vi.fn(),
      close: vi.fn(),
      onConnect: vi.fn(),
      disconnect: vi.fn(),
      retry: vi.fn(),
      refresh: vi.fn(),
      create,
      open: vi.fn(),
      kill: vi.fn(),
    });
    const footer = findElement(tree, element => element.type === 'footer');
    const button = footer && findElement(footer.props.children, element => element.type === 'button');
    expect(button?.props.onClick).toBeTypeOf('function');
    button!.props.onClick!({ type: 'click' });
    expect(create.mock.calls).toEqual([[]]);
  });
});
