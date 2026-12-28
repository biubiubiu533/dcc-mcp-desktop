import { invoke } from '@tauri-apps/api/core';
import { readMagpieArtifact } from '../../../api/artifactsClient';
import { cuemeshClient } from '../../../api/cuemeshClient';
import { loopbackAwareFetch } from '../../../api/tauriLoopbackFetch';
import { isTauriShell, resolveCueMeshOrigin, resolveWorkspaceStreamUrl } from '../../../platform/platformAdapter';
import { useExternalSessionsStore } from '../../../stores/useExternalSessionsStore';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import { readFailure } from '../../../lib/assistantActions';
import { canSearchLocal, materialProject, materialThreads } from '../materialSearch';
import type { LibraryEntry } from './projection';

type Current = (selectedThread?: string) => boolean;
const state = () => useWorkbenchStore.getState();

function hasOrigin(entry: LibraryEntry) {
  const { threads, leadAgentId } = state();
  return materialThreads(threads, leadAgentId, true).some((t) =>
    t.id === entry.thread?.id && t.cuemeshSessionId === entry.thread.cuemeshSessionId &&
    materialProject(t) === materialProject(entry.thread));
}

async function openOrigin(entry: LibraryEntry, current: Current) {
  const { thread, record } = entry;
  if (!thread || !hasOrigin(entry)) return { status: 'origin_unavailable' } as const;
  useExternalSessionsStore.getState().closeExternalSession();
  state().setRailView('home');
  try {
    await state().selectThread(thread.id);
  } catch {
    return { status: 'origin_unavailable' } as const;
  }
  const selected = state().threads.find((t) => t.id === thread.id);
  if (!current(thread.id) || state().activeThreadId !== thread.id || state().railView !== 'home' ||
      !hasOrigin(entry) || (!selected?.historyLoaded && !selected?.running && !selected?.turns.length)) {
    return { status: 'origin_unavailable' } as const;
  }
  if (record.session_id === thread.cuemeshSessionId && (record.message_id || record.turn_index != null)) {
    window.requestAnimationFrame(() => {
      if (!current(thread.id) || state().activeThreadId !== thread.id || state().railView !== 'home') return;
      window.dispatchEvent(new CustomEvent('dcc:jump-to-turn', {
        detail: { turnAnchor: record.message_id ?? undefined, turnIndex: record.turn_index ?? undefined },
      }));
    });
  }
  return { status: 'ok', threadId: thread.id } as const;
}

function activeTab() {
  const { activeRightTabId, rightTabs, rightPaneCollapsed } = state();
  return rightPaneCollapsed ? undefined : rightTabs.find((tab) => tab.id === activeRightTabId);
}

async function openPreview(entry: LibraryEntry, current: Current) {
  const { location, record, project } = entry;
  const canOpen = () => current() && (!entry.thread || hasOrigin(entry));
  if (!canOpen()) return { status: 'stale' } as const;
  if (location.type === 'artifact') {
    const manifest = await readMagpieArtifact(location.value);
    if (!canOpen()) return { status: 'stale' } as const;
    if (manifest.id !== location.value || (manifest.author_agent && manifest.author_agent !== state().leadAgentId) ||
        (manifest.project_id && manifest.project_id !== project)) return { status: 'denied' } as const;
    state().setRailView('home');
    state().openArtifactTab({ artifactId: location.value, title: record.title });
    return { status: activeTab()?.artifactId === location.value ? 'ok' : 'unavailable' } as const;
  }

  // A link in a reply is not permission to contact a third party or read an arbitrary local path.
  if (location.type === 'external') return { status: 'unsupported' } as const;
  const studio = cuemeshClient.getStudioBridgeUrl();
  if (!canSearchLocal(cuemeshClient.getBaseUrl(), resolveCueMeshOrigin(), isTauriShell(), window.location?.origin) ||
      !canSearchLocal(studio, studio, true)) return { status: 'denied' } as const;
  let path = location.value;
  if (location.type === 'file') {
    if (!project || !isTauriShell()) return { status: 'denied' } as const;
    path = await invoke<string>('inspect_library_file', { projectRoot: project, path });
    if (!canOpen()) return { status: 'stale' } as const;
  }
  if (location.type === 'media' || record.kind === 'video' || record.kind === 'image') {
    const url = location.type === 'media' ? studio + path : resolveWorkspaceStreamUrl(path);
    const response = await loopbackAwareFetch(url, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { ...(location.type === 'file' ? cuemeshClient.getAuthHeaders() : {}), Range: 'bytes=0-0' },
    });
    await response.body?.cancel();
    if (!canOpen()) return { status: 'stale' } as const;
    if (!response.ok) return readFailure(response);
    const type = response.headers.get('content-type')?.split(';')[0];
    if ((record.kind === 'image' || record.kind === 'video') && (type === 'text/html' || type === 'application/json')) {
      return { status: 'unavailable' } as const;
    }
    state().setRailView('home');
    if (record.kind === 'image' || record.kind === 'video') {
      state().openMediaInRightPane(url, record.title, record.kind);
    } else {
      state().openBrowserTab(url, record.title);
    }
    return { status: activeTab()?.url === url ? 'ok' : 'unavailable' } as const;
  }

  state().setRailView('home');
  const previous = state().loadedFiles;
  await state().openFileInRightPane(path, record.title);
  if (!canOpen()) return { status: 'stale' } as const;
  const tab = activeTab();
  if (!tab?.filePath || tab.filePath.replace(/\\/g, '/') !== path.replace(/\\/g, '/')) {
    return { status: 'unavailable' } as const;
  }
  const loaded = state().loadedFiles[tab.filePath];
  // The workspace opener reports failures via toast and can leave an older copy of the same tab active.
  if (!loaded || previous[tab.filePath] === loaded) return { status: 'unavailable' } as const;
  return { status: loaded.exists === false ? 'missing_file' : 'ok' } as const;
}

export async function openLibraryEntry(entry: LibraryEntry, target: 'preview' | 'origin', current: Current) {
  if (!current()) return { status: 'stale' } as const;
  try {
    return target === 'origin' ? await openOrigin(entry, current) : await openPreview(entry, current);
  } catch (error) {
    return readFailure(error);
  }
}
