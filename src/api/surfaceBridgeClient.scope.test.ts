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
  createdAt: new Date().toISOString(), targetClientId: 'client-1',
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
