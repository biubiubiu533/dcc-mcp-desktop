import type { AgentDeliverableItem } from '@auroraview/agent-ui/deliverables';
import { cuemeshClient } from '../../api/cuemeshClient';
import { classifyFileExtension } from '../../lib/fileUri';
import { normalizeWorkspaceMediaUrl, resolveWorkspaceStreamUrl } from '../../platform/platformAdapter';
import type { LoadedWorkspaceFile, WorkspaceFileItem } from '../../types/workbench';

export interface ResourceFile {
  key: string;
  name: string;
  detail: string;
  source: { kind: 'workspace'; path: string } | { kind: 'output'; url: string } | { kind: 'import'; file: File };
}

const normalize = (path: string) => path.replace(/\\/g, '/');

function safePath(raw: string) {
  const path = normalize(raw);
  return path && !path.startsWith('//') && !/[\x00-\x1f?#]|(?:^|\/)\.\.?(?:\/|$)|%[a-f\d]{2}/i.test(path) &&
    (!/^[a-z][\w+.-]*:/i.test(path) || /^[a-z]:\//i.test(path));
}

export function workspaceEntry(file: WorkspaceFileItem): ResourceFile {
  return {
    key: JSON.stringify(['workspace', normalize(file.path), file.updatedAt, file.sizeBytes]),
    name: file.name, detail: file.relativePath, source: { kind: 'workspace', path: file.path },
  };
}

/** Accept only the selected service's file routes. A path in chat is never a filesystem grant. */
function fileRoute(raw: string, expectedPath?: string) {
  try {
    const base = new URL(cuemeshClient.getBaseUrl());
    const url = new URL(raw, base);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.hash || url.origin !== base.origin) return;
    const prefix = base.pathname.replace(/\/$/, '');
    if (!url.pathname.startsWith(prefix + '/')) return;
    const route = url.pathname.slice(prefix.length);
    if (route.startsWith('/artifacts/') && !expectedPath && safePath(decodeURIComponent(route))) return url.href;
    if (!['/api/v1/files/stream', '/api/media', '/api/image-preview'].includes(route)) return;
    const paths = url.searchParams.getAll('path');
    if (paths.length !== 1 || !safePath(paths[0]) || (expectedPath && normalize(paths[0]) !== normalize(expectedPath))) return;
    const resolved = normalizeWorkspaceMediaUrl(url.href);
    if (new URL(resolved).origin === base.origin) return resolved;
  } catch {
    return;
  }
}

export function outputEntry(item: AgentDeliverableItem): ResourceFile | undefined {
  if (!item.path || item.metadata?.artifact_id) return;
  const path = item.path;
  const artifact = path.startsWith('/artifacts/');
  if (item.id.startsWith('local_') && !artifact) return;
  const direct = artifact || /^(?:https?:\/\/|\/api\/)/i.test(path);
  if (!direct && !safePath(path)) return;
  const url = direct ? fileRoute(path) : fileRoute(item.previewUrl || resolveWorkspaceStreamUrl(path), path);
  if (!url) return;
  const parsed = new URL(url);
  if (artifact && !parsed.pathname.startsWith('/artifacts/')) return;
  const target = parsed.pathname.startsWith('/artifacts/') ? decodeURIComponent(parsed.pathname) : parsed.searchParams.get('path');
  const name = target && normalize(target).split('/').pop();
  if (!name) return;
  return {
    key: JSON.stringify(['output', item.sessionId, item.id, path, item.createdAt, item.sizeBytes]),
    name, detail: item.sessionTitle || item.title, source: { kind: 'output', url },
  };
}

function previewKind(name: string): LoadedWorkspaceFile['mediaKind'] {
  const { mediaKind, ext } = classifyFileExtension(name);
  if (mediaKind === 'video' || mediaKind === 'image') return mediaKind;
  if (ext === '.pptx' || ext === '.potx') return 'presentation';
  if (ext === '.htm' || ext === '.html') return 'html';
  return null;
}

/** Object URLs are owned by the caller and revoked when the selected preview changes. */
export async function loadResourceFile(entry: ResourceFile, signal: AbortSignal): Promise<LoadedWorkspaceFile> {
  const { source, name } = entry;
  if (source.kind === 'workspace') {
    if (!safePath(source.path)) throw new Error('Invalid workspace path');
    const loaded = await cuemeshClient.readWorkspaceFile(source.path, signal);
    if (loaded.exists === false || normalize(loaded.path) !== normalize(source.path) || loaded.name !== name) {
      throw new Error('Workspace file changed');
    }
    const url = fileRoute(loaded.mediaUrl || resolveWorkspaceStreamUrl(loaded.path), loaded.path);
    if (!url) throw new Error('Invalid workspace stream');
    const kind = previewKind(loaded.name);
    return { ...loaded, mediaKind: loaded.mediaKind && loaded.mediaKind !== kind ? null : kind, mediaUrl: url };
  }

  const file = source.kind === 'import' ? source.file : undefined;
  const mediaKind = previewKind(name);
  const content = file && mediaKind === 'html' ? await file.text() : '';
  signal.throwIfAborted();
  return {
    exists: true, path: name, name, mediaKind, ext: classifyFileExtension(name).ext,
    content, language: '', sizeBytes: file?.size ?? 0, updatedAt: '',
    mediaUrl: source.kind === 'import' ? URL.createObjectURL(source.file) : source.url,
  };
}

export async function downloadOriginal(file: LoadedWorkspaceFile, signal: AbortSignal) {
  if (!file.mediaUrl) throw new Error('Missing file source');
  const response = await fetch(file.mediaUrl, { signal, redirect: 'error' });
  if (!response.ok) throw new Error('Download refused');
  const blob = await response.blob();
  signal.throwIfAborted();
  // Never navigate the webview to an untrusted document, including HTML served inline.
  const url = URL.createObjectURL(blob.slice(0, blob.size, 'application/octet-stream'));
  const link = document.createElement('a');
  link.download = file.name;
  link.href = url;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
