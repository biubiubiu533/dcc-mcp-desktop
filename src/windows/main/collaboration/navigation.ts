import { create } from 'zustand';
import type { WorkTrackerTab } from '@auroraview/agent-ui/work-tracker';

export interface CollaborationSelection {
  source: string;
  project: string;
  revision: number;
  agentId: string;
}

export interface CollaborationIntent extends CollaborationSelection {
  tab: WorkTrackerTab;
  issueId?: string;
  reviewId?: string;
  inboxId?: string;
}

// One-shot navigation survives mounting the work rail. Never persist account data or item bodies.
export const useCollaborationNavigation = create<{
  selection: CollaborationSelection | null;
  pending: CollaborationIntent | null;
}>(() => ({ selection: null, pending: null }));

export function currentCollaborationSelection(revision: number, agentId: string) {
  const { selection } = useCollaborationNavigation.getState();
  return selection?.revision === revision && selection.agentId === agentId
    ? selection
    : { source: 'all', project: 'all', revision, agentId };
}
