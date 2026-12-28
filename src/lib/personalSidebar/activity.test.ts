import { describe, expect, it } from 'vitest';
import type { CueMeshPendingApproval } from '../../api/cuemeshClient';
import type { WorkbenchThread } from '../../types/workbench';
import { activeProject, projectKey, SidebarBadges, sidebarRows, type SidebarActivity } from './activity';
import type { SidebarTab } from './registry';

function thread(id: string, projectDir: string): WorkbenchThread {
  return {
    id, projectDir, cuemeshSessionId: id, title: id, agentId: 'test', updatedAt: '',
    running: false, eventCursor: 0, turns: [],
  };
}

function approval(session: string, id = 'test'): CueMeshPendingApproval {
  return {
    approval_id: id, session_id: session, run_id: 'run', title: 'Review request', detail: 'Private', options: [],
  };
}

const tab: SidebarTab = {
  id: 'personal.review', scope: 'project', enabled: true,
  manifest: {
    id: 'personal.review', version: 1, title: 'Review', view: 'review',
    placement: { order: 1, modes: ['muse'] },
    dataSources: ['approvals', 'runs'], triggers: ['run_finished', 'approval_requested'],
  },
};
const initial: SidebarActivity = {
  activeThreadId: 'a',
  threads: [
    thread('a', '/Project'), thread('b', '/project'),
    { ...thread('c', '/Project'), isDraft: true },
    { ...thread('d', '/Project'), running: true },
  ],
  pendingApprovalsBySession: {}, resolvingApprovalIds: {},
};

describe('scoped review data and badge automations', () => {
  it('handles Windows separators without merging case-sensitive project roots or drafts', () => {
    expect(projectKey('C:\\Art\\Shots\\')).toBe(projectKey('c:/art/shots'));
    expect(projectKey('\\\\?\\C:\\Art')).toBe('c:/art');
    expect(projectKey('\\\\server\\Shots')).toBe('//server/shots');
    expect(projectKey('relative')).toBeNull();
    expect(projectKey('/')).toBe('/');
    expect(projectKey('/Project/')).not.toBe(projectKey('/project'));
    expect(activeProject({ ...initial, activeThreadId: 'c' })).toBeNull();
    expect(activeProject({ ...initial, activeThreadId: null })).toBeNull();
    expect(activeProject({ ...initial, threads: [thread('a', '')] })).toBeNull();
  });

  it('only lists permitted rows in scope and filters expired, foreign, resolving, and draft requests', () => {
    const state: SidebarActivity = {
      ...initial,
      pendingApprovalsBySession: {
        a: [
          approval('a'), approval('b'), approval('a', 'resolving'),
          { ...approval('a', 'expired'), expires_at: new Date(300).toISOString() },
          { ...approval('a', 'invalid'), expires_at: 'not a date' },
        ],
        b: [approval('b')], c: [approval('c')],
      },
      resolvingApprovalIds: { resolving: true },
      lastResult: { sessionId: 'a', runId: 'r', state: 'failed' },
    };
    expect(sidebarRows(tab, state, 301).map(row => row.status)).toEqual(['approval', 'failed', 'running']);
    expect(sidebarRows({ ...tab, scope: 'profile' }, state, 301).map(row => row.threadId)).toEqual(['a', 'b', 'a', 'd']);
    expect(sidebarRows({ ...tab, enabled: false }, state, 301)).toEqual([]);
    expect(sidebarRows({ ...tab, manifest: { ...tab.manifest, dataSources: ['approvals'] } }, state, 301)).toHaveLength(1);
    const activity = { ...tab, manifest: { ...tab.manifest, view: 'activity' as const } };
    expect(sidebarRows(activity, state, 301).map(row => row.status)).toEqual(['failed', 'running', 'approval']);
    const rows = sidebarRows({ ...tab, manifest: { ...tab.manifest, view: 'activity', dataSources: ['runs'] } }, {
      ...state, lastResult: { ...state.lastResult, state: 'success' },
      get pendingApprovalsBySession(): never { throw new Error('Unpermitted source'); },
    }, 301);
    expect(rows.map(row => row.status)).toEqual(['finished', 'running']);
    expect(JSON.stringify(rows)).not.toContain('Private');
  });

  it('registers once, skips old data and duplicates, and stops immediately on disable or removal', () => {
    const badges = new SidebarBadges();
    const existing = { ...initial, pendingApprovalsBySession: { a: [approval('a')] } };
    badges.reconcile([tab, tab], existing);
    expect(badges.snapshot()).toEqual([{ id: tab.id, events: tab.manifest.triggers, unread: 0 }]);
    expect(badges.observe(existing, initial)).toBe(false);
    const foreign = { ...existing, pendingApprovalsBySession: { ...existing.pendingApprovalsBySession, b: [approval('b')] } };
    expect(badges.observe(foreign, existing)).toBe(false);
    const local = { ...foreign, pendingApprovalsBySession: { a: [approval('a', 'new')] } };
    expect(badges.observe(local, foreign)).toBe(true);
    const result = { ...local, lastResult: { sessionId: 'a', runId: 'r', state: 'success' as const } };
    expect(badges.observe(result, local)).toBe(true);
    expect(badges.observe(result, result)).toBe(false);
    expect(badges.observe({ ...result, lastResult: { ...result.lastResult } }, result)).toBe(false);
    badges.reconcile([tab], result);
    expect(badges.snapshot()[0].unread).toBe(2);
    badges.acknowledge(tab.id);
    expect(badges.snapshot()[0].unread).toBe(0);
    badges.reconcile([{ ...tab, enabled: false }], initial);
    expect(badges.observe(result, initial)).toBe(false);
    expect(badges.snapshot()).toEqual([]);
    badges.reconcile([tab], initial);
    badges.reconcile([], initial);
    expect(badges.observe(result, initial)).toBe(false);
    expect(badges.snapshot()).toEqual([]);
  });

  it('does not replay large outstanding queues when an unrelated request refreshes', () => {
    const badges = new SidebarBadges();
    const queue = Array.from({ length: 140 }, (_, i) => approval('a', 'request-' + i));
    const baseline = { ...initial, pendingApprovalsBySession: { a: queue } };
    badges.reconcile([tab], baseline);
    const refreshed = { ...baseline, pendingApprovalsBySession: { a: [...queue] } };
    expect(badges.observe(refreshed, baseline)).toBe(false);
    expect(badges.observe({ ...baseline, pendingApprovalsBySession: { a: [...queue, approval('a')] } }, refreshed)).toBe(true);
    expect(badges.snapshot()[0].unread).toBe(1);
  });

  it('handles event bursts without unbounded badges and stops watching a revoked event', () => {
    const badges = new SidebarBadges();
    badges.reconcile([{ ...tab, manifest: { ...tab.manifest, triggers: ['run_finished'] } }], initial);
    expect(badges.observe({ ...initial, pendingApprovalsBySession: { a: [approval('a')] } }, initial)).toBe(false);
    for (let i = 0; i < 150; i++) {
      expect(badges.observe({ ...initial, lastResult: { sessionId: 'a', runId: 'r' + i, state: 'failed' } }, initial)).toBe(true);
    }
    expect(badges.snapshot()[0].unread).toBe(99);
    badges.reconcile([tab], initial, true);
    expect(badges.snapshot()[0].unread).toBe(0);
  });
});
