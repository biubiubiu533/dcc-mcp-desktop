import { useLayoutEffect, useState } from 'react';
import {
  chatChrome, resolveEffectiveLayoutConfig, resolvePersonalSessionId, type WorkspaceLayoutOverrides,
} from '../../config/workspaceModes';
import { isProactiveTurn } from '../../lib/autonomy';
import type { WorkbenchState } from '../../stores/useWorkbenchStore';
import type { WorkbenchPanels } from './workbenchPanels';

type ChatRoute = Pick<WorkbenchState, 'threads' | 'leadAgentId' | 'activeThreadId' | 'newChatThreadId' |
  'pendingApprovalsBySession' | 'personalHasMore'>;

/** An unloaded history row is not a new chat. A newly allocated server ID still can be. */
export function isNewChat(state: ChatRoute): boolean {
  const personal = resolvePersonalSessionId(state.threads, state.leadAgentId);
  const thread = state.threads.find(t => t.id === state.activeThreadId) ??
    state.threads.find(t => t.id === personal);
  if (!thread) return !state.activeThreadId;
  if (thread.running || state.pendingApprovalsBySession[thread.cuemeshSessionId]?.length ||
    thread.turns.some(turn => !isProactiveTurn(turn))) return false;
  return !!thread.isDraft || thread.id === state.newChatThreadId ||
    (thread.id === personal && !state.personalHasMore && thread.historyLoaded !== false);
}

interface LayoutOptions {
  state: WorkbenchState;
  width: number;
  active: boolean;
  widePreview: boolean;
  leaveWidePreview: () => void;
}

export function chatDimensions(width: number, sidebarWidth: number, separateRail: boolean) {
  const stacked = width < 720;
  const compact = width < 1080;
  const sidebar = Math.max(198, Math.min(320, sidebarWidth));
  const splitSidebar = Math.max(198, sidebar - 28);
  // When even a compact split cannot fit, explicitly opened panels take turns.
  const exclusive = stacked || width < splitSidebar + (separateRail ? 48 : 0) + 360 + 320 + 7;
  return { stacked, compact, exclusive, sidebar, splitSidebar };
}

export function panelOverrides(minimal: boolean, patch: Partial<WorkbenchPanels>) {
  const changes: WorkspaceLayoutOverrides = {};
  if (patch.sidebarCollapsed !== undefined) {
    if (minimal) changes.minimalSidebarOpen = !patch.sidebarCollapsed;
    else changes.defaultSidebarOpen = !patch.sidebarCollapsed;
  }
  if (patch.rightPaneCollapsed !== undefined) {
    if (minimal) changes.minimalRightPaneOpen = !patch.rightPaneCollapsed;
    else changes.defaultRightPaneOpen = !patch.rightPaneCollapsed;
  }
  return changes;
}

/** Keep responsive constraints and the temporary history drawer out of saved conversation preferences. */
export function useChatLayout({ state, width, active, widePreview, leaveWidePreview }: LayoutOptions) {
  const { workspaceMode, layoutOverrides: overrides, updateLayoutOverride, dccSetupTargetId } = state;
  const config = resolveEffectiveLayoutConfig(workspaceMode, overrides);
  const { minimal, headerOpen } = chatChrome(config, overrides);
  const fresh = active && isNewChat(state);
  const separateRail = config.showIconRail && !minimal && !fresh;
  const setupWidth = 264;
  const { stacked, compact, exclusive, sidebar, splitSidebar } = chatDimensions(
    width, dccSetupTargetId ? setupWidth + 28 : config.sidebarWidthPx, separateRail,
  );
  const [historyOpen, setHistoryOpen] = useState(false);
  const temporary = fresh || compact;
  useLayoutEffect(() => {
    setHistoryOpen(false);
  }, [active, fresh, compact, minimal, workspaceMode, state.activeThreadId, dccSetupTargetId]);
  // Explicit tab opens must always win over a temporary drawer on a small window.
  useLayoutEffect(() => {
    if (exclusive && !state.rightPaneCollapsed) setHistoryOpen(false);
  }, [exclusive, state.activeRightTabId, state.rightPaneCollapsed, state.diffTabRequested]);

  const initialTools = !state.diffTabRequested && state.activeRightTabId === 'tab-diff' && state.rightTabs.every(
    tab => tab.kind === 'diff' || tab.kind === 'newtab',
  );
  const idleRight = !minimal && overrides.defaultRightPaneOpen === undefined &&
    (fresh || width < 1024) && initialTools;
  const rightRequested = !state.rightPaneCollapsed && !!state.rightTabs.length && !idleRight;
  const expanded = dccSetupTargetId ? !state.sidebarCollapsed :
    !(widePreview && rightRequested) && (temporary ? historyOpen : !state.sidebarCollapsed);
  const rightOpen = rightRequested && (!exclusive || !expanded);
  const rail = !fresh && !minimal && !stacked && !dccSetupTargetId;
  const activityRail = rail && (separateRail || (workspaceMode === 'studio' && !expanded));
  const compactRail = rail && !expanded && !activityRail;
  const drawerWidth = dccSetupTargetId ? setupWidth : rightOpen ? splitSidebar : sidebar;
  const leftWidth = (activityRail ? 48 : 0) + (expanded ? drawerWidth :
    compactRail ? workspaceMode === 'grok-bots' ? 56 : 52 : 0);

  function setPanels(patch: Partial<WorkbenchPanels>, customize = false) {
    const changes = { ...patch };
    if (changes.sidebarCollapsed !== undefined) {
      if (!changes.sidebarCollapsed) leaveWidePreview();
      if (temporary) {
        setHistoryOpen(!changes.sidebarCollapsed);
        if (!customize && !dccSetupTargetId) delete changes.sidebarCollapsed;
      }
    }
    if (changes.rightPaneCollapsed !== undefined) {
      if (changes.rightPaneCollapsed) leaveWidePreview();
      else if (exclusive) setHistoryOpen(false);
    }
    if (changes.sidebarCollapsed !== undefined || changes.rightPaneCollapsed !== undefined) {
      updateLayoutOverride(panelOverrides(minimal, changes));
    }
  }

  function selectLayout(layout: 'standard' | 'minimal') {
    leaveWidePreview();
    setHistoryOpen(false);
    updateLayoutOverride({ chatLayout: layout });
  }

  function resetLayout() {
    leaveWidePreview();
    setHistoryOpen(false);
    updateLayoutOverride(minimal
      ? { minimalSidebarOpen: undefined, minimalRightPaneOpen: undefined, minimalHeaderOpen: undefined }
      : { defaultSidebarOpen: undefined, defaultRightPaneOpen: undefined, showChatHeader: undefined });
  }

  return {
    fresh, minimal, headerOpen, stacked, expanded, rightOpen, activityRail, compactRail,
    leftWidth, drawerWidth, setPanels, selectLayout, resetLayout,
    toggleSidebar: () => setPanels({ sidebarCollapsed: expanded }),
    toggleRightPane: () => setPanels({ rightPaneCollapsed: rightOpen }),
    toggleHeader: () => updateLayoutOverride(minimal
      ? { minimalHeaderOpen: !headerOpen } : { showChatHeader: !headerOpen }),
  };
}

export type ChatLayout = ReturnType<typeof useChatLayout>;
