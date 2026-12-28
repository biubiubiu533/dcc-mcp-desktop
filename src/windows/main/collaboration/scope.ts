import type { WorkItem, WorkItemPrRow, WorkNeedsYouItem, WorkProjectSummary } from '@auroraview/agent-ui/work-tracker';
import type { IssueProjectSummary } from '../../../api/cuemeshNextClient';

export function scopeItems(items: readonly WorkItem[], source: string) {
  return items.filter((item) => {
    if (source === 'all') return true;
    if (source === 'local') return !item.externalBindings?.length;
    return item.externalBindings?.some((binding) => binding.trackerId === source);
  });
}

/** Match the shared workspace's project picker, including projects only present in loaded issues. */
export function projectCounts(
  items: readonly WorkItem[],
  catalog: readonly IssueProjectSummary[] = [],
): WorkProjectSummary[] {
  const projects = new Map<string, WorkProjectSummary>();
  for (const summary of catalog) {
    const name = summary.name?.trim() || summary.id?.trim();
    if (!name) continue;
    projects.set(name, {
      id: name, name, count: summary.count ?? summary.issue_count ?? 0,
      openCount: summary.open_count,
    });
  }
  const counts = new Map<string, number>();
  for (const item of items) {
    if (item.project) counts.set(item.project, (counts.get(item.project) ?? 0) + 1);
  }
  for (const [name, count] of counts) projects.set(name, { id: name, name, count });
  return [...projects.values()];
}

export function relatedIssues(entry: WorkNeedsYouItem, items: readonly WorkItem[]) {
  if (entry.trackerId) {
    const sameSource = scopeItems(items, entry.trackerId);
    const exact = sameSource.filter((issue) => issue.externalBindings?.some((binding) =>
      binding.trackerId === entry.trackerId && binding.externalId === entry.externalId));
    if (entry.externalId) return exact;
    items = sameSource;
  }
  return entry.sessionId
    ? items.filter((issue) => issue.boundSessions?.some((binding) => binding.sessionId === entry.sessionId))
    : [];
}

export function scopeRelations(
  items: readonly WorkItem[], prs: readonly WorkItemPrRow[],
  inbox: readonly WorkNeedsYouItem[], source: string, project: string,
  allItems: readonly WorkItem[] = items,
) {
  const matching = project === 'all' ? items : items.filter((item) => item.project === project);
  const ids = new Map(matching.map((item) => [item.id, item.project]));
  return {
    items: matching,
    // Never join a review by project name. Two accounts may both have a project called Film.
    prs: prs.filter((pr) => ids.has(pr.issueId) && (!pr.project || pr.project === ids.get(pr.issueId))),
    inbox: inbox.filter((entry) => {
      if (entry.trackerId && source !== 'all' && source !== entry.trackerId) return false;
      const related = relatedIssues(entry, allItems);
      if (related.length) return related.some((issue) => ids.has(issue.id));
      return project === 'all' && (source === 'all' || source === (entry.trackerId || 'local'));
    }),
  };
}
