import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AgentDeliverableItem } from '@auroraview/agent-ui/deliverables';
import { cuemeshClient } from '../../../api/cuemeshClient';
import { bindCueMeshConnection, listLibraryOutputs, type OutputAssetRecord } from '../../../api/cuemeshNextClient';
import { isTauriShell, resolveCueMeshOrigin } from '../../../platform/platformAdapter';
import { useExternalSessionsStore } from '../../../stores/useExternalSessionsStore';
import { useWorkbenchStore } from '../../../stores/useWorkbenchStore';
import {
  canSearchLocal, materialProject, materialThreads, scopedOutputs, sentMaterials, type SentMaterial,
} from '../materialSearch';
import { emptyLibrary, loadLibraryData } from './data';
import { filterLibrary, libraryEntries } from './projection';
import { openLibraryEntry } from './open';

type LibraryHost = Pick<ReturnType<typeof useWorkbenchStore.getState>,
  'threads' | 'leadAgentId' | 'cuemeshOnline' | 'bootstrapPhase' | 'liveRosterRevision' |
  'selectThread' | 'setRailView' | 'showToast'>;

export function useLibrarySearch(host: LibraryHost, notLoaded: string) {
  const { threads, leadAgentId, cuemeshOnline, bootstrapPhase, liveRosterRevision, selectThread, setRailView, showToast } = host;
  const sameConnection = useMemo(bindCueMeshConnection, [leadAgentId, liveRosterRevision]);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('all');
  const [project, setProject] = useState('');
  const [matches, setMatches] = useState<Awaited<ReturnType<typeof cuemeshClient.searchSessions>>>([]);
  const [extraOutputs, setExtraOutputs] = useState<OutputAssetRecord[]>([]);
  const request = useRef(0);
  const [searchState, setSearchState] = useState<'idle' | 'searching' | 'done' | 'error'>('idle');
  const ready = cuemeshOnline && bootstrapPhase === 'ready' && sameConnection() &&
    liveRosterRevision === cuemeshClient.getConnectionRevision();
  const roster = useMemo(() => materialThreads(threads, leadAgentId, ready), [threads, leadAgentId, ready]);
  const [library, setLibrary] = useState(emptyLibrary);
  const entries = useMemo(() => ready ? libraryEntries(
    { ...library, indexed: [...library.indexed, ...extraOutputs] }, roster, leadAgentId,
    cuemeshClient.getStudioBridgeUrl(), cuemeshClient.getBaseUrl(),
  ) : [], [library, extraOutputs, roster, leadAgentId, ready]);
  const projects = useMemo(() => Array.from(new Set([
    ...roster.map(materialProject), ...entries.map((entry) => entry.project),
  ].filter(Boolean))), [roster, entries]);
  const scope = useMemo(() => project ? roster.filter((th) => materialProject(th) === project) : roster, [roster, project]);
  const text = query.trim().toLocaleLowerCase();
  const local = ready && canSearchLocal(cuemeshClient.getBaseUrl(), resolveCueMeshOrigin(), isTauriShell(),
    typeof window !== 'undefined' ? window.location?.origin : undefined);
  const clearSearch = useCallback(() => {
    request.current++;
    setMatches([]);
    setExtraOutputs([]);
    setSearchState('idle');
  }, []);
  useEffect(() => {
    setProject('');
    clearSearch();
    return () => { request.current++; };
  }, [clearSearch, leadAgentId, ready, liveRosterRevision]);
  const searchLocal = async () => {
    if (!text || !local || !scope.length || liveRosterRevision !== cuemeshClient.getConnectionRevision()) return;
    const serial = ++request.current;
    const base = cuemeshClient.getBaseUrl();
    setSearchState('searching');
    const [sessions, assets] = await Promise.allSettled([
      cuemeshClient.searchSessions({ query: query.trim(), agentId: leadAgentId, includeArchived: false, limit: 50 }),
      listLibraryOutputs({ q: query.trim(), limit: 200 }),
    ]);
    if (serial !== request.current || !sameConnection() || base !== cuemeshClient.getBaseUrl() ||
        liveRosterRevision !== cuemeshClient.getConnectionRevision()) return;
    const ids = new Set(scope.map((thread) => thread.cuemeshSessionId));
    setMatches(sessions.status === 'fulfilled' ? sessions.value.filter((hit) => ids.has(hit.session_id)) : []);
    setExtraOutputs(assets.status === 'fulfilled' ? scopedOutputs(assets.value.items ?? [], scope, library.children) : []);
    setSearchState(sessions.status === 'fulfilled' && assets.status === 'fulfilled' ? 'done' : 'error');
  };
  const sent = useMemo(() => sentMaterials(scope, matches), [scope, matches]);
  const rows = useMemo(() => sent.filter((item) => (kind === 'all' || kind === 'sent' || item.kind === kind) &&
    (!text || item.label.toLocaleLowerCase().includes(text))), [sent, kind, text]);
  const jumpToMessage = async (item: SentMaterial) => {
    if (!sameConnection() || liveRosterRevision !== cuemeshClient.getConnectionRevision()) return;
    if (!scope.some((th) => th.id === item.threadId && th.cuemeshSessionId === item.sessionId)) return;
    useExternalSessionsStore.getState().closeExternalSession();
    setRailView('home');
    await selectThread(item.threadId).catch(() => undefined);
    const state = useWorkbenchStore.getState();
    const source = state.threads.find((th) => th.id === item.threadId && th.cuemeshSessionId === item.sessionId);
    if (!sameConnection() || liveRosterRevision !== cuemeshClient.getConnectionRevision() || !source || state.activeThreadId !== source.id || state.railView !== 'home') return;
    const turn = source.turns.find((entry) => entry.id === item.messageId);
    if (!turn) {
      showToast(notLoaded);
      return;
    }
    window.requestAnimationFrame(() => {
      const latest = useWorkbenchStore.getState();
      if (!sameConnection() || latest.activeThreadId !== item.threadId || latest.railView !== 'home') return;
      window.dispatchEvent(new CustomEvent('dcc:jump-to-turn', {detail: { turnAnchor: turn.id }}));
    });
  };
  const [loading, setLoading] = useState(false);

  const loadSerial = useRef(0);
  const loadLibrary = useCallback(async () => {
    if (!ready) return;
    const serial = ++loadSerial.current;
    const current = () => serial === loadSerial.current && sameConnection() && liveRosterRevision === cuemeshClient.getConnectionRevision();
    setLoading(true);
    try {
      const live = materialThreads(useWorkbenchStore.getState().threads, leadAgentId, true);
      const fresh = await loadLibraryData(live, current);
      if (current()) setLibrary(fresh);
    } catch {
      if (current()) {
        setLibrary(emptyLibrary);
        setExtraOutputs([]);
        setSearchState('error');
      }
    } finally {
      if (current()) setLoading(false);
    }
  }, [ready, leadAgentId, liveRosterRevision, sameConnection]);

  useEffect(() => {
    setLibrary(emptyLibrary);
    void loadLibrary();
    return () => { loadSerial.current++; };
  }, [loadLibrary]);

  const filtered = useMemo(() => filterLibrary(entries, { project, query: text }), [entries, project, text]);
  const openItem = async (item: AgentDeliverableItem, target: 'preview' | 'origin') => {
    const entry = filtered.find((candidate) => candidate.record.id === item.id && candidate.record.path === item.path);
    const current = () => {
      const state = useWorkbenchStore.getState();
      return sameConnection() && state.cuemeshOnline && state.leadAgentId === leadAgentId &&
        state.liveRosterRevision === liveRosterRevision && liveRosterRevision === cuemeshClient.getConnectionRevision();
    };
    if (!entry || !current()) return;
    const result = await openLibraryEntry(entry, target, current);
    if (result.status !== 'ok' && current()) showToast(notLoaded);
  };

  return {
    query, kind, project, projects, scope, text, local, ready, searchState, rows, filtered, loading,
    setKind, searchLocal, jumpToMessage, loadLibrary, openItem,
    changeProject(next: string) { clearSearch(); setProject(next); },
    changeQuery(next: string) { clearSearch(); setQuery(next); },
  };
}
