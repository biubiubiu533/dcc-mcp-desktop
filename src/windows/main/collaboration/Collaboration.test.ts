import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WorkItemsWorkspace } from '@auroraview/agent-ui/work-tracker';
import { CollaborationSidebar } from './CollaborationSidebar';
import { useCollaborationNavigation, type CollaborationIntent } from './navigation';
import '../../../i18n';
import { WorkTrackersAndInboxView } from '../WorkTrackersAndInboxView';

const controls = vi.hoisted(() => ({
  setRailView: vi.fn(), openSessionTab: vi.fn(), setCustomizeSection: vi.fn(), requestSettingsTab: vi.fn(),
  composerText: 'Existing notes', setComposerText:vi.fn(),
  showToast: vi.fn(), threads: [], cuemeshAgents: [], leadAgentId: 'lead', liveRosterRevision: 3,
}));
const client = vi.hoisted(() => ({
  requestJson: vi.fn(),
  listIssues: vi.fn(), listIssuePrs: vi.fn(), listWorkTrackers: vi.fn(),
  getNeedsYouInbox: vi.fn(), listTrackerItems: vi.fn(), createIssue: vi.fn(), getIssue: vi.fn(),
}));
vi.mock('../../../api/cuemeshNextClient', () => client);
vi.mock('../../../components/updater/QuietUpdateCorner', () => ({ QuietUpdateCorner: () => null }));
vi.mock('../../../components/ui/AnchoredPopover', () => ({
  AnchoredPopover: ({ open, children }: { open: boolean; children: React.ReactNode }) => open ? children : null,
}));
vi.mock('../../../stores/useWorkbenchStore', () => ({
  useWorkbenchStore: Object.assign((select?: (s: typeof controls) => unknown) => select ? select(controls) : controls,
    {getState:()=>controls}),
}));
vi.mock('../../../stores/useGuidanceStore', () => ({ useGuidanceStore: { getState: () => controls } }));


