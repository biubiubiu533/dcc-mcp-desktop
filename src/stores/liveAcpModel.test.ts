import { afterEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../api/cuemeshClient';
import { CueMeshLiveError, type CueMeshLiveOptionsReceipt } from '../api/liveCallClient';
import { liveAcpModel, type LiveAcpModel } from './liveAcpModel';
import { createLiveOptionSync, emptyLiveOptions, type LiveOptionState } from './liveCallOptions';

const sessionId = 'voice-session';
const agentId = 'test-agent';
const callId = 'call-1';
const owner = { sessionId, agentId, callId };
const configId = 'execution-model';
const option = {
  id: configId, category: 'model', currentValue: 'small',
  options: [{ value: 'small' }, { group: 'models', options: [{ value: 'large' }] }],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture() {
  let state: LiveOptionState = { ...emptyLiveOptions, activeModel: 'small', activeModelLabel: 'Small' };
  let effective = 'small';
  let live = 'small';
  let seq = 1;
  const published: (string | null)[] = [];
  const abort = new AbortController();
  const session = {
    sessionId, agentId, revision: 1, initialModel: 'small',
    current: vi.fn(() => true),
    read: vi.fn(async (_choice?: string) => effective),
    select: vi.fn(async (value: string) => {
      effective = value;
      return { configOptions: [{ ...option, currentValue: effective }] };
    }),
  } satisfies LiveAcpModel;
  const snapshot = (): CueMeshLiveOptionsReceipt => ({ ...owner, model: live, lastSeq: seq });
  const read = vi.fn(async () => snapshot());
  const patch = vi.fn(async ({ model }: { model?: string | null }) => {
    if (model) live = model;
    seq++;
    return snapshot();
  });
  const sync = createLiveOptionSync({
    ...owner, current: () => !abort.signal.aborted, state: () => state, signal: abort.signal,
    publish: update => {
      state = { ...state, ...update };
      published.push(state.activeModel);
    },
    read, patch, terminal: () => false,
  });
  const bind = () => sync.sync({ sessionId, execution: session });
  const pick = (model = 'large') => sync.sync({ sessionId, model, execution: session });
  const event = (model: string, eventSeq = ++seq) => {
    live = model;
    sync.event({ event: 'live.options.updated', data: { ...owner, model }, seq: eventSeq });
  };
  return {
    bind, pick, event, sync, session, read, patch, published, abort,
    state: () => state, changeAgent: (model: string) => { effective = model; },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('scoped ACP model options', () => {
  const scope = () => liveAcpModel({
    sessionId, agentId, configId, initialModel: 'small', selected: () => true,
  });

  it('reads grouped choices, scopes writes to the advertised model and rejects a connection change', async () => {
    const api = vi.spyOn(cuemeshClient, 'requestAcpOptions').mockResolvedValue({ configOptions: [option] });
    const model = scope();
    await expect(model.read('large')).resolves.toBe('small');
    await model.select('large');
    expect(api.mock.calls).toEqual([
      [{ kind: 'session_acp_options', session_id: sessionId }],
      [{ kind: 'set_session_acp_option', session_id: sessionId, config_id: configId, value: 'large' }],
    ]);
    vi.spyOn(cuemeshClient, 'getConnectionRevision').mockReturnValue(100);
    await expect(model.select('small')).rejects.toMatchObject({ code: 'acp_changed' });
    expect(api).toHaveBeenCalledTimes(2);
  });

  it.each([
    { configOptions: [option], session_id: 'foreign' },
    { configOptions: [option], agentId: 'foreign' },
    { configOptions: [option, option] },
    { configOptions: [{ ...option, category: 'permission' }] },
    { configOptions: [{ ...option, readOnly: true }] },
    { configOptions: [{ ...option, disabled: true }] },
    { configOptions: [{ ...option, currentValue: 'missing' }] },
    { configOptions: [] },
    { configOptions: [{ ...option, options: [{ value: 'small' }, { value: 'large', disabled: true }] }] },
  ])('does not authorize a write using an unrelated or incomplete receipt %#', async result => {
    const api = vi.spyOn(cuemeshClient, 'requestAcpOptions').mockResolvedValue(result);
    await expect(scope().read('large')).rejects.toBeInstanceOf(CueMeshLiveError);
    expect(api).toHaveBeenCalledExactlyOnceWith({ kind: 'session_acp_options', session_id: sessionId });
  });
});

describe('live and ACP execution agreement', () => {
  it('keeps the confirmed model while a successful live change awaits ACP readback', async () => {
    const f = fixture();
    await f.bind();
    const result = deferred<string>();
    f.session.select.mockImplementationOnce(async () => {
      f.session.read.mockReturnValueOnce(result.promise);
      return { configOptions: [{ ...option, currentValue: 'large' }] };
    });
    const writing = f.pick();
    await vi.waitFor(() => expect(f.session.select).toHaveBeenCalledOnce());
    expect(f.state()).toMatchObject({ activeModel: 'small', pendingModel: 'large' });
    result.resolve('small');
    await writing;
    expect(f.published).not.toContain('large');
    expect(f.state()).toMatchObject({ activeModel: 'small', pendingModel: null, modelFeedback: 'unconfirmed' });
  });

  it('confirms a lost PATCH response by scoped GET and verifies the effective model', async () => {
    vi.useFakeTimers();
    const f = fixture();
    await f.bind();
    const delayed = deferred<CueMeshLiveOptionsReceipt>();
    f.patch.mockReturnValueOnce(delayed.promise);
    f.read.mockResolvedValueOnce({ ...owner, model: 'small', lastSeq: 1 })
      .mockResolvedValueOnce({ ...owner, model: 'large', lastSeq: 5 });
    const writing = f.pick();
    await vi.advanceTimersByTimeAsync(8100);
    await writing;
    expect(f.read).toHaveBeenCalledTimes(2);
    expect(f.session.select).toHaveBeenCalledExactlyOnceWith('large');
    expect(f.state()).toMatchObject({ activeModel: 'large', modelFeedback: null, pendingModel: null });
    delayed.resolve({ ...owner, model: 'small', lastSeq: 3 });
    f.event('small', 4);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.state().activeModel).toBe('large');
  });

  it('observes another client without manufacturing a matching ACP write', async () => {
    const f = fixture();
    await f.bind();
    f.event('large');
    await vi.waitFor(() => expect(f.state().modelFeedback).toBe('unconfirmed'));
    expect(f.state().activeModel).toBe('small');
    f.changeAgent('large');
    await f.sync.refresh();
    await vi.waitFor(() => expect(f.state().activeModel).toBe('large'));
    expect(f.state().modelFeedback).toBeNull();
    expect(f.session.select).not.toHaveBeenCalled();
    expect(f.patch).not.toHaveBeenCalled();
  });

  it('discards out-of-order ACP reads after a newer sequenced model event', async () => {
    const f = fixture();
    await f.bind();
    const stale = deferred<string>();
    f.session.read.mockReturnValueOnce(stale.promise);
    f.event('large');
    f.event('small');
    stale.resolve('large');
    await stale.promise;
    expect(f.published).not.toContain('large');
    expect(f.session.select).not.toHaveBeenCalled();
  });

  it.each(['foreign-call', 'foreign-session', 'foreign-agent', 'foreign-target', 'old-sequence'])(
    'requires a fresh live receipt before writing ACP (%s)', async kind => {
      const f = fixture();
      await f.bind();
      f.read.mockResolvedValueOnce({ ...owner, model: 'small', lastSeq: 1 }).mockResolvedValueOnce({
        ...owner, model: 'large', lastSeq: kind === 'old-sequence' ? 1 : 3,
        ...(kind === 'foreign-call' && { callId: 'foreign' }),
        ...(kind === 'foreign-session' && { sessionId: 'foreign' }),
        ...(kind === 'foreign-agent' && { agentId: 'foreign' }),
        ...(kind === 'foreign-target' && { dccTarget: { app: 'maya', pid: 2, instanceId: 'other' } }),
      });
      await f.pick();
      expect(f.session.select).not.toHaveBeenCalled();
      expect(f.state()).toMatchObject({ activeModel: 'small', modelFeedback: 'unconfirmed' });
    },
  );

  it('preserves a concurrent choice between the two ACP reads', async () => {
    const f = fixture();
    await f.bind();
    f.read.mockResolvedValueOnce({ ...owner, model: 'small', lastSeq: 1 }).mockImplementationOnce(async () => {
      f.changeAgent('external');
      return { ...owner, model: 'large', lastSeq: 4 };
    });
    await f.pick();
    expect(f.session.select).not.toHaveBeenCalled();
    expect(f.state()).toMatchObject({ activeModel: 'external', modelFeedback: 'unconfirmed' });
  });

  it('discards a stale final ACP read when another client switches during verification', async () => {
    const f = fixture();
    await f.bind();
    const stale = deferred<string>();
    f.session.select.mockImplementationOnce(async () => {
      f.session.read.mockReturnValueOnce(stale.promise);
      return { configOptions: [{ ...option, currentValue: 'large' }] };
    });
    const selection = f.pick();
    await vi.waitFor(() => expect(f.session.read).toHaveBeenCalledTimes(4));
    f.event('small', 3);
    stale.resolve('large');
    await selection;
    await vi.waitFor(() => expect(f.state().pendingModel).toBeNull());
    expect(f.published).not.toContain('large');
    expect(f.state().activeModel).toBe('small');
    expect(f.session.select).toHaveBeenCalledOnce();
  });

  it('checks the live owner before either write and refuses a newer third-party model', async () => {
    const f = fixture();
    await f.bind();
    f.read.mockResolvedValueOnce({ ...owner, model: 'other-client', lastSeq: 5 });
    await f.pick();
    expect(f.patch).not.toHaveBeenCalled();
    expect(f.session.select).not.toHaveBeenCalled();
    expect(f.state().modelFeedback).toBe('unconfirmed');
  });

  it('does not let a new endpoint inherit authorization for the current call', async () => {
    const f = fixture();
    await f.bind();
    await f.sync.sync({ sessionId, model: 'large', execution: { ...f.session, revision: 2 } });
    expect(f.patch).not.toHaveBeenCalled();
    expect(f.session.select).not.toHaveBeenCalled();
    expect(f.state().modelFeedback).toBe('unconfirmed');
  });

  it('does not treat an unverified catalog projection as a local choice', async () => {
    const f = fixture();
    await f.bind();
    await f.sync.sync({ sessionId, model: 'large' });
    expect(f.patch).not.toHaveBeenCalled();
    expect(f.session.select).not.toHaveBeenCalled();
    expect(f.state().activeModel).toBe('small');
  });

  it('stops before PUT when the call has been retired', async () => {
    const f = fixture();
    await f.bind();
    f.read.mockImplementationOnce(async () => {
      f.abort.abort();
      return { ...owner, model: 'large', lastSeq: 4 };
    });
    await f.pick();
    expect(f.session.select).not.toHaveBeenCalled();
    expect(f.published).not.toContain('large');
  });
});
