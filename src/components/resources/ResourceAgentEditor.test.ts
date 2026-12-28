import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../api/cuemeshClient';
import * as commands from '../../api/workbenchCommands';
import * as platform from '../../platform/platformAdapter';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { read, request, type AgentPlugin, type AgentProfile } from '../../windows/main/cuemesh/client';
import { ProfileFields } from '../../windows/main/cuemesh/Settings';
import { editableProfile, loadResourceAgent, saveResourceBinding, saveResourceProfile } from './resourceAgent';
import ResourceAgentEditor from './ResourceAgentEditor';
import { ResourceSpace } from './ResourceSpace';

vi.mock('react-i18next', async (original) => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en-US' } }),
}));
vi.mock('../../windows/main/cuemesh/client', async (original) => ({
  ...await original<typeof import('../../windows/main/cuemesh/client')>(),
  request: vi.fn(), read: vi.fn(),
}));
vi.mock('../../windows/main/cuemesh/Avatar', async (original) => ({
  ...await original<typeof import('../../windows/main/cuemesh/Avatar')>(), default: () => null,
}));

const initial = useWorkbenchStore.getState();
const connectionRevision = cuemeshClient.getConnectionRevision();
const scope = { id: 'review', connectionRevision };
const agent = {
  id: scope.id, name: 'Review', instructions: 'Review shots.', description: 'Lighting', avatar: '',
  type: 'claude', provider: 'Studio', capabilities: { acp: 'supported' }, model: 'demo-model',
};
const fields = { name: 'Reviewer', instructions: 'Review the last take.', description: 'Compositing', avatar: '' };
const plugin: AgentPlugin = { id: 'look', name: 'Look', source: 'declared', transport: 'streamable-http', enabled: false, drift: false };
const host = {
  online: true, mode: 'inproc', loopback_url: cuemeshClient.getBaseUrl(), port: Number(new URL(cuemeshClient.getBaseUrl()).port),
  bind: '', token_required: true, lan_enabled: false, web_bundle_hosted: true, version: '1', home_dir: '',
};
const second = { ...agent, id: 'editor', name: 'Editor' };
let profile = { ...agent };
let revision = 1;
let binding = { ...plugin };
let view: ReturnType<typeof create>;
const click = async (label: string) => {
  await act(async () => {
    const button = view.root.findAllByType('button').find((node) => node.children.includes(label) || node.props['aria-label'] === label);
    expect(button, label).toBeTruthy();
    button.props.onClick();
  });
};
const save = async () => { await act(async () => view.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() })); };
const form = () => view.root.findByType(ProfileFields);
const submit = () => view.root.findByProps({ type: 'submit' });
const openEditor = async () => {
  await act(async () => { view = create(h(ResourceAgentEditor, { connectionRevision })); });
};
const writes = () => vi.mocked(request).mock.calls.map((call) => call[1]).filter((command) => command.kind === 'update_agent');
const changes = () => vi.mocked(read).mock.calls.map((call) => call[1]).filter((command) => command.kind === 'set_agent_plugin');

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { navigator: { userAgent: '' }, location: new URL('http://localhost/') }));
  vi.spyOn(commands, 'getCueMeshHostStatus').mockResolvedValue(host);
  vi.spyOn(platform, 'usesManagedCueMeshOrigin').mockReturnValue(true);
  revision = 1;
  profile = { ...agent };
  binding = { ...plugin };
  useWorkbenchStore.setState({
    bootstrapPhase: 'ready', cuemeshOnline: true, liveRosterRevision: connectionRevision,
    activeAgentId: scope.id, cuemeshAgents: [agent, second], activeThreadId: 'chat-1',
    runActivity: new Map([['run-1', { sessionId: 'chat-1', state: 'executing' }]]),
  });
  vi.mocked(request).mockReset().mockImplementation(async (_, op) => {
    if (op.kind === 'agent') return { data: op.id === second.id ? second : profile, revision };
    if (op.kind === 'update_agent') {
      profile = { ...profile, ...op.profile };
      return { data: profile, revision: ++revision };
    }
    throw new Error('Unexpected command');
  });
  vi.mocked(read).mockReset().mockImplementation(async (_, op) => {
    if (op.kind === 'runtimes') return { runtimes: [{ agent_id: agent.id, entrypoints: {} }] };
    if (op.kind === 'agent_skills') return { skills: { status: 'supported', items: [{ name: 'Review skill', id: 'review', enabled: true }] } };
    if (op.kind === 'agent_plugins') return { servers: { status: 'supported', items: [binding] } };
    if (op.kind === 'set_agent_plugin') {
      binding = { ...binding, enabled: op.enabled };
      return { enabled: op.enabled };
    }
    throw new Error('Unexpected command');
  });
});

afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  useWorkbenchStore.setState(initial, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Resource Space Agent editor', () => {
  it('preserves independent drafts and the active run while switching between files and Agent profiles', async () => {
    const before = useWorkbenchStore.getState();
    await act(async () => {
      view = create(h(ResourceSpace, { connectionRevision, items: [], ready: true, local: true,
        children: () => h('div', null, 'Library'), onOpenArtifact: vi.fn() }));
      await vi.dynamicImportSettled();
    });
    await click('Agent profile');
    await act(async () => { await vi.dynamicImportSettled(); });
    expect(view.root.findByProps({ 'aria-label': 'Refresh Agent profile' }).props.disabled).toBe(false);
    const setAgent = (id: string) => act(async () => {
      view.root.findAllByType('select').find((node) => node.props['aria-label'] === 'Agent profile')
        .props.onChange({ currentTarget: { value: id } });
    });
    expect(submit().props.disabled).toBe(true);
    act(() => form().props.onChange(fields));
    await click('Workspace files');
    await click('Library');
    await click('Agent profile');
    expect(form().props.profile).toEqual(fields);
    await setAgent('editor');
    expect(form().props.profile.name).toBe('Editor');
    act(() => form().props.onChange({ ...fields, name: 'Editing' }));
    await setAgent('review');
    expect(form().props.profile).toEqual(fields);
    expect(writes()).toEqual([]);
    expect(submit().props.disabled).toBe(false);
    await save();
    expect(writes()).toEqual([{ kind: 'update_agent', id: agent.id, revision: 1, profile: fields }]);
    expect(changes()).toEqual([]);
    expect(useWorkbenchStore.getState().cuemeshAgents[0]).toMatchObject(fields);
    expect(useWorkbenchStore.getState()).toMatchObject({ activeAgentId: before.activeAgentId, activeThreadId: before.activeThreadId });
    expect(useWorkbenchStore.getState().runActivity).toBe(before.runActivity);
    expect(useWorkbenchStore.getState().threads).toBe(before.threads);
    await setAgent('editor');
    expect(form().props.profile.name).toBe('Editing');
    await click('Discard edits');
    expect(form().props.profile.name).toBe('Editor');
    act(() => view.unmount());
    await openEditor();
    expect(form().props.profile).toEqual(fields);
    expect(submit().props.disabled).toBe(true);
  });

  it('requires explicit confirmation for existing supported bindings, separately from profile saves', async () => {
    await openEditor();
    expect(JSON.stringify(view.toJSON())).toContain('Review skill');
    await click('Enable');
    expect(changes()).toEqual([]);
    await click('Cancel');
    await click('Enable');
    await click('Apply binding change');
    expect(changes()).toEqual([{ kind: 'set_agent_plugin', id: agent.id, plugin_id: 'look', enabled: true }]);
    expect(writes()).toEqual([]);
    await click('Disable');
    binding = { ...binding, drift: true };
    await click('Apply binding change');
    expect(changes()).toHaveLength(1);
    expect(view.root.findByProps({ role: 'alert' }).children.join('')).toContain('Could not confirm');
    await click('Retry');
    expect(JSON.stringify(view.toJSON())).not.toContain('Disable"');
  });

  it('rechecks rights and revision before submitting, keeps the draft on failure and allows explicit discard', async () => {
    await openEditor();
    act(() => form().props.onChange(fields));
    revision++;
    profile.name = 'New effective name';
    await save();
    expect(writes()).toEqual([]);
    expect(form().props.profile).toEqual(fields);
    await click('Retry');
    expect(submit().props.disabled).toBe(true);
    expect(JSON.stringify(view.toJSON())).toContain('New effective name');
    await click('Discard edits');
    expect(form().props.profile.name).toBe('New effective name');
    act(() => form().props.onChange(fields));
    const submitBeforeDetach = view.root.findByType('form').props.onSubmit;
    act(() => { useWorkbenchStore.setState({ liveRosterRevision: connectionRevision + 1 }); });
    await act(async () => submitBeforeDetach({ preventDefault: vi.fn() }));
    expect(writes()).toEqual([]);
  });

  it.each([{ read_only: true }, { can_edit: false }])('prevents a read-only profile from changing fields or submitting %j', async (denial) => {
    profile = { ...agent, ...denial };
    await openEditor();
    expect(view.root.findByType('fieldset').props.disabled).toBe(true);
    expect(submit().props.disabled).toBe(true);
    act(() => form().props.onChange(fields));
    await save();
    await expect(saveResourceProfile(scope, 1, fields)).rejects.toThrow();
    await expect(saveResourceBinding(scope, plugin)).rejects.toThrow();
    expect(form().props.profile.name).toBe(agent.name);
    expect(writes()).toEqual([]);
    expect(changes()).toEqual([]);
  });

  it('does not elevate remote accounts, explicit credentials or stale, missing and unverified profiles', async () => {
    vi.mocked(platform.usesManagedCueMeshOrigin).mockReturnValueOnce(false);
    expect(await loadResourceAgent(scope)).toBeUndefined();
    vi.spyOn(cuemeshClient, 'getAuthHeaders').mockReturnValueOnce({ Authorization: 'fixture' });
    await expect(saveResourceProfile(scope, 1, fields)).rejects.toThrow();
    vi.mocked(commands.getCueMeshHostStatus).mockResolvedValueOnce({ ...host, port: host.port + 1 });
    await expect(saveResourceProfile(scope, 1, fields)).rejects.toThrow();
    expect(await loadResourceAgent({ ...scope, id: 'unlisted' })).toBeUndefined();
    expect(editableProfile(scope, { data: agent, revision: null })).toBe(false);
    expect(editableProfile(scope, { data: agent, revision: -1 })).toBe(false);
    expect(request).not.toHaveBeenCalled();
    vi.mocked(request).mockResolvedValueOnce({ data: second, revision: 1 });
    await expect(saveResourceProfile(scope, 1, fields)).rejects.toThrow();
    vi.mocked(commands.getCueMeshHostStatus).mockImplementationOnce(async () => {
      useWorkbenchStore.setState({ cuemeshOnline: false });
      return host;
    });
    await expect(saveResourceProfile(scope, 1, fields)).rejects.toThrow();
    expect(writes()).toEqual([]);
  });

  it('sends only allowed fields and never trusts plugin state from imports or unsupported runtimes', async () => {
    const extra = { ...fields, token: 'untrusted', tools: ['all'], role: 'admin', model: 'other' } as AgentProfile;
    await saveResourceProfile(scope, 1, extra);
    expect(writes()[0].profile).toEqual(fields);
    await expect(saveResourceBinding(scope, { ...plugin, id: 'other' })).rejects.toThrow();
    await expect(saveResourceBinding(scope, { ...plugin, enabled: true })).rejects.toThrow();
    binding = { ...binding, transport: 'stdio' };
    await expect(saveResourceBinding(scope, plugin)).rejects.toThrow();
    expect(changes()).toEqual([]);
  });
});
