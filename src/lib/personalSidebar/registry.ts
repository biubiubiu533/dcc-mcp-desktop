import type { WorkspaceModeId } from '../../config/workspaceModes';
import {
  isRecord, isSidebarId, parseManifest, permissionsFor, SidebarError,
  type SidebarManifest, type SidebarMutation, type SidebarPermission, type SidebarScope,
} from './contract';

export type SidebarStorage = Pick<Storage, 'getItem' | 'setItem'>;
export interface SidebarBinding {
  profile: string;
  project: string | null;
  /** Credential generation guards in-flight approvals but never becomes part of a durable key. */
  generation: number;
}

const prefix = 'dcc_buddy_personal_sidebar_v1:';
const maxEntries = 16;
const maxSize = 64 * 1024;

export function sidebarKey(binding: SidebarBinding, scope: SidebarScope) {
  if (!binding.profile) throw new SidebarError('profile_unavailable', 'Wait for a verified local profile.');
  if (scope === 'project' && !binding.project) {
    throw new SidebarError('project_unavailable', 'Select a conversation bound to a project first.');
  }
  return prefix + JSON.stringify([binding.profile, scope === 'project' ? binding.project : null]);
}

interface History {
  id: string;
  before: unknown;
}

interface Document {
  version: 1;
  revision: number;
  entries: unknown[];
  undo: History | null;
}

interface Layer {
  key: string;
  raw: string | null;
  document: Document;
}

export interface Registry {
  profile: Layer;
  project?: Layer;
}

export interface SidebarTab {
  id: string;
  scope: SidebarScope;
  enabled: boolean;
  manifest: SidebarManifest | null;
  reason?: 'incompatible_version' | 'invalid_manifest' | 'missing_permission' | 'duplicate_id' | 'disabled';
}

export interface SidebarChange {
  operation: SidebarMutation['operation'];
  scope: SidebarScope;
  id: string;
  before: SidebarTab | null;
  after: SidebarTab | null;
  permissions: SidebarPermission[];
  next: Registry;
}

function load(storage: SidebarStorage, key: string): Layer {
  const raw = storage.getItem(key);
  if (raw === null) return { key, raw, document: { version: 1, revision: 0, entries: [], undo: null } };
  let data: unknown;
  if (raw.length <= maxSize) {
    try { data = JSON.parse(raw); } catch { /* Preserve a damaged document for recovery. */ }
  }
  if (!isRecord(data) || data.version !== 1 || !Number.isSafeInteger(data.revision)
    || Number(data.revision) < 0 || !Array.isArray(data.entries) || data.entries.length > maxEntries) {
    throw new SidebarError('storage_incompatible', 'Cannot read this sidebar format. The saved copy has been preserved.');
  }
  const undo = isRecord(data.undo) && isSidebarId(data.undo.id) && 'before' in data.undo
    ? { id: data.undo.id, before: data.undo.before } : null;
  return { key, raw, document: { version: 1, revision: Number(data.revision), entries: data.entries, undo } };
}

export function readRegistry(storage: SidebarStorage, binding: SidebarBinding): Registry {
  return {
    profile: load(storage, sidebarKey(binding, 'profile')),
    project: binding.project ? load(storage, sidebarKey(binding, 'project')) : undefined,
  };
}

function entryId(entry: unknown) {
  if (isRecord(entry) && isRecord(entry.manifest) && isSidebarId(entry.manifest.id)) {
    return entry.manifest.id;
  }
  return null;
}

function inspect(scope: SidebarScope, entry: unknown): SidebarTab | null {
  const id = entryId(entry);
  if (!id || !isRecord(entry)) return null;
  let manifest: SidebarManifest;
  try {
    manifest = parseManifest(entry.manifest);
  } catch (error) {
    return {
      id, scope, enabled: false, manifest: null,
      reason: error instanceof SidebarError && error.code === 'incompatible_version'
        ? 'incompatible_version' : 'invalid_manifest',
    };
  }
  if (entry.enabled === false) return { id, scope, manifest, enabled: false, reason: 'disabled' };
  const required = permissionsFor(manifest);
  const grants = entry.grants;
  if (entry.enabled !== true || !Array.isArray(grants) || grants.length !== required.length
    || !required.every(permission => grants.includes(permission))) {
    return { id, scope, manifest, enabled: false, reason: 'missing_permission' };
  }
  return { id, scope, manifest, enabled: true };
}

