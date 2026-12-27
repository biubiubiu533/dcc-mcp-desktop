import { afterEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../api/cuemeshClient';
import { createLiveOptionSync } from '../../stores/liveCallOptions';
import { useLiveCallStore } from '../../stores/useLiveCallStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { bindLiveChatModels, liveCallControls } from './liveCallControls';

const initialCall = useLiveCallStore.getState();
const initialChat = useWorkbenchStore.getState();
const sessionId = 'one';
const agentId = 'fixture';
const callId = 'call-one';
const choices = ['small', 'large'].map(value => ({ value, label: value.toUpperCase() }));
const catalog = {
  ...initialChat.modelCatalog, source: 'acp_options' as const,
  modelConfigId: 'model-id', models: choices, currentModel: 'small',
};
const controls = () => liveCallControls(useWorkbenchStore.getState(), useLiveCallStore.getState()).props;
let unbind: () => void;

function setup() {
  let live = 'small';
  let effective = 'small';
  let lastSeq = 1;
  const state = useLiveCallStore.getState;
  const snapshot = () => ({ callId, sessionId, agentId, model: live, lastSeq });
  const patch = vi.fn(async ({ model }: { model?: string | null }) => {
    if (model) live = model;
    lastSeq++;
    return snapshot();
  });
  const api = vi.spyOn(cuemeshClient, 'requestAcpOptions').mockImplementation(async <T>(op: Parameters<typeof cuemeshClient.requestAcpOptions>[0]) => {
    expect(op.session_id).toBe(sessionId);
    if (op.kind === 'set_session_acp_option') {
      expect(op.config_id).toBe(catalog.modelConfigId);
      effective = op.value;
    }
    return { configOptions: [{ id: catalog.modelConfigId, category: 'model', currentValue: effective, options: choices }] } as T;
  });
  const sync = createLiveOptionSync({
    callId, sessionId, agentId, current: () => state().activeSessionId === sessionId,
    state, publish: useLiveCallStore.setState, signal: new AbortController().signal,
    read: async () => snapshot(), patch, terminal: () => false,
  });
  useWorkbenchStore.setState({
    activeThreadId: sessionId, activeAgentId: agentId, modelCatalog: catalog,
    threads: ['one', 'two'].map(id => ({
      id, cuemeshSessionId: id, agentId, title: id, updatedAt: '', turns: [], running: false, eventCursor: 0,
    })),
  });
  useLiveCallStore.setState({
    activeAgentId: agentId, activeSessionId: sessionId, phase: 'live', activeModel: 'small', syncRunOptions: sync.sync,
  });
  unbind = bindLiveChatModels();
  return {
    state, api, patch, sync, effective: () => effective,
    puts: () => api.mock.calls.filter(([op]) => op.kind === 'set_session_acp_option'),
  };
}

afterEach(() => {
  unbind?.();
  useLiveCallStore.setState(initialCall, true);
  useWorkbenchStore.setState(initialChat, true);
  vi.restoreAllMocks();
});

describe('session-scoped live execution model binding', () => {
  it('updates the call and chat only after one explicit, verified ACP selection', async () => {
    const f = setup();
    const pick = controls().onSelectModel;
    pick('large');
    pick('large');
    expect(f.state()).toMatchObject({ activeModel: 'small', pendingModel: 'large' });
    expect(useWorkbenchStore.getState().modelCatalog.currentModel).toBe('small');
    await vi.waitFor(() => expect(controls().modelValue).toBe('large'));
    expect(useWorkbenchStore.getState().modelCatalog.currentModel).toBe('large');
    expect(f.effective()).toBe('large');
    expect(f.puts()).toHaveLength(1);
    expect(f.patch).toHaveBeenCalledOnce();
    expect(f.patch.mock.calls[0][0]).not.toHaveProperty('execution');
    useWorkbenchStore.setState({ activeThreadId: 'two', modelCatalog: { ...catalog, models: [...choices] } });
    expect(controls().modelUnavailable).toBe('conversation');
    expect(useWorkbenchStore.getState().modelCatalog.currentModel).toBe('small');
    useWorkbenchStore.setState({ activeThreadId: 'one', modelCatalog: catalog });
    expect(useWorkbenchStore.getState().modelCatalog.currentModel).toBe('large');
    await vi.waitFor(() => expect(f.state().modelFeedback).toBeNull());
    expect(f.puts()).toHaveLength(1);
  });

  it('reports a denied session write without publishing the live acknowledgement', async () => {
    const f = setup();
    await vi.waitFor(() => expect(f.state().modelFeedback).toBeNull());
    const original = f.api.getMockImplementation()!;
    f.api.mockImplementation(async <T>(op: Parameters<typeof cuemeshClient.requestAcpOptions>[0]) => {
      if (op.kind === 'set_session_acp_option') throw new Error('CueMesh HTTP 403 (fixture)');
      return original(op) as Promise<T>;
    });
    controls().onSelectModel('large');
    await vi.waitFor(() => expect(f.state().modelFeedback).toBe('denied'));
    expect(f.state()).toMatchObject({ activeModel: 'small', pendingModel: null });
    expect(useWorkbenchStore.getState().modelCatalog.currentModel).toBe('small');
    expect(f.puts()).toHaveLength(1);
    expect(f.patch).toHaveBeenCalledOnce();
  });

  it.each(['thread', 'agent', 'runtime', 'config', 'connection', 'call'])(
    'ignores a stale selection after the %s changes', async change => {
      const f = setup();
      await vi.waitFor(() => expect(f.state().modelFeedback).toBeNull());
      const pick = controls().onSelectModel;
      if (change === 'thread') useWorkbenchStore.setState({ activeThreadId: 'two' });
      if (change === 'agent') useLiveCallStore.setState({ activeAgentId: 'other' });
      if (change === 'runtime') useWorkbenchStore.setState({ runtimeChangePending: true });
      if (change === 'config') useWorkbenchStore.setState({ modelCatalog: { ...catalog, modelConfigId: 'different' } });
      if (change === 'connection') vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(99);
      if (change === 'call') useLiveCallStore.setState({ audioStream: {} as MediaStream });
      pick('large');
      await Promise.resolve();
      expect(f.patch).not.toHaveBeenCalled();
      expect(f.puts()).toHaveLength(0);
      expect(f.state().pendingModel).toBeNull();
    },
  );

  it('does not infer write permission from an event or a rediscovered catalog', async () => {
    const f = setup();
    f.sync.event({ seq: 2, event: 'live.options.updated', data: { model: 'large' } });
    await vi.waitFor(() => expect(f.state().modelFeedback).toBe('unconfirmed'));
    expect(controls().modelValue).toBe('small');
    useWorkbenchStore.setState({ modelCatalog: { ...catalog, models: [...choices] } });
    await vi.waitFor(() => expect(f.state().modelFeedback).toBe('unconfirmed'));
    expect(f.puts()).toHaveLength(0);
    expect(f.patch).not.toHaveBeenCalled();
  });
});
