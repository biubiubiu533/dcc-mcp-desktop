import { describe, expect, it } from 'vitest';
import type { OutputAssetRecord } from '../../../api/cuemeshNextClient';
import type { MagpieArtifactSummary } from '../../../types/artifacts';
import type { WorkbenchThread } from '../../../types/workbench';
import { emptyLibrary } from './data';
import { filterLibrary, libraryEntries } from './projection';

const origin = 'http://localhost:17100';
const studio = 'http://localhost:17101';
const project = 'C:/studio/project';
const thread: WorkbenchThread = {
  id: 'thread', cuemeshSessionId: 'session', title: 'Lighting', agentId: 'lead',
  worktreePath: project, projectDir: 'C:/studio', running: false, eventCursor: 0, updatedAt: '2026-01-09',
  turns: [],
};
const fixture: OutputAssetRecord = {
  id: 'id', kind: 'image', path: project + '/frame.png', title: 'Frame',
  session_id: thread.cuemeshSessionId, created_at: '2026-01-06T08:00:00.000Z',
};
const space: MagpieArtifactSummary = {
  id: 'asset-1', title: 'A', project_id: project, author_agent: 'lead', version: 1, head_version: 1,
  comment_count: 0, capabilities: {}, created_at: fixture.created_at, updated_at: fixture.created_at,
  path: '/a/asset-1', version_path: '', version_url: '', url: '',
};

describe('shared Library projection', () => {
  it('deduplicates canonical file and media locations without hiding equal filenames in different folders', () => {
    const indexed = [
      fixture, { ...fixture, id: 'copy', path: 'file:///C:/studio/project/Frame.png' },
      { ...fixture, id: 'another', path: project + '/other/frame.png' },
      { ...fixture, id: 'relative', path: '/artifacts/view.png' },
      { ...fixture, id: 'absolute', path: studio + '/artifacts/view.png?signature=temporary' },
    ];
    const entries = libraryEntries({ ...emptyLibrary, indexed }, [thread], 'lead', studio, origin);
    const results = filterLibrary(entries, { project });
    expect(results.map((entry) => entry.location.type).sort()).toEqual(['file', 'file', 'media']);
    expect(filterLibrary(entries.reverse(), { project })).toEqual(results);
    expect(filterLibrary(entries, { project: thread.projectDir })).toEqual([]);
  });

  it('joins an authorized Space with its indexed conversation and checks subagent ownership', () => {
    const indexed = [
      { ...fixture, kind: 'space' as const, path: origin + space.path, metadata: { artifact_id: space.id } },
      { ...fixture, id: 'sub', session_id: 'sub', parent_session_id: 'session', agent_id: 'worker' },
      { ...fixture, id: 'bogus', session_id: 'sub', parent_session_id: 'session', agent_id: 'different' },
    ];
    const data = {
      ...emptyLibrary, indexed, spaces: [space],
      children: new Map([['sub', { parent: 'session', agentId: 'worker' }]]),
    };
    const rows = filterLibrary(libraryEntries(data, [thread], 'lead', studio, origin), {});
    expect(rows.map((entry) => entry.record.id).sort()).toEqual(['id', 'sub']);
    expect(rows.every((row) => row.thread === thread)).toBe(true);
    expect(libraryEntries({ ...data, spaces: [] }, [thread], 'lead', studio, origin)).toHaveLength(1);
  });

  it('drops unauthorized paths and malformed links without inventing a current date', () => {
    const badPaths = ['file:///C:/studio/other/foreign.png', '/artifacts/../foo.png', '/artifacts/%ZZ',
      'file://host/file.png', 'C:/studio/project/../secret.png', 'https://user:pass@host/file.png',
      'C:/studio/project-other/test.png', 'javascript:alert(1)', 'relative.png', ''];
    const indexed = [
      ...badPaths.map((path) => ({ ...fixture, path })),
      { ...fixture, created_at: '12:30' },
    ];
    const results = libraryEntries({ ...emptyLibrary, indexed }, [thread], 'lead', studio, origin);
    expect(results).toHaveLength(1);
    expect(results[0].timestamp).toBeNull();
    expect(filterLibrary(results, { from: '2026-01-01' })).toHaveLength(0);
  });
});
