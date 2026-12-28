import type { WorkItem, WorkNeedsYouItem } from '@auroraview/agent-ui/work-tracker';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { pageOf, stableId, type AssistantRequest, type CollaborationKind } from '../../../lib/assistantActions';
import type { DesktopReadScope } from '../assistant/scope';
import { connected, loadCollaborationData, projectCollaboration } from './data';
import {
  currentCollaborationSelection, useCollaborationNavigation, type CollaborationIntent,
} from './navigation';
import { relatedIssues } from './scope';

type CollaborationRequest = Extract<AssistantRequest, { action:
  'get_collaboration_state' | 'list_collaboration_items' | 'open_collaboration_item' }>;

function navigate(intent: CollaborationIntent) {
  useCollaborationNavigation.setState({ pending: intent });
  useWorkbenchStore.getState().setRailView('work');
}

export function navigateCollaborationInbox() {
  const { liveRosterRevision, leadAgentId } = useWorkbenchStore.getState();
  if (liveRosterRevision == null) return false;
  navigate({ ...currentCollaborationSelection(liveRosterRevision, leadAgentId), tab: 'needs_you' });
  return true;
}

function sourcesFor(items: readonly WorkItem[]) {
  const ids = items.flatMap((item) => item.externalBindings?.length
    ? item.externalBindings.map((binding) => binding.trackerId) : ['local']);
  return Array.from(new Set(ids.length ? ids : ['local'])).sort();
}

function inboxContext(entry: WorkNeedsYouItem, items: readonly WorkItem[]) {
  const related = relatedIssues(entry, items);
  const projects = new Set(related.map((issue) => issue.project ?? null));
  return {
    project: projects.size === 1 ? related[0].project ?? null : null,
    sourceIds: entry.trackerId ? [entry.trackerId] : sourcesFor(related),
  };
}

interface Row {
  kind: CollaborationKind;
  sourceIds: string[];
  project: string | null;
  title: string;
  status: string;
  timestamp: string | null;
  focus: Pick<CollaborationIntent, 'tab' | 'issueId' | 'reviewId' | 'inboxId'>;
}

function rowsFor({ items, inbox, prs }: ReturnType<typeof projectCollaboration>['scoped']): Row[] {
  const issues = new Map(items.map((item) => [item.id, item]));
  return [
    ...inbox.map((entry): Row => ({
      kind: 'inbox', ...inboxContext(entry, items),
      // Approval titles contain the entire command summary on the pinned server.
      title: entry.kind === 'approval' ? 'Approval needed' : entry.title,
      status: entry.kind, timestamp: entry.createdAt ?? null,
      focus: { tab: 'needs_you', inboxId: entry.id },
    })),
    ...items.map((item): Row => ({
      kind: 'task', title: item.title, status: item.status, timestamp: item.updatedAt ?? null,
      sourceIds: sourcesFor([item]), project: item.project ?? null,
      focus: { tab: 'list', issueId: item.id },
    })),
    ...prs.map((pr): Row => {
      const issue = issues.get(pr.issueId)!;
      return {
        kind: 'review', title: pr.title, status: pr.status, timestamp: pr.linkedAt ?? null,
        sourceIds: sourcesFor([issue]), project: issue.project ?? null,
        focus: { tab: 'prs', issueId: pr.issueId, reviewId: pr.id },
      };
    }),
  ];
}

export async function runCollaborationAction(request: CollaborationRequest, scope: DesktopReadScope) {
  const selected = currentCollaborationSelection(scope.revision, scope.agentId);
  const opening = request.action === 'open_collaboration_item';
  const source = request.params.source ?? (opening ? 'all' : selected.source);
  const project = request.params.project ?? (opening || request.params.source ? 'all' : selected.project);
  const data = await loadCollaborationData();
  if (!scope.current()) return { status: 'stale' } as const;
  if (source !== 'all') {
    const tracker = data.sources.find((s) => s.id === source);
    if (!tracker) return { status: 'denied' } as const;
    if (!connected(tracker)) return { status: 'disconnected' } as const;
  }
  const { scoped, mappedProjects } = projectCollaboration(data, source, project);
  const summary = {
    selectedSource: source, selectedProject: project,
    counts: { tasks: scoped.items.length, reviews: scoped.prs.length, inbox: scoped.inbox.length },
    fetchedAt: data.fetchedAt, truncated: data.truncated,
  };
  if (request.action === 'get_collaboration_state') {
    return {
      status: scoped.items.length || scoped.inbox.length || scoped.prs.length ? 'ok' : 'empty',
      ...summary,
      sources: data.sources.map((s) => ({
        id: s.id, name: s.name, connected: connected(s), checkedAt: s.health?.checked_at ?? null,
      })),
      projects: mappedProjects.map((p) => ({ name: p.name, count: p.count })),
    } as const;
  }

  const kind = request.action === 'list_collaboration_items' ? request.params.kind : undefined;
  const rows = rowsFor(scoped).filter((row) => !kind || row.kind === kind);
  const resolved = await Promise.all(rows.map(async (row) => ({
    ...row,
    id: await stableId(row.kind, scope.key, JSON.stringify([row.sourceIds, row.project, row.focus])),
  })));
  if (!scope.current()) return { status: 'stale' } as const;
  if (request.action === 'open_collaboration_item') {
    const row = resolved.find((item) => item.id === request.params.id);
    if (!row) return { status: 'denied' } as const;
    navigate({
      source: source === 'all' && row.sourceIds.length === 1 ? row.sourceIds[0] : source,
      project: row.project ?? project, revision: scope.revision, agentId: scope.agentId, ...row.focus,
    });
    return { status: 'ok', id: row.id, kind: row.kind, view: 'work', tab: row.focus.tab } as const;
  }
  const page = pageOf(resolved, request.params);
  return {
    status: page.items.length ? 'ok' : 'empty', ...summary, ...page,
    items: page.items.map(({ id, kind, sourceIds, project, title, status, timestamp }) => ({
      id, kind, sourceIds: source === 'all' ? sourceIds : [source],
      project, title: title.slice(0, 240), status, timestamp,
    })),
  } as const;
}
