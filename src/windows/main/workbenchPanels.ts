import { useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';

/** A compact icon rail counts as collapsed. A hidden or unavailable panel does too. */
export interface WorkbenchPanels {
  sidebarCollapsed: boolean;
  rightPaneCollapsed: boolean;
}

interface PanelBinding {
  visible: WorkbenchPanels;
  /** Return false if this route cannot schedule a panel change. */
  apply: (patch: Partial<WorkbenchPanels>) => void | false;
  waiters?: Set<() => void>;
}

let mounted: PanelBinding | null = null;

/** Expose only committed, route- and viewport-aware visibility to the desktop bridge. */
export function useWorkbenchPanels(visible: WorkbenchPanels, apply: PanelBinding['apply']) {
  const binding = useRef<PanelBinding>({ visible, apply });
  useLayoutEffect(() => {
    const owner = binding.current;
    owner.visible = visible;
    owner.apply = apply;
    owner.waiters?.forEach(resolve => resolve());
  });
  useLayoutEffect(() => {
    const owner = binding.current;
    mounted = owner;
    return () => {
      if (mounted === owner) mounted = null;
      owner.waiters?.forEach(resolve => resolve());
    };
  }, []);
}

export function readWorkbenchPanels(): WorkbenchPanels | null {
  return mounted ? { ...mounted.visible } : null;
}

/** An unavailable panel can reject the change without scheduling a render. */
function waitForPanelCommit(owner: PanelBinding): Promise<void> {
  const waiters = owner.waiters ??= new Set();
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(deadline);
      waiters.delete(finish);
      resolve();
    };
    const deadline = setTimeout(finish, 100);
    waiters.add(finish);
  });
}

/** Apply explicit changes together, then read back both panels. Never infer success from the request. */
export async function setWorkbenchPanels(
  patch: Partial<WorkbenchPanels>,
): Promise<WorkbenchPanels | null> {
  const owner = mounted;
  if (!owner) return null;
  const changes: Partial<WorkbenchPanels> = {};
  for (const key of ['sidebarCollapsed', 'rightPaneCollapsed'] as const) {
    if (typeof patch[key] === 'boolean') {
      changes[key] = patch[key];
    }
  }
  // An open panel can temporarily suppress its neighbor. Apply both requested
  // values even if one already looks collapsed, or closing the other reveals it.
  if (Object.entries(changes).some(([key, value]) => value !== owner.visible[key])) {
    const previous = owner.visible;
    const scheduled = flushSync(() => owner.apply(changes));
    // An asynchronous stream callback can be batched past the next microtask.
    await Promise.resolve();
    if (scheduled !== false && mounted === owner && owner.visible === previous) await waitForPanelCommit(owner);
  }
  return mounted === owner ? readWorkbenchPanels() : null;
}
