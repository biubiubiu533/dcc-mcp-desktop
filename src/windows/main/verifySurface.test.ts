import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { inspectContent, verifyPanels, verifyReport } from './verifySurface';

const initial = useWorkbenchStore.getState();

function fixture(status: string, theme = 'dark') {
  const svg = { childElementCount: 1, getClientRects: () => [{}] };
  const block = {
    dataset: { mermaidTheme: theme, mermaidStatus: status },
    querySelector: vi.fn((selector: string) => selector === 'svg.av-diagram-svg' ? svg : null),
  };
  const report = {
    dataset: { buddyReport: 'report-a' }, childElementCount: 1, getClientRects: () => [{}],
    querySelectorAll: vi.fn(() => [block]),
  };
  const turns = { length: 2, item: vi.fn((index: number) => index === 1 ? report : null) };
  vi.stubGlobal('document', {
    querySelector: (selector: string) => selector === '[data-buddy-report]' ? report : null,
    querySelectorAll: () => turns,
  });
  return { block, svg, report, turns };
}

beforeEach(() => {
  vi.useFakeTimers();
  useWorkbenchStore.setState({ activeRightTabId: 'report-a', theme: 'dark' });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useWorkbenchStore.setState(initial, true);
});

describe('mounted surface readback', () => {
  it.each(['dark', 'light'] as const)('requires the latest chat turn and matching report in %s mode', theme => {
    useWorkbenchStore.setState({ theme });
    const { turns, block, svg, report } = fixture('rendered', theme);
    expect(inspectContent('chat')).toMatchObject({ ok: true, result: { theme, status: 'rendered' } });
    expect(turns.item).toHaveBeenCalledWith(1);
    expect(inspectContent('report').ok).toBe(true);
    expect(inspectContent('report', false, 'previous-tab').ok).toBe(false);
    expect(inspectContent('report', false).result?.rendered).toBe(true);
    block.dataset.mermaidTheme = theme === 'dark' ? 'light' : 'dark';
    expect(inspectContent('chat').error).toBe('pending');
    block.dataset.mermaidTheme = theme;
    svg.childElementCount = 0;
    expect(inspectContent('chat').error).toBe('pending');
    block.querySelector.mockReturnValue(null);
    expect(inspectContent('report').error).toBe('pending');
    report.querySelectorAll.mockReturnValue([]);
    expect(inspectContent('report').error).toBe('diagram_unavailable');
    report.getClientRects = () => [];
    expect(inspectContent('report').error).toBe('not_rendered');
  });

  it.each(['unsupported', 'parse_error'])('returns %s without disclosing diagram text', async error => {
    fixture(error);
    expect(await verifyReport('report-a', true, () => true)).toEqual({
      ok: false, error, result: { surface: 'report', theme: 'dark', status: error, diagrams: 1 },
    });
  });

  it('waits for a mounted diagram, rejects stale navigation and bounds pending rendering', async () => {
    const { block } = fixture('pending');
    const result = verifyReport('report-a', true, () => true);
    block.dataset.mermaidStatus = 'rendered';
    await vi.advanceTimersByTimeAsync(50);
    expect((await result).ok).toBe(true);
    expect((await verifyReport('report-a', true, () => false)).error).toBe('stale');
    expect((await verifyReport('other-tab', true, () => true)).error).toBe('stale');
    block.dataset.mermaidStatus = 'pending';
    const timeout = verifyReport('report-a', true, () => true);
    await vi.advanceTimersByTimeAsync(1050);
    expect((await timeout).error).toBe('pending');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not treat an unmounted surface as a completed operation', async () => {
    expect(inspectContent('chat').error).toBe('not_rendered');
    expect(await verifyPanels('collapse_side_panels', {})).toEqual({ ok: false, error: 'surface_unmounted' });
  });
});
