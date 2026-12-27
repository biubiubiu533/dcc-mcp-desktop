import { act, createElement } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RichMarkdown } from './RichMarkdown';
import { useWorkbenchStore } from '../stores/useWorkbenchStore';

let tree: ReactTestRenderer | undefined;
const initial = useWorkbenchStore.getState();
const clipboard = vi.fn(async () => {});
const close = vi.fn();
let notify: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('navigator', { clipboard: { writeText: clipboard } });
  vi.stubGlobal('window', { setTimeout, clearTimeout, requestAnimationFrame: () => 0, cancelAnimationFrame: () => {} });
  vi.stubGlobal('MutationObserver', class {
    constructor(callback: () => void) { notify = callback; }
    observe() {}
    disconnect = close;
  });
  useWorkbenchStore.setState({ showToast: vi.fn() });
});

afterEach(() => {
  act(() => tree?.unmount());
  tree = undefined;
  notify = undefined;
  useWorkbenchStore.setState(initial, true);
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const diagram = (source: string) => ['```mermaid', source, '```'].join('\n');
const card = () => tree!.root.findByProps({ 'data-mermaid-block': '' });
const output = () => tree!.root.findAllByProps({ className: 'av-diagram-svg' });

describe('shared diagram rendering in the transcript and report pane', () => {
  it.each(['chat', 'report'] as const)('tracks real SVG output in both themes on %s', surface => {
    const code = 'flowchart TD\n  A[Start] --> B[Done]';
    let visible = false;
    let expanded = false;
    const host = {
      querySelector(selector: string) {
        if (selector === '.av-diagram-lightbox') return expanded ? {} : null;
        return selector === 'svg.av-diagram-svg' && visible && output().length ? { innerHTML: '<g></g>' } : null;
      },
    };
    act(() => {
      tree = create(createElement(RichMarkdown, { surface, content: diagram(code) }), {
        createNodeMock: node => node.props['data-mermaid-block'] === '' ? host : null,
      });
    });
    expect(output()).toHaveLength(1);
    expect(card().props['data-mermaid-status']).toBe('pending');
    expect(card().props['data-mermaid-surface']).toBe(surface);
    visible = true;
    act(() => { notify?.(); });
    expect(card().props['data-mermaid-status']).toBe('rendered');
    expanded = true;
    act(() => { notify?.(); });
    expect(useWorkbenchStore.getState().overlayOcclusionCount).toBe(1);
    expanded = false;
    act(() => { notify?.(); });
    expect(useWorkbenchStore.getState().overlayOcclusionCount).toBe(0);
    for (const theme of ['light', 'dark'] as const) {
      act(() => { useWorkbenchStore.setState({ theme }); });
      act(() => { vi.advanceTimersByTime(260); });
      expect(card().props['data-mermaid-theme']).toBe(theme);
      expect(card().props['data-mermaid-status']).toBe('rendered');
    }
    const copy = tree!.root.find(node => typeof node.props.onCopySource === 'function');
    act(() => copy.props.onCopySource(code));
    expect(clipboard).toHaveBeenCalledWith(code);
    expect(close).toHaveBeenCalled();
    visible = false;
    act(() => { notify?.(); });
    expect(card().props['data-mermaid-status']).toBe('pending');
  });

  it.each([
    ['sequenceDiagram\n  Alice->>Bob: Hi', 'sequence', 'pending'],
    ['flowchart TD\n  A -->', 'fallback', 'parse_error'],
    ['pie\n  "Ready": 1', 'fallback', 'unsupported'],
  ])('does not confuse unsupported diagrams, parser failure and pending delivery for %s', (code, kind, status) => {
    act(() => { tree = create(createElement(RichMarkdown, { content: diagram(code) })); });
    expect(tree!.root.findByProps({ 'data-testid': 'agent-diagram-block' }).props['data-diagram-kind']).toBe(kind);
    expect(card().props['data-mermaid-status']).toBe(status);
    expect(output()).toHaveLength(kind === 'sequence' ? 1 : 0);
    const notices = card().findAllByProps({ role: 'status' });
    if (kind === 'sequence') expect(notices).toHaveLength(0);
    else expect(notices[0].children.join('')).toBeTruthy();
  });
});
