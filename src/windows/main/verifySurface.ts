import type { MermaidSurface } from '../../lib/mermaidVerification';
import { useLiveCallStore } from '../../stores/useLiveCallStore';
import { readSavedTheme, useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { readWorkbenchPanels, setWorkbenchPanels, type WorkbenchPanels } from './workbenchPanels';
import type { ScopedResult } from './assistant/scopedActions';

export function verifyAppearance(saved?: boolean): ScopedResult {
  const appearance = useWorkbenchStore.getState().getAppearanceState();
  const savedPreference = readSavedTheme();
  const applied = typeof document === 'undefined' || document.documentElement.getAttribute('data-theme') === appearance.effectiveTheme;
  const persisted = saved !== false && savedPreference === appearance.preference;
  const mismatch = !applied ? 'appearance_not_applied'
    : saved !== undefined && !persisted ? 'theme_persistence_failed' : undefined;
  return { ok: !mismatch, error: mismatch, result: { ...appearance, savedPreference, saved: persisted } };
}

export async function verifyPanels(action: string, params: Record<string, unknown>, mobile = false): Promise<ScopedResult> {
  const before = readWorkbenchPanels();
  if (!before) return { ok: false, error: 'surface_unmounted' };
  const patch: Partial<WorkbenchPanels> = {};
  const collapse = action === 'collapse_side_panels';
  const allowed = collapse ? ['left', 'right'] : ['open'];
  const valid = (key: string) => allowed.includes(key) &&
    (typeof params[key] === 'boolean' || (key === 'open' && params.open === null));
  if (!Object.keys(params).every(valid)) {
    return { ok: false, error: 'invalid_params' };
  }
  if (collapse) {
    if (params.left !== false) patch.sidebarCollapsed = true;
    if (params.right !== false) patch.rightPaneCollapsed = true;
  } else {
    const key = action === 'toggle_sidebar' ? 'sidebarCollapsed' : 'rightPaneCollapsed';
    patch[key] = typeof params.open === 'boolean' ? !params.open : !before[key];
  }
  const tabs = useWorkbenchStore.getState().rightTabs.map(tab => tab.id);
  const call = useLiveCallStore.getState().phase;
  let after;
  try {
    after = await setWorkbenchPanels(patch);
  } catch {
    after = readWorkbenchPanels();
  }
  if (!after) return { ok: false, error: 'surface_unmounted' };
  const leftOk = patch.sidebarCollapsed === undefined || after.sidebarCollapsed === patch.sidebarCollapsed;
  const rightOk = patch.rightPaneCollapsed === undefined || after.rightPaneCollapsed === patch.rightPaneCollapsed;
  const currentTabs = useWorkbenchStore.getState().rightTabs;
  const tabsPreserved = tabs.length === currentTabs.length && tabs.every((id, i) => id === currentTabs[i].id);
  const liveCallPreserved = useLiveCallStore.getState().phase === call;
  const ok = leftOk && rightOk && tabsPreserved && liveCallPreserved;
  return {
    ok, error: ok ? undefined : 'panel_verification_failed',
    result: {
      ...after, mobile, leftCollapsed: after.sidebarCollapsed, rightCollapsed: after.rightPaneCollapsed,
      leftOk, rightOk, partialFailure: collapse && Object.keys(patch).length === 2 && leftOk !== rightOk,
      tabsCount: currentTabs.length, tabsPreserved, liveCallPreserved,
    },
  };
}

function contentRoot(surface: MermaidSurface, tabId?: string): Element | null {
  if (typeof document === 'undefined') return null;
  if (surface === 'report') {
    const report = document.querySelector<HTMLElement>('[data-buddy-report]');
    return report && report.dataset.buddyReport === tabId ? report : null;
  }
  const turns = document.querySelectorAll('[data-dcc-slot="thread"] [data-turn-anchor]');
  return turns.item(turns.length - 1);
}

/** A toolbar icon or an earlier tab's SVG is not evidence of a rendered diagram. */
export function inspectContent(surface: MermaidSurface, diagram = true, tabId?: string): ScopedResult {
  const state = useWorkbenchStore.getState();
  const root = contentRoot(surface, tabId ?? state.activeRightTabId);
  if (!root || !root.getClientRects().length) return { ok: false, error: 'not_rendered' };
  if (!diagram) {
    const ok = root.childElementCount > 0;
    return { ok, result: { surface, rendered: ok }, error: ok ? undefined : 'not_rendered' };
  }
  const blocks = Array.from(root.querySelectorAll<HTMLElement>(`[data-mermaid-surface="${surface}"]`));
  if (!blocks.length) return { ok: false, error: 'diagram_unavailable' };
  const statuses = blocks.map(block => {
    if (block.dataset.mermaidTheme !== state.theme) return 'pending';
    const status = block.dataset.mermaidStatus;
    if (status === 'unsupported' || status === 'parse_error') return status;
    const output = block.querySelector('svg.av-diagram-svg');
    return status === 'rendered' && output?.getClientRects().length && output.childElementCount > 0
      ? 'rendered' : 'pending';
  });
  const status = statuses.find(item => item !== 'rendered') ?? 'rendered';
  return {
    ok: status === 'rendered', error: status === 'rendered' ? undefined : status,
    result: { surface, theme: state.theme, status, diagrams: statuses.length },
  };
}

export async function verifyReport(tabId: string, diagram: boolean, current: () => boolean): Promise<ScopedResult> {
  for (let step = 0; step <= 20; ++step) {
    if (!current() || tabId !== useWorkbenchStore.getState().activeRightTabId) return { ok: false, error: 'stale' };
    const receipt = inspectContent('report', diagram, tabId);
    if (!receipt.error || !['pending', 'not_rendered', 'diagram_unavailable'].includes(receipt.error) || step === 20) return receipt;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return { ok: false, error: 'not_rendered' };
}