/** Derive a single ordered view for the panel, dry runs, and action receipts. */
export function projectSidebar(registry: Registry, mode: WorkspaceModeId) {
  const tabs: SidebarTab[] = [];
  const seen = new Set<string>();
  let invalidEntries = 0;
  for (const scope of ['profile', 'project'] as const) {
    const entries = registry[scope]?.document.entries ?? [];
    const local = new Set<string>();
    for (const entry of entries) {
      const tab = inspect(scope, entry);
      if (!tab || local.has(tab.id)) {
        invalidEntries++;
        continue;
      }
      local.add(tab.id);
      if (seen.has(tab.id) || entries.filter(item => entryId(item) === tab.id).length > 1) {
        tab.enabled = false;
        tab.reason = 'duplicate_id';
      }
      seen.add(tab.id);
      tabs.push(tab);
    }
  }
  tabs.sort((a, b) => (a.manifest?.placement.order ?? Infinity) - (b.manifest?.placement.order ?? Infinity)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const effective = tabs.filter(tab => tab.enabled && tab.manifest?.placement.modes.includes(mode));
  return {
    mode, tabs, effective, invalidEntries, projectAvailable: !!registry.project,
    rollback: {
      profile: registry.profile.document.undo?.id ?? null,
      project: registry.project?.document.undo?.id ?? null,
    },
  };
}

function approved(manifest: SidebarManifest) {
  return { manifest, enabled: true, grants: permissionsFor(manifest) };
}

function nextEntry(request: SidebarMutation, layer: Layer, current: SidebarTab | null) {
  if (request.operation === 'rollback') return layer.document.undo.before;
  if (request.operation === 'install') {
    if (current?.enabled) throw new SidebarError('duplicate_id', 'Disable the existing tab before replacing it.');
    return approved(request.manifest);
  }
  if (!current) throw new SidebarError('not_found', 'This scope does not contain the tab.');
  if (request.operation === 'remove') return null;
  if (!current.enabled || !current.manifest) {
    throw new SidebarError('disabled', 'Reinstall a compatible manifest to enable this tab.');
  }
  if (request.operation === 'disable') return { manifest: current.manifest, enabled: false, grants: [] };
  if (request.order === current.manifest.placement.order) {
    throw new SidebarError('unchanged', 'The tab already has this order.');
  }
  return approved({ ...current.manifest, placement: { ...current.manifest.placement, order: request.order } });
}

/** Plan without writing. A one-tab undo record cannot restore unrelated or newly revoked grants. */
export function planChange(registry: Registry, request: SidebarMutation): SidebarChange {
  const { operation, scope = 'profile' } = request;
  const layer = registry[scope];
  if (!layer) throw new SidebarError('project_unavailable', 'Select a conversation bound to a project first.');
  const { entries, revision, undo } = layer.document;
  const id = request.operation === 'rollback' ? undo?.id
    : request.operation === 'install' ? request.manifest.id : request.id;
  if (!id) throw new SidebarError('no_rollback', 'There is no previous change in this scope.');
  const matches = entries.filter(entry => entryId(entry) === id);
  const existing = matches[0] ?? null;
  const before = inspect(scope, existing);
  const other = scope === 'profile' ? registry.project : registry.profile;
  const replacement = nextEntry(request, layer, before);
  const after = inspect(scope, replacement);
  if (replacement !== null) {
    if (matches.length > 1 || (after?.enabled && other?.document.entries.some(item => entryId(item) === id))) {
      throw new SidebarError('duplicate_id', 'This tab ID is already in use. Remove the duplicate first.');
    }
    if (!after || after.id !== id || (!after.enabled && after.reason !== 'disabled')) {
      throw new SidebarError('invalid_backup', 'Restore a compatible tab by installing a version 1 manifest.');
    }
  }
  const updated = entries.filter(entry => entryId(entry) !== id);
  if (replacement !== null) updated.push(replacement);
  if (updated.length > maxEntries) throw new SidebarError('limit', 'Remove a personal tab before installing another.');
  const document: Document = {
    version: 1, revision: revision + 1, entries: updated,
    undo: operation === 'rollback' || matches.length > 1 || (before && !before.manifest)
      ? null : { id, before: existing },
  };
  return {
    operation, scope, id, before, after,
    permissions: after?.enabled ? permissionsFor(after.manifest) : [],
    next: { ...registry, [scope]: { ...layer, document } },
  };
}

export function isCurrent(storage: SidebarStorage, registry: Registry) {
  return [registry.profile, registry.project].every(layer => !layer || storage.getItem(layer.key) === layer.raw);
}

/** Atomically replace one scoped value including its backup, then verify both layers from storage. */
export function commitChange(storage: SidebarStorage, binding: SidebarBinding, change: SidebarChange): Registry {
  const { scope, next } = change;
  const layer = next[scope];
  const raw = JSON.stringify(layer.document);
  if (raw.length > maxSize || !Number.isSafeInteger(layer.document.revision)) {
    throw new SidebarError('limit', 'This sidebar exceeds its storage limit.');
  }
  if (layer.key !== sidebarKey(binding, scope) || !isCurrent(storage, next)) {
    throw new SidebarError('stale_review', 'The sidebar changed. Review a fresh proposal.');
  }
  storage.setItem(layer.key, raw);
  const persisted = readRegistry(storage, binding);
  const other = scope === 'profile' ? 'project' : 'profile';
  if (persisted[scope]?.raw !== raw || persisted[other]?.raw !== next[other]?.raw) {
    throw new SidebarError('readback_failed', 'Storage did not confirm the change. Read the sidebar again.');
  }
  return persisted;
}
