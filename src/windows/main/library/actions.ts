import { cuemeshClient } from '../../../api/cuemeshClient';
import { pageOf, stableId, type AssistantRequest } from '../../../lib/assistantActions';
import type { DesktopReadScope } from '../assistant/scope';
import { materialProject } from '../materialSearch';
import { loadLibraryData } from './data';
import { openLibraryEntry } from './open';
import { filterLibrary, libraryEntries, type LibraryEntry } from './projection';

type LibraryRequest = Extract<AssistantRequest, { action: 'query_library' | 'open_library_item' }>;

function reference(entry: LibraryEntry, scope: DesktopReadScope) {
  // A copied output can have multiple origins. Keep the exact origin chosen by the query.
  return stableId('library', scope.key, JSON.stringify([
    entry.key, entry.project, entry.thread?.cuemeshSessionId ?? null,
  ]));
}

export async function runLibraryAction(request: LibraryRequest, scope: DesktopReadScope) {
  const data = await loadLibraryData(scope.roster(), scope.current);
  if (!scope.current()) return { status: 'stale' } as const;
  const roster = scope.roster();
  const entries = libraryEntries(
    data, roster, scope.agentId, cuemeshClient.getStudioBridgeUrl(), cuemeshClient.getBaseUrl(),
  );
  if (request.action === 'open_library_item') {
    const { id, target = 'preview' } = request.params;
    const refs = await Promise.all(entries.map((entry) => reference(entry, scope)));
    if (!scope.current()) return { status: 'stale' } as const;
    const entry = entries[refs.indexOf(id)];
    if (!entry) return { status: 'denied' } as const;
    const result = await openLibraryEntry(entry, target, scope.current);
    return result.status === 'ok' ? { ...result, id, target } : result;
  }

  const { threadId, project } = request.params;
  if (threadId && !roster.some((thread) => thread.id === threadId)) return { status: 'denied' } as const;
  if (project && !roster.some((thread) => materialProject(thread) === project) &&
      !entries.some((entry) => entry.project === project)) return { status: 'denied' } as const;
  const page = pageOf(filterLibrary(entries, request.params), request.params);
  const items = await Promise.all(page.items.map(async (entry) => ({
    id: await reference(entry, scope), title: entry.record.title.slice(0, 240),
    source: entry.source, kind: entry.record.kind, timestamp: entry.timestamp,
    project: entry.project, threadId: entry.thread?.id ?? null,
    originAvailable: !!entry.thread,
  })));
  if (!scope.current()) return { status: 'stale' } as const;
  return {
    status: items.length ? 'ok' : 'empty', ...page, items,
    fetchedAt: data.fetchedAt, truncated: data.truncated,
  } as const;
}
