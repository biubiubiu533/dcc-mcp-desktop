import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runFrontendStorageMigrations, type StorageLike } from '../storageMigration';
import { SIDEBAR_MODES, type SidebarManifest } from './contract';
import { sidebarKey, type SidebarBinding } from './registry';
import { SidebarRuntime, type SidebarState } from './runtime';

class MemoryStorage implements StorageLike {
  private values = new Map<string, string>();
  get length() { return this.values.size; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}

const binding: SidebarBinding = { profile: 'profile-A', project: '/private/project', generation: 1 };
const profileKey = sidebarKey(binding, 'profile');
const manifest: SidebarManifest = {
  version: 1, id: 'personal.review', title: 'Review', view: 'review',
  placement: { order: 100, modes: [...SIDEBAR_MODES] },
  dataSources: ['approvals', 'runs'], triggers: ['approval_requested', 'run_finished'],
};
const install = { operation: 'install', manifest };
const second = { ...manifest, id: 'personal.activity', title: 'Activity', view: 'activity', triggers: [] };
let storage: MemoryStorage;
let state: SidebarState;
let runtime: SidebarRuntime;
const list = () => runtime.dispatch({ operation: 'list' }).sidebar;
const token = () => runtime.getSnapshot().review.token;

function start(context = binding) {
  runtime?.disconnect();
  runtime = new SidebarRuntime(storage, () => state);
  runtime.bind(context);
}

function apply(input: unknown) {
  expect(runtime.dispatch(input)).toMatchObject({ ok: false, code: 'approval_required' });
  const response = runtime.decide(token(), true);
  expect(response).toMatchObject({ ok: true, code: 'applied' });
  return response.sidebar;
}

beforeEach(() => {
  storage = new MemoryStorage();
  state = {
    workspaceMode: 'muse', layoutOverrides: { minimalSidebar: true }, threads: [],
    pendingApprovalsBySession: {}, resolvingApprovalIds: {}, activeThreadId: null,
  };
  start();
});

afterEach(() => {
  runtime.disconnect();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('profile-backed personal sidebar', () => {
  it('installs beside three native views, persists order through restart and the real upgrade path, and removes all triggers', () => {
    runFrontendStorageMigrations(storage, '0.1.18', 100);
    const defaults = ['home', 'plugins', 'files'];
    expect(list().order).toEqual(defaults);
    const registered = apply(install);
    expect(registered.order).toEqual([...defaults, manifest.id]);
    expect(registered.registrations).toEqual([{ id: manifest.id, events: manifest.triggers }]);
    apply({ operation: 'install', manifest: second });
    expect(list().order).toEqual([...defaults, second.id, manifest.id]);
    const order = [...defaults, manifest.id, second.id];
    expect(apply({ operation: 'reorder', id: manifest.id, order: 0 }).order).toEqual(order);
    start({ ...binding, generation: 2 });
    expect(list().order).toEqual(order);
    const upgrade = runFrontendStorageMigrations(storage, '1.0.0', 200);
    expect(upgrade.upgradedAcrossVersions).toBe(true);
    start({ ...binding, generation: 3 });
    expect(list().order).toEqual(order);
    for (const mode of SIDEBAR_MODES) {
      const old = state;
      state = { ...old, workspaceMode: mode };
      runtime.observe(state, old);
      const snapshot = list();
      expect(snapshot.order).toEqual([...snapshot.builtIns, manifest.id, second.id]);
      expect(snapshot.registrations).toHaveLength(1);
    }
    start({ ...binding, profile: 'profile-B' });
    expect(list().order).toEqual(list().builtIns);
    expect(list().registrations).toEqual([]);
    expect(list().rollback.profile).toBeNull();
    state = { ...state, workspaceMode: 'muse' };
    start();
    expect(list().order).toEqual(order);
    expect(apply({ operation: 'remove', id: manifest.id }).registrations).toEqual([]);
    start();
    expect(list().order).toEqual([...defaults, second.id]);
    expect(list().registrations).toEqual([]);
  });

  it('keeps validation and preview inert and returns defensive, path-free readback', () => {
    const validated = runtime.dispatch({ operation: 'validate', manifest });
    expect(validated.permissions).toEqual(['read:approvals', 'read:runs', 'badge:approval_requested', 'badge:run_finished']);
    const preview = runtime.dispatch({ operation: 'preview', manifest, scope: 'project' });
    expect(preview.preview.effective[0].scope).toBe('project');
    expect(preview.sidebar.effective).toEqual([]);
    expect(list().pending).toBeNull();
    expect(list().registrations).toEqual([]);
    expect(storage.length).toBe(0);
    const input = structuredClone(install);
    const receipt = runtime.dispatch(input);
    expect(receipt.sidebar.pending).toEqual({ operation: 'install', scope: 'profile', id: manifest.id });
    expect(storage.length).toBe(0);
    input.manifest.id = 'personal.other';
    receipt.permissions.length = 0;
    expect(runtime.getSnapshot().review.permissions).toHaveLength(4);
    runtime.decide(token(), true);
    const snapshot = list();
    expect(JSON.stringify(snapshot)).not.toMatch(/profile-A|private|token|unread|raw|grants/);
    snapshot.effective[0].manifest.title = 'External mutation';
    expect(list().tabs[0].manifest.title).toBe('Review');
    expect(runtime.dispatch(install).code).toBe('duplicate_id');
    expect(runtime.dispatch({ ...install, scope: 'project' }).code).toBe('duplicate_id');
    expect(runtime.dispatch({ operation: 'reorder', id: manifest.id, order: 100 }).code).toBe('unchanged');
    expect(runtime.dispatch({ operation: 'remove', id: manifest.id, scope: 'project' }).code).toBe('not_found');
    expect(runtime.dispatch({ operation: 'remove', id: 'home' }).code).toBe('invalid_input');
  });

  it('requires an explicit current decision, blocks replacement, times out and rejects a stale profile or project', () => {
    vi.useFakeTimers();
    runtime.dispatch(install);
    const original = token();
    expect(runtime.dispatch({ operation: 'install', manifest: second }).code).toBe('review_pending');
    expect(runtime.decide(original + 1, true).code).toBe('stale_review');
    expect(runtime.decide(original, false).code).toBe('denied');
    expect(runtime.decide(original, true).code).toBe('stale_review');
    runtime.dispatch(install);
    const pending = token();
    vi.advanceTimersByTime(120_001);
    expect(list().lastDecision.code).toBe('expired');
    expect(runtime.decide(pending, true).code).toBe('stale_review');
    runtime.dispatch(install);
    const old = token();
    runtime.bind({ ...binding, project: '/other' });
    expect(runtime.decide(old, true).code).toBe('stale_review');
    runtime.dispatch(install);
    const former = token();
    runtime.bind({ ...binding, profile: 'profile-B' });
    expect(runtime.decide(former, true).code).toBe('stale_review');
    expect(storage.length).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('partitions project history, intersects mode placements and checks rollback grants again', () => {
    const scoped = { ...second, placement: { modes: ['studio'], order: 5 }, triggers: ['run_finished'] };
    apply(install);
    apply({ operation: 'install', manifest: scoped, scope: 'project' });
    expect(list().effective.map(tab => tab.id)).toEqual([manifest.id]);
    expect(list().rollback).toEqual({ profile: manifest.id, project: scoped.id });
    state = { ...state, workspaceMode: 'studio' };
    start();
    expect(list().effective.map(tab => tab.id)).toEqual([scoped.id, manifest.id]);
    expect(list().registrations).toHaveLength(2);
    start({ ...binding, project: '/other' });
    expect(list().tabs.map(tab => tab.id)).toEqual([manifest.id]);
    expect(runtime.dispatch({ operation: 'rollback', scope: 'project' }).code).toBe('no_rollback');
    start({ ...binding, project: null });
    expect(runtime.dispatch({ ...install, scope: 'project' }).code).toBe('project_unavailable');
    expect(() => sidebarKey({ ...binding, project: null }, 'project')).toThrow(/project/);
    expect(() => sidebarKey({ ...binding, profile: '' }, 'profile')).toThrow(/profile/);
    start();
    const disabled = apply({ operation: 'disable', scope: 'project', id: scoped.id });
    expect(disabled.registrations.map(row => row.id)).toEqual([manifest.id]);
    expect(runtime.dispatch({ operation: 'disable', scope: 'project', id: scoped.id }).code).toBe('disabled');
    expect(runtime.dispatch({ operation: 'rollback', scope: 'project' }).permissions).toContain('badge:run_finished');
    expect(list().registrations).toHaveLength(1);
    expect(runtime.decide(token(), true).sidebar.registrations).toHaveLength(2);
    expect(apply({ operation: 'rollback' }).tabs.map(row => row.id)).toEqual([scoped.id]);
    expect(runtime.dispatch({ operation: 'rollback' }).code).toBe('no_rollback');
    apply({ operation: 'remove', id: scoped.id, scope: 'project' });
    start();
    expect(list().tabs).toEqual([]);
    expect(apply({ operation: 'rollback', scope: 'project' }).registrations).toHaveLength(1);
  });

  it('isolates a malformed or incompatible tab and recovers it without granting new capabilities', () => {
    apply(install);
    apply({ operation: 'install', manifest: second });
    const doc = JSON.parse(storage.getItem(profileKey));
    doc.entries[0].manifest.version = 9;
    doc.entries.push(null, { manifest: { id: 'personal.broken', version: 1 } });
    storage.setItem(profileKey, JSON.stringify(doc));
    start();
    expect(list().invalidEntries).toBe(1);
    expect(list().tabs).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: manifest.id, enabled: false, reason: 'incompatible_version', manifest: null }),
      expect.objectContaining({ id: 'personal.broken', enabled: false, reason: 'invalid_manifest' }),
    ]));
    expect(list().effective.map(tab => tab.id)).toEqual([second.id]);
    expect(list().registrations).toEqual([]);
    expect(apply(install).registrations).toHaveLength(1);
    apply({ operation: 'remove', id: 'personal.broken' });
    const saved = JSON.parse(storage.getItem(profileKey));
    const review = saved.entries.find(item => item?.manifest?.id === manifest.id);
    review.grants = ['read:runs'];
    storage.setItem(profileKey, JSON.stringify(saved));
    expect(list().tabs.find(tab => tab.id === manifest.id).reason).toBe('missing_permission');
    expect(list().registrations).toEqual([]);
    apply(install);
    expect(runtime.dispatch({ operation: 'rollback' }).code).toBe('invalid_backup');
    expect(apply({ operation: 'disable', id: manifest.id }).registrations).toEqual([]);
    expect(apply(install).registrations).toHaveLength(1);
    expect(apply({ operation: 'rollback' }).registrations).toEqual([]);
  });

  it('quarantines duplicated saved IDs and permits removal without duplicate registration', () => {
    apply(install);
    const doc = JSON.parse(storage.getItem(profileKey));
    doc.entries.push(doc.entries[0]);
    storage.setItem(profileKey, JSON.stringify(doc));
    expect(list().tabs).toMatchObject([{ enabled: false, reason: 'duplicate_id' }]);
    expect(list().registrations).toEqual([]);
    expect(apply({ operation: 'remove', id: manifest.id }).tabs).toEqual([]);
    expect(list().rollback.profile).toBeNull();
  });

  it('does not overwrite an intervening change or report a failed write as installed', () => {
    runtime.dispatch(install);
    const other = new SidebarRuntime(storage, () => state);
    other.bind(binding);
    other.dispatch({ operation: 'install', manifest: second });
    other.decide(other.getSnapshot().review.token, true);
    other.disconnect();
    expect(runtime.decide(token(), true).code).toBe('stale_review');
    expect(list().tabs.map(tab => tab.id)).toEqual([second.id]);
    const write = vi.spyOn(storage, 'setItem').mockImplementationOnce(() => undefined);
    runtime.dispatch(install);
    expect(runtime.decide(token(), true).code).toBe('readback_failed');
    write.mockImplementationOnce(() => { throw new Error('private path'); });
    runtime.dispatch(install);
    expect(runtime.decide(token(), true)).toMatchObject({ ok: false, code: 'storage_failed' });
    expect(list().registrations).toEqual([]);
    expect(list().tabs.map(tab => tab.id)).toEqual([second.id]);
  });

  it.each(['', '{{', '{"version":2}', 'x'.repeat(65537)])('preserves unknown or damaged storage %#', raw => {
    storage.setItem(profileKey, raw);
    expect(runtime.dispatch(install).code).toBe('storage_incompatible');
    expect(runtime.getSnapshot()).toBeNull();
    expect(storage.getItem(profileKey)).toBe(raw);
  });

  it('drops subscriptions and pending changes on lost storage access, then reads fresh grants on recovery', () => {
    apply(install);
    runtime.dispatch({ operation: 'disable', id: manifest.id });
    const pending = token();
    const read = vi.spyOn(storage, 'getItem').mockImplementation(() => { throw new Error('fixture unavailable'); });
    expect(runtime.dispatch({ operation: 'list' }).code).toBe('storage_failed');
    expect(runtime.getSnapshot()).toBeNull();
    expect(runtime.decide(pending, true).code).toBe('stale_review');
    read.mockRestore();
    start();
    expect(list().registrations).toHaveLength(1);
    runtime.dispatch({ operation: 'disable', id: manifest.id });
    vi.spyOn(storage, 'getItem').mockImplementation(() => { throw new Error('fixture unavailable'); });
    expect(runtime.decide(token(), true).code).toBe('storage_failed');
    expect(runtime.getSnapshot()).toBeNull();
  });

  it('allows revocation when a previously unrelated project has a colliding ID', () => {
    apply({ ...install, scope: 'project' });
    start({ ...binding, project: '/other' });
    apply(install);
    start();
    expect(list().registrations).toHaveLength(1);
    expect(list().tabs.find(item => item.scope === 'project').reason).toBe('duplicate_id');
    expect(apply({ operation: 'disable', id: manifest.id }).registrations).toEqual([]);
    apply({ operation: 'remove', id: manifest.id, scope: 'project' });
    expect(list().registrations).toEqual([]);
  });

  it('refuses to overflow a revision and leaves the stored document untouched', () => {
    const raw = JSON.stringify({ version: 1, revision: Number.MAX_SAFE_INTEGER, entries: [], undo: null });
    storage.setItem(profileKey, raw);
    expect(runtime.dispatch(install).code).toBe('approval_required');
    expect(runtime.decide(token(), true).code).toBe('limit');
    expect(storage.getItem(profileKey)).toBe(raw);
    expect(list().registrations).toEqual([]);
  });

  it('bounds installed tabs and keeps the approved history intact at capacity', () => {
    for (let index = 0; index < 16; index++) {
      apply({ operation: 'install', manifest: { ...manifest, id: 'personal.item' + index } });
    }
    expect(runtime.dispatch(install).code).toBe('limit');
    expect(list().tabs).toHaveLength(16);
    expect(apply({ operation: 'rollback' }).tabs).toHaveLength(15);
  });
});
