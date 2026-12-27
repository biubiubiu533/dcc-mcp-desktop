import { useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';

/** A compact icon rail counts as collapsed. A hidden or unavailable panel does too. */
export interface WorkbenchPanels {
  sidebarCollapsed: boolean;
  rightPaneCollapsed: boolean;
}

interface PanelBinding {
  visible: WorkbenchPanels;
  apply: (patch: Partial<WorkbenchPanels>) => void;
}

let mounted: PanelBinding | null = null;

/** Expose only committed, route- and viewport-aware visibility to the desktop bridge. */
export function useWorkbenchPanels(visible: WorkbenchPanels, apply: PanelBinding['apply']) {
  const binding = useRef<PanelBinding>({ visible, apply });
  useLayoutEffect(() => {
    binding.current.visible = visible;
    binding.current.apply = apply;
  });
  useLayoutEffect(() => {
    const owner = binding.current;
    mounted = owner;
    return () => {
      if (mounted === owner) mounted = null;
    };
  }, []);
}

export function readWorkbenchPanels(): WorkbenchPanels | null {
  return mounted ? { ...mounted.visible } : null;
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
    flushSync(() => owner.apply(changes));
    // Check the same mount after queued layout effects have had a chance to run.
    await Promise.resolve();
  }
  return mounted === owner ? readWorkbenchPanels() : null;
}
