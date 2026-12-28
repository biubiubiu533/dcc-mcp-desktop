import type {
  WorkItem as AgentWorkItem, WorkItemPrRow, WorkItemStatus, WorkNeedsYouItem, WorkTrackerSource,
} from '@auroraview/agent-ui/work-tracker';
import {
  getNeedsYouInbox, listIssuePrs, listIssues, listWorkTrackers,
  type IssuePrRow, type IssueRecord, type NeedsYouInboxResponse, type WorkTrackerSummary,
} from '../../../api/cuemeshNextClient';
import { projectCounts, scopeItems, scopeRelations } from './scope';

export interface CollaborationData {
  sources: WorkTrackerSummary[];
  issues: IssueRecord[];
  prRows: IssuePrRow[];
  inbox: NeedsYouInboxResponse | null;
  fetchedAt: string;
  truncated: boolean;
}

export const emptyCollaboration: CollaborationData = {
  sources: [], issues: [], prRows: [], inbox: null, fetchedAt: '', truncated: false,
};

export function connected(source: WorkTrackerSummary) {
  return !['offline', 'disconnected'].includes(source.health?.status ?? '');
}

export function authorizedIssue(issue: IssueRecord, sources: WorkTrackerSummary[]) {
  return (issue.external_bindings ?? []).every((binding) =>
    binding.tracker_id !== 'local' && sources.some((s) => s.id === binding.tracker_id && connected(s)));
}

/** Both catalogs are scoped by CueMesh. A disabled or conflicting record cannot grant access. */
function authorizedSources(catalog: WorkTrackerSummary[], trackers: WorkTrackerSummary[]) {
  const local = catalog.find((s) => s.id === 'local');
  const sources: WorkTrackerSummary[] = [
    { id: 'local', name: local?.name || 'CueMesh', driver: 'local', enabled: true },
  ];
  for (const tracker of trackers) {
    if (!tracker.id || tracker.id === 'all' || sources.some((s) => s.id === tracker.id)) continue;
    const source = catalog.length ? catalog.find((s) => s.id === tracker.id) : tracker;
    if (!source?.enabled || !tracker.enabled || source.driver !== tracker.driver) continue;
    const denied = [source, tracker].some((s) =>
      ['forbidden', 'denied', 'unauthorized'].includes(s.health?.status ?? ''));
    if (!denied) sources.push(connected(tracker) ? source : tracker);
  }
  return sources;
}

export async function loadCollaborationData(q?: string): Promise<CollaborationData> {
  const [issues, reviews, trackers, inbox] = await Promise.all([
    listIssues({ limit: 200, q }), listIssuePrs({ limit: 150 }),
    listWorkTrackers(), getNeedsYouInbox(50),
  ]);
  const sources = authorizedSources(issues.sources ?? [], trackers.trackers ?? []);
  const visible = issues.items.filter((issue) => authorizedIssue(issue, sources));
  const hiddenSessions = new Set(issues.items.filter((issue) => !authorizedIssue(issue, sources))
    .flatMap((issue) => issue.bound_sessions?.map((s) => s.session_id) ?? []));
  return {
    sources, issues: visible, prRows: reviews.items,
    inbox: {
      ...inbox,
      items: inbox.items.filter((entry) => {
        if (entry.kind === 'tracker_attention') {
          return sources.some((s) => s.id === entry.tracker_id && connected(s));
        }
        return !entry.session_id || !hiddenSessions.has(entry.session_id);
      }),
    },
    fetchedAt: new Date().toISOString(),
    truncated: issues.items.length >= 200 || reviews.items.length >= 150 || inbox.items.length >= 50,
  };
}

function toAgentWorkStatus(raw: string): WorkItemStatus {
  const normalized = (raw || '').toLowerCase();
  if (normalized === 'not_started' || normalized === 'todo' || normalized === 'backlog') {
    return 'todo';
  }
  if (normalized === 'in_progress' || normalized === 'doing' || normalized === 'active') {
    return 'in_progress';
  }
  if (normalized === 'review' || normalized === 'in_review') {
    return 'in_review';
  }
  if (normalized === 'blocked') {
    return 'blocked';
  }
  if (normalized === 'done' || normalized === 'completed' || normalized === 'closed') {
    return 'done';
  }
  if (normalized === 'cancelled' || normalized === 'canceled') {
    return 'cancelled';
  }
  return 'todo';
}

