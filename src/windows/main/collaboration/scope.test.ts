import { describe, expect, it } from 'vitest';
import type { IssueRecord, NeedsYouInboxResponse } from '../../../api/cuemeshNextClient';
import { emptyCollaboration, mapIssueToAgentWorkItem, projectCollaboration } from './data';
import { projectCounts } from './scope';

function issue(id: string, source: string, sessionId: string): IssueRecord {
  return {
    id, key: id, title: id, kind: 'task', description: '', priority: 'normal',
    status_state: 'in_progress', raw_status: '', created_at: '', updated_at: '',
    folder: { project: 'Film', folder_type: 'studio', path: 'Film' },
    external_bindings: source === 'local' ? [] : [{
      tracker_id: source, driver: 'github', external_id: '42', sync_direction: 'pull', sync_state: 'synced',
    }],
    bound_sessions: [{ session_id: sessionId, agent_id: 'lead', relation: 'primary', state: 'working', bound_at: '' }],
    linked_artifacts: [], linked_prs: [], comments: [],
  };
}

describe('Collaboration source and project scope', () => {
  it('joins local approvals and run failures to bound sessions, keeping personal entries separate', () => {
    const issues = [issue('i1', 'alpha', 'a'), issue('i2', 'beta', 'b'), issue('i3', 'local', 'c')];
    const inbox: NeedsYouInboxResponse = {
      total: 4, counts: { approvals: 3, tracker_attention: 0, failed_runs: 1 },
      items: [
        { kind: 'approval', id: 'approval', session_id: 'a', title: '', priority: 'urgent', summary: 'Inspect' },
        { kind: 'super_run_failed', id: 'run', session_id: 'b', title: 'Run', priority: 'normal', agent_id: 'lead' },
        { kind: 'approval', id: 'own', session_id: 'c', title: 'Own', priority: 'urgent', summary: 'Own' },
        { kind: 'approval', id: 'unbound', title: 'Unbound', priority: 'urgent', summary: 'Unbound' },
      ],
    };
    const visibleIds = (source: string, project = 'Film') =>
      projectCollaboration({ ...emptyCollaboration, issues, inbox }, source, project).scoped.inbox.map((row) => row.id);
    expect(visibleIds('alpha')).toEqual(['approval']);
    expect(visibleIds('beta')).toEqual(['run']);
    expect(visibleIds('local')).toEqual(['own']);
    expect(visibleIds('local', 'all')).toEqual(['own', 'unbound']);
    expect(visibleIds('all')).toEqual(['approval', 'run', 'own']);
    expect(visibleIds('alpha', 'Other')).toEqual([]);
  });

  it('reconciles only the supplied project catalog and normalizes tracker status names', () => {
    const items = ['todo', 'active', 'blocked', 'closed', 'canceled', 'future-state'].map((status, i) =>
      mapIssueToAgentWorkItem({ ...issue('item-' + i, 'local', 's'), status_state: status }, new Map()));
    expect(items.map((item) => item.status)).toEqual(['todo', 'in_progress', 'blocked', 'done', 'cancelled', 'todo']);
    expect(projectCounts(items, [
      { id: '', count: 7 }, { id: 'Film', count: 0 }, { id: 'other', name: 'Other', count: 0, open_count: 0 },
    ])).toEqual([{ id: 'Film', name: 'Film', count: 6 }, { id: 'Other', name: 'Other', count: 0, openCount: 0 }]);
  });
});