let view: ReturnType<typeof create>;
const item = {
  id: 'task-a', key: 'A', title: 'Set light', metadata: { project: 'Film' }, status_state: 'review',
  external_bindings: [], bound_sessions: [], linked_prs: [], linked_artifacts: [], comments: [],
};
const source = { id: 'studio', name: 'Studio', driver: 'multica', enabled: true };
const tracker = () => view.root.findByType(WorkItemsWorkspace).props;
const find = (id: string) => view.root.findAllByProps({ 'data-testid': id });
const click = (id: string) => act(() => view.root.findByProps({ 'data-testid': id }).props.onClick());
const scroll = { scrollTop: 0, scrollLeft: 0 };
async function mount(collaboration = true) {
  act(() => {
    view = create(createElement(WorkTrackersAndInboxView, { collaboration }), {
      createNodeMock: () => ({ focus: vi.fn(), querySelector: (query: string) => query === '.av-agent-wt-scroll' ? scroll : null,
        scrollTop: 0, getBoundingClientRect: () => ({ top:0, bottom:56, height:56 }) }),
    });
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
  let data = '';
  vi.stubGlobal('localStorage', { getItem: () => data, setItem: (_: string, value: string) => { data = value; } });
  client.listIssues.mockResolvedValue({ items: [item], projects: [{ name: 'Film', count: 1 }], sources: [source] });
  client.listIssuePrs.mockResolvedValue({ items: [] });
  client.listWorkTrackers.mockResolvedValue({ trackers: [source] });
  client.listTrackerItems.mockResolvedValue({ items: [] });
  client.getNeedsYouInbox.mockResolvedValue({ items: [] });
  client.getIssue.mockResolvedValue({ issue: item });
});
afterEach(() => {
  act(() => view?.unmount());
  useCollaborationNavigation.setState({ pending: null, selection: null });

  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetAllMocks();
});


it('routes the desktop sidebar through the shared tracker and returns without replacing a draft', async () => {
  await mount();
  expect(tracker().activeTab).toBe('board');
  expect(find('kanban-card-A')).toHaveLength(1);
  act(() => tracker().onProjectFilterChange('Film'));
  for (const tab of ['prs', 'list', 'needs_you', 'board']) {
    click('collaboration-tab-' + tab);
    expect(tracker()).toMatchObject({activeTab: tab, projectFilter: 'Film'});
  }
  click('collaboration-tab-projects');
  expect(tracker()).toMatchObject({activeTab: 'projects', projectFilter: 'all'});
  click('collaboration-tab-git');
  expect(controls.setRailView).toHaveBeenCalledWith('assay');
  click('collaboration-return');
  expect(controls.setRailView).toHaveBeenCalledWith('home');
  expect(controls.setComposerText).not.toHaveBeenCalled();
  act(() => tracker().onOpenSources());
  expect(controls.requestSettingsTab).toHaveBeenCalledWith('mcp');
});

it('clears stale selections and scopes related records when changing sources', async () => {
  client.listIssues.mockResolvedValue({items: [item, {...item, id: 'task-b', key:'B',
    metadata: {project:'Feature'}, external_bindings: [{tracker_id:'studio', driver:'multica', external_id:'B'}]}],
    projects: [], sources:[source]});
  client.listIssuePrs.mockResolvedValue({items: [{id:'pr-a',issue_id:'task-a'}, {id:'pr-b',issue_id:'task-b'}]});
  await mount();
  act(() => tracker().onProjectFilterChange('Film'));
  expect(tracker().prs.map((pr: {id: string}) => pr.id)).toEqual(['pr-a']);
  act(() => view.root.findByType(CollaborationSidebar).props.onSource('studio'));
  expect(tracker()).toMatchObject({activeTab: 'board', projectFilter:'all', selectedItem:null});
  expect(tracker().items.map((entry: {key:string}) => entry.key)).toEqual(['B']);
  expect(tracker().prs.map((pr: {id: string}) => pr.id)).toEqual(['pr-b']);
  expect(tracker().projects).toEqual([{id:'Feature',name:'Feature',count:1}]);
});

it('keeps the current view in compact navigation and when restoring the project panel', async () => {
  await mount();
  click('collaboration-toggle-panel');
  expect(find('collaboration-panel')).toHaveLength(0);
  const trigger = () => view.root.findByProps({ 'aria-haspopup': 'dialog' });
  act(() => trigger().props.onClick());
  expect(trigger().props['aria-expanded']).toBe(true);
  click('collaboration-tab-list');
  expect(trigger().props['aria-expanded']).toBe(false);
  click('collaboration-toggle-panel');
  expect(find('collaboration-panel')).toHaveLength(1);
  expect(tracker().activeTab).toBe('list');
});

it('consumes an assistant selection on mount and focuses a review or inbox entry without executing it', async () => {
  const binding = { tracker_id: 'studio', external_id: 'external-a' };
  const owned = { ...item, external_bindings: [binding] };
  client.listIssues.mockResolvedValue({ items: [owned], sources: [source] });
  client.getIssue.mockResolvedValue({ issue: owned });
  client.listIssuePrs.mockResolvedValue({
    items: ['one', 'two'].map((id) => ({ id, issue_id: item.id, project: 'Film' })),
  });
  client.getNeedsYouInbox.mockResolvedValue({
    items: [{ ...binding, kind: 'tracker_attention', title: 'Review task' }],
  });
  const context = { source: 'studio', project: 'Film', revision: 3, agentId: 'lead' };
  const navigate = (target: Partial<CollaborationIntent>) => act(() => {
    useCollaborationNavigation.setState({ pending: { ...context, tab: 'list', ...target } });
  });
  navigate({ issueId: item.id });
  await mount();
  expect(tracker().selectedItem?.id).toBe(item.id);
  expect(tracker().projectFilter).toBe('Film');
  expect(useCollaborationNavigation.getState().selection).toMatchObject(context);
  expect(useCollaborationNavigation.getState().pending).toBeNull();
  navigate({ issueId: item.id, reviewId: 'two', tab: 'prs' });
  expect(tracker().activeTab).toBe('prs');
  expect(tracker().selectedItem).toBeNull();
  expect(tracker().prs.map((row: { id: string }) => row.id)).toEqual(['two']);
  navigate({ inboxId: 'tracker:studio:external-a', tab: 'needs_you' });
  expect(tracker().needsYouItems).toMatchObject([{ title: 'Review task' }]);
  navigate({ issueId: item.id, revision: 1 });
  expect(tracker().activeTab).toBe('needs_you');
  expect(client.createIssue).not.toHaveBeenCalled();
  expect(controls.openSessionTab).not.toHaveBeenCalled();
});

it('removes an open task if the detail read no longer confirms the active source', async () => {
  const bound = { ...item, external_bindings: [{ tracker_id: 'studio', external_id: 'external-a' }] };
  client.listIssues.mockResolvedValue({ items: [bound], sources: [source] });
  await mount();
  act(() => view.root.findByType(CollaborationSidebar).props.onSource('studio'));
  await act(async () => { tracker().onSelectItem(item.id); });
  expect(client.getIssue).toHaveBeenCalledWith(item.id);
  expect(tracker().selectedItem).toBeNull();
  expect(tracker().items).toEqual([]);
});

it('clears stale rows on a failed refresh', async () => {
  await mount();
  expect(tracker().items).toHaveLength(1);
  client.listIssuePrs.mockRejectedValue(new Error('Disconnected'));
  await act(async () => {
    tracker().onRefresh();
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(tracker().items).toEqual([]);
  expect(view.root.findAllByProps({ role: 'alert' })).toHaveLength(1);
});

it('withdraws a selected task if the server revokes access after the list read', async () => {
  await mount();
  client.getIssue.mockRejectedValue({ status: 403 });
  await act(async () => { tracker().onSelectItem(item.id); });
  expect(tracker().selectedItem).toBeNull();
  expect(tracker().items).toEqual([]);
});

it('keeps embedded navigation and the existing default list', async () => {
  await mount(false);
  expect(find('collaboration-sidebar')).toHaveLength(0);
  expect(tracker().activeTab).toBe('list');
  expect(tracker().className).toBe('flex-1');
});

it('opens the chosen collaboration binding with its original parent, agent and role', async () => {
  const bindings = ['reviewer', 'worker'].map((role, i) => ({
    session_id: 'child-' + i, parent_session_id: 'parent-' + i, agent_id: 'agent-' + i,
    label: 'same label', state: 'active', relation: 'subagent', role,
  }));
  client.listIssues.mockResolvedValue({ items: [{ ...item, bound_sessions: bindings }] });
  await mount();
  const sessions = tracker().items[0].boundSessions;
  expect(sessions).toHaveLength(2);
  for (const i of [1, 0]) {
    act(() => tracker().onOpenSession(sessions[i]));
    expect(controls.openSessionTab).toHaveBeenLastCalledWith({
      sessionId: bindings[i].session_id, parentSessionId: bindings[i].parent_session_id,
      agentId: bindings[i].agent_id, role: bindings[i].role, label: 'same label',
    });
  }
  expect(controls.setComposerText).not.toHaveBeenCalled();
});
