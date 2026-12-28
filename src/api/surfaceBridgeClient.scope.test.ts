import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  pushClientSurfaceState, resolveScopedCueMeshSseHeaders, pushClientSurfaceActionResult, subscribeClientSurfaceActions,
  type ClientSurfaceActionEvent, type SurfaceActionSource,
} from './surfaceBridgeClient';

const { post, origin, tauri, host } = vi.hoisted(() => ({
  post: vi.fn(), origin: vi.fn(), tauri: vi.fn(), host: vi.fn(),
}));
vi.mock('./tauriLoopbackFetch', () => ({ loopbackAwareFetch: post }));
vi.mock('./workbenchCommands', () => ({ getCueMeshHostStatus: host }));
vi.mock('../platform/platformAdapter', () => ({
  resolveCueMeshOrigin: origin,
  isTauriShell: tauri,
  isLoopbackHostname: (value: string) => value === '127.0.0.1',
}));

const url = 'http://127.0.0.1:7474';
const event: ClientSurfaceActionEvent = {
  id: 'cmd', seq: 1, action: 'get_appearance', params: { ignored: 'private' },
  createdAt: new Date().toISOString(),
};
const result = {
  actionId: event.id, seq: event.seq, action: event.action, ok: true, result: { effectiveTheme: 'light' },
};

