import { act, createElement, type ReactNode } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { RECEIPT_SCHEMA } from '../../../lib/commandReceipts';
import { parseWorkspaceNodes, workspaceRuns, workspaceTask } from '../../../lib/remoteWorkspace';
import { reviewRequest, workspaceEvidence, type ReviewRequest } from '../../../lib/workspaceReceipts';
import CueMeshView from '../CueMeshView';
import Thread from '../cuemesh/Thread';
import WorkspaceSidebar from '../cuemesh/WorkspaceSidebar';
import type { CueMeshRequest } from '../cuemesh/chatRequests';
import type { Request } from '../cuemesh/client';
import type { WorkspaceLink } from './workspaceClient';

const composer = vi.hoisted(() => ({
  text: '',
  getState() { return { text: this.text }; },
  setText(value: string) { this.text = value; },
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ emitTo: async () => {}, listen: async () => () => {} }));
vi.mock('@assistant-ui/react', () => ({
  MessageNotSentError: class MessageNotSentError extends Error {},
  useAui: () => ({ composer }),
}));
vi.mock('@auroraview/agent-ui', () => ({
  AgentWorkspace: ({ history, children }: { history: ReactNode; children: ReactNode }) =>
    createElement('section', null, history, children),
  AgentThread: ({ controls }: { controls: ReactNode }) => controls,
}));
vi.mock('../../../lib/useOverlayOcclusion', () => ({ useOverlayOcclusion: () => {} }));
vi.mock('../cuemesh/WorkspaceSidebar', () => ({ default: () => null }));
vi.mock('../cuemesh/Settings', () => ({ default: () => null }));
vi.mock('../cuemesh/AgentExtensions', () => ({ default: () => null }));
vi.mock('../cuemesh/AgentOverview', () => ({ default: () => null }));
vi.mock('../cuemesh/VoiceInput', () => ({ default: () => null }));
vi.mock('../cuemesh/StudioPanel', () => ({ default: () => null }));
vi.mock('../cuemesh/ReferenceImage', () => ({ ReferencePicker: () => null, ReferencePreview: () => null }));
vi.mock('../../../i18n', () => ({ default: { t: (key: string) => key } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const roster = { ok: true, tenant_id: 'qa', nodes: [{
  tenant_id: 'qa', node_id: 'studio', instance_id: 'boot', is_local: true,
  status: 'online', capabilities: ['execution_node:local'],
}] };
const run = { id: 'source', kind: 'prompt', session_id: 's', agent_id: 'agent', source: 'web', attempts: 1, status: 'failed' };
const [node] = parseWorkspaceNodes(roster);
const task = workspaceTask(run, node, workspaceRuns({ runs: [run] }, node)[0]);
let view: ReactTestRenderer;
let workspace: WorkspaceLink;
const onWorkspaceChange = (link: WorkspaceLink) => { workspace = link; };
const render = (chatRequest?: CueMeshRequest, visible = true) =>
  createElement(CueMeshView, { visible, chatRequest, onManageLocal() {}, onWorkspaceChange });
const thread = () => view.root.findByType(Thread).props;
const stage = (request: ReviewRequest) => act(async () => { view.update(render(request)); });
async function send() {
  const text = composer.text;
  await act(async () => { await thread().onSend(text); });
  composer.text = '';
}

beforeEach(() => {
  composer.text = '';
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout: () => 1, clearTimeout() {} }));
  vi.stubGlobal('localStorage', { getItem: () => null, setItem() {} });
});
afterEach(async () => {
  if (view) await act(async () => view.unmount());
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

async function fixture() {
  const commands = ['a', 'b'].map(command_id => ({
    schema: RECEIPT_SCHEMA, command_id, run_id: run.id, attempt: 1, execution_node: 'local',
    runtime: run.agent_id, state: 'exited', exit_code: 7,
  }));
  const response = {
    run_id: run.id, session_id: 's', task_status: run.status, attempts: 1, event_cursor: 0, commands,
    capability: { status: 'supported', source: 'native', runtime: 'agent', supports_exit_code: true },
  };
  const sent: Extract<Request, { kind: 'create_run' }>[] = [];
  const monitor = vi.fn(() => ({ ...run, id: 'review', status: 'completed' }));
  const readCommands = vi.fn<() => typeof response | Promise<typeof response>>(() => response);
  function read(request: Request) {
    switch (request.kind) {
      case 'agents': return { agents: [{ id: 'agent', type: 'claude', name: 'Agent', capabilities: { acp: 'supported' } }] };
      case 'runtimes': return { runtimes: [{ agent_id: 'agent', entrypoints: { acp: { available: true } } }] };
      case 'sessions': return { sessions: [{ id: 's', agent_id: 'agent' }, { id: 'other', agent_id: 'agent' }] };
      case 'runs': return { runs: [run] };
      case 'dcc_instances': return { instances: [] };
      case 'options': return { models: [], efforts: [], tiers: [] };
      case 'messages': return { session_id: request.session_id, messages: [], event_cursor: -1 };
      case 'events': return { session_id: request.session_id, next_after: -1, events: [] };
      case 'workspace':
        if (request.op === 'nodes') return roster;
        if (request.op === 'task') return run;
        if (request.op === 'commands') return readCommands();
        break;
      case 'create_run':
        sent.push(request);
        return { ...run, id: 'review', status: 'queued' };
      case 'run': return monitor();
    }
    throw new Error('Unexpected request');
  }
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === 'cuemesh_discover') return { base_url: 'http://127.0.0.1:7474', token_required: false };
    if (command !== 'cuemesh_request') throw new Error('Unexpected command');
    return { data: await read((args as { request: Request }).request), revision: null };
  });
  await act(async () => { view = create(render()); });
  const [a, b] = workspaceEvidence(task, [], response).commands.map(row => reviewRequest(workspace.scope, task, row, 'retry'));
  return { a, b, commands, sent, monitor, readCommands, response };
}

