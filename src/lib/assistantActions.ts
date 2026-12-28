import type { OutputAssetKind } from '../api/cuemeshNextClient';

export type CollaborationKind = 'task' | 'review' | 'inbox';
export type CollaborationFilter = { source?: string; project?: string };
export type Page = { limit?: number; offset?: number };
export type LibraryFilter = {
  project?: string;
  threadId?: string;
  kind?: OutputAssetKind;
  query?: string;
  from?: string;
  to?: string;
};

export type AssistantActionParams = {
  get_collaboration_state: CollaborationFilter;
  list_collaboration_items: CollaborationFilter & Page & { kind?: CollaborationKind };
  open_collaboration_item: CollaborationFilter & { id: string };
  query_library: LibraryFilter & Page;
  open_library_item: { id: string; target?: 'preview' | 'origin' };
};
export type AssistantAction = keyof AssistantActionParams;
export type AssistantRequest = {
  [K in AssistantAction]: { action: K; params: AssistantActionParams[K] };
}[AssistantAction];

export const actionFields = {
  get_collaboration_state: ['source', 'project'],
  list_collaboration_items: ['source', 'project', 'kind', 'limit', 'offset'],
  open_collaboration_item: ['id', 'source', 'project'],
  query_library: ['project', 'threadId', 'kind', 'query', 'from', 'to', 'limit', 'offset'],
  open_library_item: ['id', 'target'],
} satisfies { [K in AssistantAction]: (keyof AssistantActionParams[K])[] };
export const ASSISTANT_ACTIONS: readonly AssistantAction[] = Object.freeze(Object.keys(actionFields) as AssistantAction[]);

export function isAssistantAction(action: string): action is AssistantAction {
  return Object.hasOwn(actionFields, action);
}

export const libraryKinds: OutputAssetKind[] = [
  'video', 'image', 'audio', 'document', 'space', 'model3d', 'code', 'archive',
];

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) return false;
  const day = value.slice(0, 10);
  return Number.isFinite(Date.parse(value)) && new Date(day).toISOString().startsWith(day);
}

/** Reject misspelled filters and caller-supplied paths, URLs or authority instead of widening a read. */
export function parseRequest(action: AssistantAction, params: unknown): AssistantRequest | null {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return null;
  const fields: readonly string[] = actionFields[action];
  for (const [field, value] of Object.entries(params)) {
    if (!fields.includes(field)) return null;
    if (field === 'limit' || field === 'offset') {
      if (!Number.isSafeInteger(value) || (field === 'limit' ? value < 1 || value > 100 : value < 0)) return null;
      continue;
    }
    if (typeof value !== 'string' || !value.trim() || value !== value.trim() ||
        value.length > (field === 'project' ? 4096 : 256) || /[\u0000-\u001f\u007f]/.test(value)) return null;
    if (field === 'kind') {
      const kinds: string[] = action === 'query_library' ? libraryKinds : ['task', 'review', 'inbox'];
      if (!kinds.includes(value)) return null;
    }
    if (field === 'target' && !['preview', 'origin'].includes(value)) return null;
    if ((field === 'from' || field === 'to') && !validDate(value)) return null;
  }
  if (fields.includes('id') && !Object.hasOwn(params, 'id')) return null;
  const request = { action, params: { ...params } } as AssistantRequest;
  if (request.action === 'query_library') {
    const { from, to } = request.params;
    if (from && to && Date.parse(from) >= Date.parse(to)) return null;
  }
  return request;
}

export function pageOf<T>(items: T[], { limit = 20, offset = 0 }: Page) {
  const end = offset + limit;
  return {
    items: items.slice(offset, end), total: items.length, offset,
    nextOffset: end < items.length ? end : null,
  };
}

// A reference is an opaque locator only. Every open rebuilds the authorized index before lookup.
export async function stableId(namespace: string, scope: string, identity: string) {
  const bytes = new TextEncoder().encode(JSON.stringify([namespace, scope, identity]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return namespace + '_' + Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function readFailure(error: unknown) {
  const status = error && typeof error === 'object' && 'status' in error ? error.status : null;
  if (status === 401 || status === 403 || error === 'denied') return { status: 'denied' } as const;
  if (status === 404 || status === 410 || error === 'missing_file') return { status: 'missing_file' } as const;
  if (error === 'unavailable') return { status: 'unavailable' } as const;
  return { status: 'disconnected' } as const;
}