beforeEach(() => {
  vi.useFakeTimers();
  origin.mockReturnValue(url);
  tauri.mockReturnValue(false);
  vi.stubGlobal('window', { localStorage: { getItem: () => null } });
  post.mockResolvedValue({ ok: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.useRealTimers();
});

describe('surface results', () => {
  it.each(['idle', 'late', 'invalid'] as const)('releases the %s body even when fetch ignores abort', async scenario => {
    const cancel = vi.fn(async () => { throw new Error('Transport already closed'); });
    const body = new ReadableStream<Uint8Array>({ cancel });
    const response = new Response(body, {
      headers: { 'x-cuemesh-surface': scenario === 'invalid' ? 'malformed' : 'abcd'.repeat(8) },
    });
    let resolveStream!: (value: Response) => void;
    const pending = new Promise<Response>(resolve => { resolveStream = resolve; });
    const network = vi.fn()
      .mockResolvedValueOnce(Response.json({ instance_id: 'qa' }))
      .mockReturnValueOnce(pending);
    vi.stubGlobal('fetch', network);
    const onBinding = vi.fn();
    const receive = vi.fn();
    const stop = subscribeClientSurfaceActions(receive, { clientId: 'client-1', onBinding });
    try {
      await vi.advanceTimersByTimeAsync(5);
      expect(network).toHaveBeenCalledTimes(2);
      if (scenario === 'late') stop();
      resolveStream(response);
      await vi.advanceTimersByTimeAsync(5);
      if (scenario === 'idle') {
        expect(body.locked).toBe(true);
        expect(onBinding).toHaveBeenCalledOnce();
      } else {
        expect(onBinding).not.toHaveBeenCalled();
      }
      stop();
      stop();
      await vi.advanceTimersByTimeAsync(2000);
      expect(cancel).toHaveBeenCalledOnce();
      expect(body.locked).toBe(false);
      expect(network).toHaveBeenCalledTimes(2);
      expect(receive).not.toHaveBeenCalled();
      if (scenario === 'idle') {
        expect(onBinding).toHaveBeenLastCalledWith(null);
        expect(onBinding).toHaveBeenCalledTimes(2);
        expect(await pushClientSurfaceActionResult(result, onBinding.mock.calls[0][0])).toBe(false);
        expect(post).not.toHaveBeenCalled();
      }
    } finally {
      stop();
    }
  });

  it('binds private state and replies to the exact stream without exposing the proof in a snapshot', async () => {
    const key = '0a12'.repeat(8);
    const onBinding = vi.fn();
    const receive = vi.fn();
    let input: ReadableStreamDefaultController<Uint8Array>;
    const network = vi.fn()
      .mockResolvedValueOnce(Response.json({ instance_id: 'qa' }))
      .mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) { input = controller; } }), {
        headers: { 'x-cuemesh-surface': key },
      }));
    vi.stubGlobal('fetch', network);
    const stop = subscribeClientSurfaceActions(receive, { clientId: 'client-1', onBinding });
    try {
      await vi.advanceTimersByTimeAsync(5);
      const source: SurfaceActionSource = onBinding.mock.calls[0][0];
      expect(network.mock.calls[1][0]).toBe(url + '/api/v1/client/actions/stream?after=0&clientId=client-1');
      expect(JSON.stringify(source)).not.toContain(key);
      const payload = {
        clientId: 'client-1', appName: 'DCC Buddy', sidebarCollapsed: true, rightPaneCollapsed: true,
        openTabs: [], onlineDccs: [], hotspots: [], supportedActions: ['get_appearance'],
      };
      expect(await pushClientSurfaceState({ ...payload, clientId: 'other' }, source)).toBe(false);
      expect(await pushClientSurfaceState(payload, source)).toBe(true);
      for (const targetClientId of ['client-2', 'client-1']) {
        input.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ ...event, targetClientId }) + '\n\n'));
      }
      await vi.advanceTimersByTimeAsync(5);
      expect(receive).toHaveBeenCalledExactlyOnceWith({ ...event, targetClientId: 'client-1' }, source);
      expect(await pushClientSurfaceActionResult(result, source)).toBe(true);
      for (const [endpoint, request] of post.mock.calls) {
        expect(endpoint).not.toContain(key);
        expect(request.body).not.toContain(key);
        expect(request.headers['x-cuemesh-surface']).toBe(key);
        expect(request.redirect).toBe('error');
      }
      input.close();
      await vi.advanceTimersByTimeAsync(5);
      expect(onBinding).toHaveBeenLastCalledWith(null);
      expect(await pushClientSurfaceActionResult(result, source)).toBe(false);
      expect(await pushClientSurfaceState(payload, source)).toBe(false);
      expect(post).toHaveBeenCalledTimes(2);
    } finally {
      stop();
    }
  });

  it('keeps a legacy stream usable while rejecting unbound targeted frames', async () => {
    const frames = [{ ...event, targetClientId: 'client-1' }, event];
    const network = vi.fn()
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(new Response(frames.map(item => 'data: ' + JSON.stringify(item) + '\n\n').join('')));
    vi.stubGlobal('fetch', network);
    const receive = vi.fn();
    const onBinding = vi.fn();
    const stop = subscribeClientSurfaceActions(receive, { clientId: 'client-1', onBinding });
    try {
      await vi.advanceTimersByTimeAsync(5);
      expect(onBinding).not.toHaveBeenCalled();
      expect(receive).toHaveBeenCalledOnce();
      expect(receive.mock.calls[0][0]).toEqual(event);
    } finally {
      stop();
    }
  });

  it.each([
    [{ state: { clientId: 'live' } }, 5],
    [{ snapshot: { clientId: 'legacy' } }, 5],
    [{ connected: true }, 5],
    [{ state: null }, 0],
  ] as const)('only resets the reconnect position on explicit empty state %j', async (state, position) => {
    const network = vi.fn()
      .mockResolvedValueOnce(Response.json({ instance_id: 'first' }))
      .mockResolvedValueOnce(new Response('data: ' + JSON.stringify({ ...event, seq: 5 }) + '\n\n'))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json(state))
      .mockResolvedValueOnce(new Response(new ReadableStream()));
    vi.stubGlobal('fetch', network);
    const onConnected = vi.fn();
    const stop = subscribeClientSurfaceActions(vi.fn(), { onConnected });
    try {
      await vi.advanceTimersByTimeAsync(1510);
      expect(network.mock.calls[4][0]).toBe(url + '/api/v1/client/actions/stream?after=' + position);
      expect(onConnected).toHaveBeenLastCalledWith({ reconnected: true, instanceReset: position === 0 });
    } finally {
      stop();
    }
  });

  it('reports an oversized UTF-8 receipt without sending or truncating private results', async () => {
    const oversized = { ...result, result: { item: '🗂'.repeat(16_384) } };
    expect(await pushClientSurfaceActionResult(oversized)).toBe(true);
    expect(JSON.parse(post.mock.calls[0][1].body)).toEqual({
      actionId: event.id, seq: 1, action: 'get_appearance', ok: false, error: 'result_too_large',
    });
    expect(await pushClientSurfaceActionResult({ ...result, result: { item: 'x'.repeat(65_525) } })).toBe(true);
    expect(JSON.parse(post.mock.calls[1][1].body)).toMatchObject({ ok: true, result: { item: 'x'.repeat(65_525) } });
  });

  it('restarts the cursor after a missing server snapshot and an account switch', async () => {
    const frames = (...events: unknown[]) => new Response(events.map(value =>
      'data: ' + JSON.stringify(value) + '\n\n').join(''));
    const status = () => new Response(null, { status: 404 });
    const network = vi.fn()
      .mockResolvedValueOnce(Response.json({ started_at: 'now', pid: 42 }))
      .mockResolvedValueOnce(frames({ ...event, seq: 0 }, { ...event, seq: 2 }))
      .mockResolvedValueOnce(status())
      .mockResolvedValueOnce(Response.json({ snapshot: null }))
      .mockResolvedValueOnce(frames({ ...event, id: 'after-restart' }))
      .mockResolvedValueOnce(status())
      .mockResolvedValueOnce(frames({ ...event, id: 'after-auth' }));
    vi.stubGlobal('fetch', network);
    const actions = vi.fn();
    const onConnected = vi.fn();
    const stop = subscribeClientSurfaceActions(actions, { onConnected });
    try {
      await vi.advanceTimersByTimeAsync(1510);
      expect(network.mock.calls[3][0]).toBe(url + '/api/v1/client/state');
      expect(network.mock.calls[4][0]).toBe(url + '/api/v1/client/actions/stream?after=0');
      vi.stubGlobal('window', { localStorage: { getItem: () => 'next-account' } });
      await vi.advanceTimersByTimeAsync(1510);
      expect(network.mock.calls[6][0]).toBe(url + '/api/v1/client/actions/stream?after=0');
      expect(actions.mock.calls.map(([item]) => item.id)).toEqual(['cmd', 'after-restart', 'after-auth']);
      expect(onConnected.mock.calls.map(([item]) => item.instanceReset)).toEqual([false, true, true]);
    } finally {
      stop();
    }
  });

  it('retains the last cursor after a failed probe and never accepts incomplete events', async () => {
    const stream = new Response([null, {}, { id: 'no-action', seq: 1 }, { ...event, id: '' }, event]
      .map(item => 'data: ' + JSON.stringify(item) + '\n\n').join(''));
    const network = vi.fn()
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(stream)
      .mockRejectedValueOnce(new Error('starting'))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', network);
    const consume = vi.fn();
    const stop = subscribeClientSurfaceActions(consume);
    try {
      await vi.advanceTimersByTimeAsync(1510);
      expect(consume).toHaveBeenCalledOnce();
      expect(network.mock.calls[3][0]).toBe(url + '/api/v1/client/actions/stream?after=1');
    } finally {
      stop();
    }
  });

  it('sends one scoped result and never republishes the requested content', async () => {
    const controller = new AbortController();
    const send = () => pushClientSurfaceActionResult(result, {
      signal: controller.signal, isCurrent: () => origin() === url && !controller.signal.aborted,
    });
    expect(await send()).toBe(true);
    expect(post.mock.calls[0][0]).toBe(url + '/api/v1/client/actions/result');
    expect(JSON.parse(post.mock.calls[0][1].body)).toEqual({
      actionId: 'cmd', seq: 1, action: 'get_appearance', ok: true, result: { effectiveTheme: 'light' },
    });
    post.mockRejectedValueOnce(new Error('offline'));
    expect(await send()).toBe(false);
    origin.mockReturnValue('http://127.0.0.1:7475');
    expect(await send()).toBe(false);
    origin.mockReturnValue(url);
    controller.abort();
    expect(await send()).toBe(false);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('confines service credentials to the correct local listener and handles offline state', async () => {
    tauri.mockReturnValue(true);
    host.mockResolvedValue({ port: 7474, sse_token: 'example' });
    expect(await resolveScopedCueMeshSseHeaders(url)).toEqual({ Authorization: 'Bearer example' });
    for (const other of ['http://127.0.0.1:7475', 'http://example.org:7474', 'https://127.0.0.1:7474', 'invalid']) {
      expect(await resolveScopedCueMeshSseHeaders(other)).toEqual({});
    }
    host.mockRejectedValueOnce(new Error('offline'));
    expect(await resolveScopedCueMeshSseHeaders(url)).toEqual({});
    const payload = {
      clientId: 'client-1', appName: 'DCC Buddy', sidebarCollapsed: true, rightPaneCollapsed: true,
      openTabs: [], onlineDccs: [], hotspots: [], supportedActions: ['get_appearance'],
    };
    expect(await pushClientSurfaceState(payload)).toBe(true);
    post.mockRejectedValueOnce(new Error('offline'));
    expect(await pushClientSurfaceState(payload)).toBe(false);
  });

  it('ignores repeated SSE positions and invalidates replies as soon as the stream closes', async () => {
    let input: ReadableStreamDefaultController<Uint8Array>;
    const received: ClientSurfaceActionEvent[] = [];
    let source: SurfaceActionSource | undefined;
    const stream = new ReadableStream<Uint8Array>({ start(controller) { input = controller; } });
    const network = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ instance_id: 'one' })))
      .mockResolvedValueOnce(new Response(stream))
      .mockResolvedValueOnce(new Response(JSON.stringify({ instance_id: 'two' })))
      .mockResolvedValueOnce(new Response(new ReadableStream()));
    vi.stubGlobal('fetch', network);
    const onConnected = vi.fn();
    const stop = subscribeClientSurfaceActions((item, answer) => { received.push(item); source = answer; }, { onConnected });
    try {
      await vi.advanceTimersByTimeAsync(10);
      const send = (s: string) => input.enqueue(new TextEncoder().encode(s));
      send(': keepalive\r\ndata: invalid\r\n\r\ndata: ' + JSON.stringify(event) + '\r');
      send('\n\r\ndata: ' + JSON.stringify(event) + '\n\n');
      await vi.advanceTimersByTimeAsync(10);
      expect(received).toEqual([event]);
      expect(source?.isCurrent()).toBe(true);
      vi.stubGlobal('window', { localStorage: { getItem: () => 'changed-account' } });
      expect(await pushClientSurfaceActionResult(result, source)).toBe(false);
      vi.stubGlobal('window', { localStorage: { getItem: () => null } });
      expect(await pushClientSurfaceActionResult(result, source)).toBe(true);
      input.close();
      await vi.advanceTimersByTimeAsync(10);
      expect(await pushClientSurfaceActionResult(result, source)).toBe(false);
      await vi.advanceTimersByTimeAsync(1600);
      expect(onConnected).toHaveBeenLastCalledWith({ reconnected: true, instanceReset: true });
      expect(network.mock.calls.at(-1)?.[0]).toBe(url + '/api/v1/client/actions/stream?after=0');
    } finally {
      stop();
    }
    expect(post).toHaveBeenCalledOnce();
  });
});