export function mapIssueToAgentWorkItem(
  issue: IssueRecord,
  subtaskCountMap: Map<string, number>,
): AgentWorkItem {
  const project =
    (typeof issue.metadata?.project === 'string' && issue.metadata.project) ||
    issue.folder?.project ||
    null;
  return {
    id: issue.id,
    key: issue.key,
    title: issue.title,
    description: issue.description,
    kind: issue.kind || 'issue',
    rawType: issue.raw_type ?? null,
    parentId: issue.parent_id ?? null,
    parentKey: issue.parent_key ?? null,
    subtaskCount: issue.subtask_count ?? subtaskCountMap.get(issue.id) ?? 0,
    status: toAgentWorkStatus(issue.status_state || issue.raw_status),
    priority: (issue.priority as AgentWorkItem['priority']) || 'medium',
    assignee: issue.assignee ?? null,
    project,
    dccApp: issue.dcc_app ?? null,
    labels: issue.labels || [],
    externalBindings: (issue.external_bindings || []).map((b) => ({
      trackerId: b.tracker_id,
      driver: b.driver || b.tracker_id,
      externalId: b.external_id,
      externalKey: b.external_key ?? null,
      url: b.url ?? null,
      syncDirection: b.sync_direction,
      syncState: b.sync_state,
      remoteStatus: b.remote_status ?? null,
      lastSyncedAt: b.last_synced_at ?? null,
    })),
    boundSessions: (issue.bound_sessions || []).map((s) => ({
      sessionId: s.session_id,
      parentSessionId: s.parent_session_id ?? null,
      agentId: s.agent_id,
      label: s.label ?? null,
      role: s.role ?? null,
      relation: s.relation,
      state: s.state,
    })),
    linkedPrs: (issue.linked_prs || []).map((p) => ({
      id: p.id,
      repo: p.repo,
      number: p.number,
      title: p.title,
      url: p.url,
      branch: p.branch ?? null,
      status: p.status,
      ciStatus: p.ci_status,
      linkedAt: p.linked_at,
    })),
    linkedArtifacts: (issue.linked_artifacts || []).map((a) => ({
      outputId: a.output_id,
      kind: a.kind,
      title: a.title,
      path: a.path,
      previewUrl: a.preview_url ?? null,
      sessionId: a.session_id ?? null,
      messageId: a.message_id ?? null,
    })),
    comments: (issue.comments || []).map((c) => ({
      id: c.id,
      author: c.author,
      body: c.body,
      createdAt: c.created_at,
    })),
    updatedAt: issue.updated_at,
  };
}

function mapReview(p: IssuePrRow): WorkItemPrRow {
  return {
    id: p.id,
    repo: p.repo,
    number: p.number,
    title: p.title,
    url: p.url,
    branch: p.branch ?? null,
    status: p.status,
    ciStatus: p.ci_status,
    linkedAt: p.linked_at,
    issueId: p.issue_id,
    issueKey: p.issue_key,
    issueTitle: p.issue_title,
    issueStatus: p.issue_status_state ? toAgentWorkStatus(p.issue_status_state) : undefined,
    project: p.project ?? null,
  };
}

function mapInbox(entry: NeedsYouInboxResponse['items'][number]): WorkNeedsYouItem {
  if (entry.kind === 'approval') {
    return {
      id: entry.id,
      kind: 'approval',
      title: entry.title || entry.summary,
      summary: entry.summary,
      priority: entry.priority,
      sessionId: entry.session_id ?? null,
      createdAt: entry.created_at,
    };
  }
  if (entry.kind === 'tracker_attention') {
    return {
      id: `tracker:${encodeURIComponent(entry.tracker_id)}:${encodeURIComponent(entry.external_id)}`,
      kind: 'tracker_attention',
      title: entry.title,
      summary: entry.agent_session?.state
        ? `${entry.tracker_id} · ${entry.external_id} (${entry.agent_session.state})`
        : `${entry.tracker_id} · ${entry.external_id}`,
      priority: entry.priority,
      sessionId: entry.agent_session?.session_id ?? null,
      createdAt: entry.agent_session?.updated_at,
      trackerId: entry.tracker_id,
      externalId: entry.external_id,
    };
  }
  return {
    id: entry.id,
    kind: 'run_failed',
    title: entry.title,
    summary: entry.error || entry.agent_id,
    priority: entry.priority,
    sessionId: entry.session_id ?? null,
    createdAt: entry.updated_at,
  };
}

export function projectCollaboration(data: CollaborationData, source: string, project: string) {
  const subtaskCountMap = new Map<string, number>();
  for (const issue of data.issues) {
    if (issue.parent_id) subtaskCountMap.set(issue.parent_id, (subtaskCountMap.get(issue.parent_id) ?? 0) + 1);
  }
  const allItems = data.issues.map((issue) => mapIssueToAgentWorkItem(issue, subtaskCountMap));
  const mappedItems = scopeItems(allItems, source);
  const mappedProjects = projectCounts(mappedItems);
  const mappedSources: WorkTrackerSource[] = data.sources.map((s) => ({
    id: s.id, name: s.name, driver: s.driver, enabled: s.enabled,
    defaultProject: s.default_project ?? null, healthStatus: s.health?.status ?? 'online',
  }));
  const scoped = scopeRelations(
    mappedItems, data.prRows.map(mapReview), (data.inbox?.items ?? []).map(mapInbox), source, project, allItems,
  );
  return { subtaskCountMap, mappedItems, mappedProjects, mappedSources, scoped };
}
