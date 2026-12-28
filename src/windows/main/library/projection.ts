import type { OutputAssetKind, OutputAssetRecord } from '../../../api/cuemeshNextClient';
import { isProactiveTurn } from '../../../lib/autonomy';
import type { WorkbenchThread } from '../../../types/workbench';
import type { LibraryFilter } from '../../../lib/assistantActions';
import { materialProject, scopedOutputs } from '../materialSearch';
import type { LibraryData } from './data';

export interface LibraryEntry {
  record: OutputAssetRecord;
  source: 'indexed' | 'magpie' | 'thread';
  project: string | null;
  thread: WorkbenchThread | null;
  timestamp: string | null;
  location: { type: 'artifact' | 'media' | 'file' | 'external'; value: string };
  key: string;
}

const mediaKinds: Record<string, OutputAssetKind> = {
  mp4: 'video', webm: 'video', mov: 'video', m4v: 'video',
  png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', gif: 'image', svg: 'image',
  mp3: 'audio', wav: 'audio', glb: 'model3d', gltf: 'model3d', usd: 'model3d',
  usda: 'model3d', usdc: 'model3d', fbx: 'model3d', blend: 'model3d', html: 'space', pdf: 'document',
};

function timestamp(value?: string | number | null) {
  if (!value || (typeof value === 'string' && !/^\d{4}-\d\d-\d\d/.test(value))) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function* threadMedia(thread: WorkbenchThread): Generator<OutputAssetRecord> {
  for (const [index, turn] of thread.turns.entries()) {
    if (turn.kind === 'fresh-start' || isProactiveTurn(turn)) continue;
    const links = turn.replyMarkdown?.match(/(?:\/artifacts\/|https?:\/\/|file:\/\/\/)[^\s)"'\x60<>\]]+/gi) ?? [];
    const refs = [...links, ...(turn.replyPictures ?? []).map((picture) => picture.src)
      .filter((src) => /^(?:\/artifacts\/|https?:\/\/|file:\/\/\/)/i.test(src))];
    for (const [i, ref] of refs.entries()) {
      const path = ref.replace(/[.,;:]+$/, '');
      const name = path.split(/[?#]/)[0].split(/[\\/]/).pop() || '';
      const ext = name.split('.').pop()?.toLowerCase() || '';
      if (!Object.hasOwn(mediaKinds, ext)) continue;
      yield {
        id: 'local_' + JSON.stringify([thread.id, turn.id, i]),
        kind: mediaKinds[ext], title: name, path, session_id: thread.cuemeshSessionId,
        session_title: thread.title, message_id: turn.runId || turn.id, turn_index: index,
        agent_id: thread.agentId, snippet: (turn.userText || turn.replyMarkdown || '').slice(0, 110),
        created_at: timestamp(turn.startedAtMs) ?? timestamp(turn.timestamp) ?? '',
      };
    }
  }
}

function normalized(path: string) {
  const clean = path.replace(/\\/g, '/').replace(/\/+$/, '');
  return /^[a-z]:\//i.test(clean) ? clean.toLowerCase() : clean;
}

function locate(record: OutputAssetRecord, project: string | null, studio: string, origin: string): LibraryEntry['location'] | null {
  let path = record.path;
  if (!path || /[\x00-\x1f\x7f]/.test(path) || path.length > 4096) return null;
  if (typeof record.metadata?.artifact_id === 'string') return { type: 'artifact', value: record.metadata.artifact_id };
  if (/^https?:\/\//i.test(path) || path.startsWith('/api/v1/files/stream?')) {
    const url = new URL(path, origin);
    if (url.username || url.password) return null;
    if (url.origin === studio && url.pathname.startsWith('/artifacts/')) path = url.pathname;
    else if (url.origin === origin && url.pathname === '/api/v1/files/stream') path = url.searchParams.get('path') || '';
    else if (url.origin === origin && /^\/(?:a|api\/v1\/artifacts)\//.test(url.pathname)) path = url.pathname;
    else return { type: 'external', value: url.href };
  }
  const artifact = /^\/(?:a|api\/v1\/artifacts)\/([^/?#]+)$/.exec(path);
  if (artifact) return { type: 'artifact', value: decodeURIComponent(artifact[1]) };
  if (path.startsWith('/artifacts/')) {
    const value = path.split(/[?#]/)[0];
    const decoded = decodeURIComponent(value);
    if (/[\\\x00-\x1f]/.test(decoded) || decoded.split('/').some((p) => p === '.' || p === '..')) return null;
    return { type: 'media', value };
  }
  if (!project) return null;
  if (path.startsWith('file:///')) {
    path = decodeURIComponent(new URL(path).pathname).replace(/^\/([a-z]:\/)/i, '$1');
  }
  const root = normalized(project);
  const file = normalized(path);
  if (!root || !/^(?:[a-z]:\/|\/(?!\/))/i.test(file) || !file.startsWith(root + '/') ||
      file.slice(2).includes(':') || path.trim() !== path ||
      /[\x00-\x1f]|(?:^|\/)\.\.?(?:\/|$)/.test(file)) return null;
  return { type: 'file', value: path };
}

/** Apply the live roster before deduplication. An unauthorized duplicate must never mask a visible origin. */
export function libraryEntries(
  data: LibraryData, threads: WorkbenchThread[], agentId: string, studio: string, origin: string,
): LibraryEntry[] {
  const bySession = new Map(threads.map((thread) => [thread.cuemeshSessionId, thread]));
  const spaces = new Map(data.spaces.filter((space) =>
    (!space.author_agent || space.author_agent === agentId) && /^[\w.-]+$/.test(space.id) &&
    space.id !== '.' && space.id !== '..').map((space) => [space.id, space]));
  const entries: LibraryEntry[] = [];
  const add = (record: OutputAssetRecord, source: LibraryEntry['source'], thread: WorkbenchThread | null) => {
    const project = thread ? materialProject(thread) || null : null;
    let location: LibraryEntry['location'];
    try {
      location = locate(record, project, studio, origin);
    } catch {
      return; // Invalid URL or malformed percent escape in a historical message.
    }
    if (!location) return;
    const space = location.type === 'artifact' ? spaces.get(location.value) : null;
    if (location.type === 'artifact' && (!space || (project && space.project_id && project !== space.project_id))) return;
    const key = JSON.stringify([location.type, location.type === 'file' ? normalized(location.value) : location.value]);
    entries.push({
      record, source, thread, project: project || space?.project_id || null,
      location, key, timestamp: timestamp(record.created_at),
    });
  };
  for (const item of scopedOutputs(data.indexed, threads, data.children)) {
    const thread = bySession.get(item.session_id!) ?? bySession.get(item.parent_session_id!);
    if (thread) add(item, 'indexed', thread);
  }
  for (const sp of spaces.values()) {
    add({
      id: 'space_' + sp.id, kind: 'space', title: sp.title || sp.id, path: '/api/v1/artifacts/' + sp.id,
      snippet: sp.description, created_at: sp.updated_at || sp.created_at,
      metadata: { artifact_id: sp.id, version: sp.version },
    }, 'magpie', null);
  }
  for (const thread of threads) {
    for (const record of threadMedia(thread)) add(record, 'thread', thread);
  }
  return entries;
}

function recent(a: LibraryEntry, b: LibraryEntry) {
  return (b.timestamp ?? '').localeCompare(a.timestamp ?? '') || a.key.localeCompare(b.key) ||
    a.record.id.localeCompare(b.record.id);
}

export function filterLibrary(entries: LibraryEntry[], filter: LibraryFilter) {
  const text = filter.query?.trim().toLocaleLowerCase();
  const results = new Map<string, LibraryEntry>();
  const from = filter.from && Date.parse(filter.from);
  const to = filter.to && Date.parse(filter.to);
  for (const entry of entries) {
    const { record, thread, timestamp: date } = entry;
    if (filter.project && entry.project !== filter.project) continue;
    if (filter.threadId && thread?.id !== filter.threadId) continue;
    if (filter.kind && record.kind !== filter.kind) continue;
    if ((filter.from || filter.to) && (!date || (filter.from && Date.parse(date) < from) ||
        (filter.to && Date.parse(date) >= to))) continue;
    if (text && ![record.title, record.snippet, record.path, record.issue_key]
      .some((value) => value?.toLocaleLowerCase().includes(text))) continue;
    const previous = results.get(entry.key);
    // Prefer an indexed origin over a copied chat link or an unbound Space.
    if (!previous || (!previous.thread && thread) ||
        (previous.source === entry.source && recent(entry, previous) < 0)) results.set(entry.key, entry);
  }
  return Array.from(results.values()).sort(recent);
}