it('preserves existing notes and review A when review B targets the same composer', async () => {
  const { a, b, sent } = await fixture();
  await stage(a);
  composer.text += '\nKeep this note.';
  const draft = composer.text;
  await stage(b);
  expect(composer.text).toBe(draft);
  expect(sent).toHaveLength(0);
  await send();
  expect(sent[0].context.attrs.command_review).toEqual(a.origin);
  await stage({ ...b });
  expect(composer.text).toBe(b.prompt);
  await send();
  expect(sent[1].context.attrs.command_review).toEqual(b.origin);
});

it('does not leave the review lock on a discarded composer', async () => {
  const { a, b } = await fixture();
  await stage(a);
  await act(async () => { view.update(render({ kind: 'extensions' })); });
  expect(view.root.findAllByType(Thread)).toHaveLength(0);
  composer.text = '';
  await stage(b);
  expect(composer.text).toBe(b.prompt);
});

it('rejects combined review text even when a second identity was pasted manually', async () => {
  const { a, b, sent } = await fixture();
  await stage(a);
  await act(async () => { await expect(thread().onSend(a.prompt + '\n\n' + b.prompt)).rejects.toThrow(); });
  expect(sent).toHaveLength(0);
  composer.text = 'Ordinary follow-up';
  await send();
  expect(sent[0].context.attrs?.command_review).toBeUndefined();
});

it('restores the original review when a session change interrupts validation before dispatch', async () => {
  const { a, sent, response, readCommands } = await fixture();
  await stage(a);
  const open = (id: string) => act(async () => { view.root.findByType(WorkspaceSidebar).props.onSession(id); });
  let resume: () => void;
  readCommands.mockImplementationOnce(() => new Promise(resolve => { resume = () => resolve(response); }));
  let pending: Promise<void>;
  await act(async () => { pending = thread().onSend(composer.text); });
  expect(readCommands).toHaveBeenCalledOnce();
  composer.text = '';
  await open('other');
  await act(async () => {
    resume();
    await expect(pending).rejects.toThrow();
  });
  expect(composer.text).toBe('');
  expect(sent).toHaveLength(0);
  await open('s');
  expect(composer.text).toBe(a.prompt);
  await send();
  expect(sent[0].context.attrs.command_review).toEqual(a.origin);
  expect(readCommands).toHaveBeenCalledTimes(2);
});

it('keeps uncertain review A available while review B occupies the composer', async () => {
  const { a, b, monitor, sent } = await fixture();
  monitor.mockImplementationOnce(() => { throw new Error('Lost run observation'); });
  await stage(a);
  await send();
  await act(async () => { view.update(render(a, false)); });
  await act(async () => { view.update(render(a)); });
  await stage(b);
  const restore = () => view.root.findByProps({ 'aria-label': '未确认的消息' }).findByType('button');
  await act(async () => { restore().props.onClick(); });
  expect(composer.text).toBe(b.prompt);
  await send();
  expect(sent[1].context.attrs.command_review).toEqual(b.origin);
  await act(async () => { restore().props.onClick(); });
  expect(composer.text).toBe(a.prompt);
  await send();
  expect(sent[2].context.attrs.command_review).toEqual(a.origin);
});

it('revalidates an accepted review after uncertain monitoring and refuses a corrected result', async () => {
  const { a, commands, sent, monitor, readCommands } = await fixture();
  monitor.mockImplementationOnce(() => { throw new Error('Lost run observation'); });
  await stage(a);
  await send();
  expect(sent[0].context.attrs.command_review).toEqual(a.origin);
  await act(async () => { view.update(render(a, false)); });
  await act(async () => { view.update(render(a)); });
  const restore = view.root.findByProps({ 'aria-label': '未确认的消息' }).findByType('button');
  expect(restore.props.disabled).toBe(false);
  await act(async () => { restore.props.onClick(); });
  expect(composer.text).toBe(a.prompt);
  commands[0].exit_code = 0;
  await act(async () => { await expect(thread().onSend(composer.text)).rejects.toThrow(); });
  expect(readCommands).toHaveBeenCalledTimes(2);
  expect(sent).toHaveLength(1);
  commands[0].exit_code = 7;
  await send();
  expect(sent[1].context.attrs.command_review).toEqual(a.origin);
});
