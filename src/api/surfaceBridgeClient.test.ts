import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  pushClientSurfaceActionResult,
  pushClientSurfaceState,
  resolveScopedCueMeshSseHeaders,
  subscribeClientSurfaceActions,
  type ClientSurfaceSnapshotPayload,
} from './surfaceBridgeClient';

const mockLoopbackFetch = vi.fn();
const mockGetCueMeshHostStatus = vi.fn();
const mockIsTauriShell = vi.fn(() => false);
const mockResolveCueMeshOrigin = vi.fn(() => 'http://127.0.0.1:4321');

vi.mock('./tauriLoopbackFetch', () => ({
  loopbackAwareFetch: (...args: unknown[]) => mockLoopbackFetch(...args),
}));

vi.mock('./workbenchCommands', () => ({
  getCueMeshHostStatus: (...args: unknown[]) => mockGetCueMeshHostStatus(...args),
}));

vi.mock('../platform/platformAdapter', () => ({
  isLoopbackHostname: (host: string) => host === '127.0.0.1' || host === 'localhost',
  isTauriShell: () => mockIsTauriShell(),
  resolveCueMeshOrigin: () => mockResolveCueMeshOrigin(),
}));

const SAMPLE_SNAPSHOT: ClientSurfaceSnapshotPayload = {
  clientId: 'dcc-mcp-desktop',
  appName: 'DCC Buddy',
  sidebarCollapsed: false,
  rightPaneCollapsed: false,
  openTabs: [],
  onlineDccs: [],
  hotspots: [],
  supportedActions: ['get_appearance'],
};

describe('surfaceBridgeClient', () => {
  let storage: Map<string, string>;

  beforeEach(() => {
    storage = new Map();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
        removeItem: (key: string) => {
          storage.delete(key);
        },
      },
    });
    mockLoopbackFetch.mockReset();
    mockGetCueMeshHostStatus.mockReset();
    mockIsTauriShell.mockReturnValue(false);
    mockResolveCueMeshOrigin.mockReturnValue('http://127.0.0.1:4321');
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('pushes client surface state with optional bearer token and handles errors', async () => {
    storage.set('cuemesh_token', 'tok_123');
    mockLoopbackFetch.mockResolvedValueOnce({ ok: true });

    await expect(pushClientSurfaceState(SAMPLE_SNAPSHOT)).resolves.toBe(true);
    expect(mockLoopbackFetch).toHaveBeenCalledWith(
      'http://127.0.0.1:4321/api/v1/client/state',
      expect.objectContaining({
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer tok_123',
        },
      }),
    );

    mockLoopbackFetch.mockResolvedValueOnce({ ok: false });
    await expect(pushClientSurfaceState(SAMPLE_SNAPSHOT)).resolves.toBe(false);

    mockLoopbackFetch.mockRejectedValueOnce(new Error('network down'));
    await expect(pushClientSurfaceState(SAMPLE_SNAPSHOT)).resolves.toBe(false);
  });

  it('pushes action results and returns false on HTTP error or rejection', async () => {
    mockLoopbackFetch.mockResolvedValueOnce({ ok: true });
    const payload = {
      actionId: 'act_1',
      seq: 1,
      action: 'get_appearance',
      ok: true,
      result: { preference: 'system', effectiveTheme: 'dark' },
    };

    await expect(pushClientSurfaceActionResult(payload)).resolves.toBe(true);
    expect(mockLoopbackFetch).toHaveBeenCalledWith(
      'http://127.0.0.1:4321/api/v1/client/actions/result',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }),
    );

    mockLoopbackFetch.mockResolvedValueOnce({ ok: false });
    await expect(pushClientSurfaceActionResult(payload)).resolves.toBe(false);

    mockLoopbackFetch.mockRejectedValueOnce(new Error('offline'));
    await expect(pushClientSurfaceActionResult(payload)).resolves.toBe(false);
  });

  it('resolves scoped SSE headers using hosted CueMesh token only for matching loopback port', async () => {
    mockIsTauriShell.mockReturnValue(true);
    mockGetCueMeshHostStatus.mockResolvedValueOnce({ port: 4321, sse_token: 'sse_abc' });

    await expect(
      resolveScopedCueMeshSseHeaders('http://127.0.0.1:4321', { Accept: 'text/event-stream' }),
    ).resolves.toEqual({
      Accept: 'text/event-stream',
      Authorization: 'Bearer sse_abc',
    });

    mockGetCueMeshHostStatus.mockResolvedValueOnce({ port: 9999, sse_token: 'sse_other' });
    await expect(
      resolveScopedCueMeshSseHeaders('http://127.0.0.1:4321', { Accept: 'text/event-stream' }),
    ).resolves.toEqual({
      Accept: 'text/event-stream',
    });
  });

  it('subscribes to SSE stream and forwards monotonically increasing action events', async () => {
    const encoder = new TextEncoder();
    const frame =
      'data: {"seq":1,"id":"act_sse_1","action":"get_appearance","params":{},"createdAt":"2026-12-27T00:00:00Z"}\n\n' +
      'data: {"seq":1,"id":"act_dup","action":"get_appearance","params":{},"createdAt":"2026-12-27T00:00:00Z"}\n\n';
    let delivered = false;
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url.includes('/api/v1/daemon/status')) {
        return {
          ok: true,
          json: async () => ({ instance_id: 'inst-1', started_at: 't1', pid: 42 }),
        };
      }
      return {
        ok: true,
        body: {
          getReader: () => ({
            read: async () => {
              if (!delivered) {
                delivered = true;
                return { value: encoder.encode(frame), done: false };
              }
              return { value: undefined, done: true };
            },
          }),
        },
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    const received: string[] = [];
    const onConnected = vi.fn();
    const stop = subscribeClientSurfaceActions(
      (event) => {
        received.push(event.id);
        stop();
      },
      { onConnected },
    );

    await new Promise((resolve) => setTimeout(resolve, 30));
    stop();

    expect(onConnected).toHaveBeenCalledWith({ reconnected: false, instanceReset: false });
    expect(received).toEqual(['act_sse_1']);
  });

  it('handles storage errors, blank tokens, and invalid SSE origins gracefully', async () => {
    storage.set('cuemesh_token', '   ');
    mockLoopbackFetch.mockResolvedValueOnce({ ok: true });
    await expect(pushClientSurfaceState(SAMPLE_SNAPSHOT)).resolves.toBe(true);
    expect(mockLoopbackFetch).toHaveBeenCalledWith(
      'http://127.0.0.1:4321/api/v1/client/state',
      expect.objectContaining({
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    vi.stubGlobal('window', {
      localStorage: {
        getItem: () => {
          throw new Error('storage blocked');
        },
      },
    });
    mockIsTauriShell.mockReturnValue(true);
    mockGetCueMeshHostStatus.mockResolvedValueOnce({ port: 80, sse_token: 'tok_80' });
    await expect(
      resolveScopedCueMeshSseHeaders('http://localhost', { Accept: 'text/event-stream' }),
    ).resolves.toEqual({
      Accept: 'text/event-stream',
      Authorization: 'Bearer tok_80',
    });

    mockGetCueMeshHostStatus.mockResolvedValueOnce({ port: 80, sse_token: 'tok_80' });
    await expect(resolveScopedCueMeshSseHeaders('https://localhost')).resolves.toEqual({});

    mockGetCueMeshHostStatus.mockResolvedValueOnce({ port: 80, sse_token: 'tok_80' });
    await expect(resolveScopedCueMeshSseHeaders('http://example.com:80')).resolves.toEqual({});

    mockGetCueMeshHostStatus.mockResolvedValueOnce({ port: 80, sse_token: 'tok_80' });
    await expect(resolveScopedCueMeshSseHeaders('not-a-url')).resolves.toEqual({});

    mockGetCueMeshHostStatus.mockResolvedValueOnce({ port: 0, sse_token: 'tok_zero' });
    await expect(resolveScopedCueMeshSseHeaders('http://127.0.0.1:4321')).resolves.toEqual({});
  });

  it('detects daemon instance resets, ignores non-JSON frames, and reconnects after SSE failures', async () => {
    vi.useFakeTimers();
    const encoder = new TextEncoder();
    let connectAttempt = 0;

    const makeStreamBody = (chunks: string[]) => {
      let idx = 0;
      return {
        getReader: () => ({
          read: async () => {
            if (idx < chunks.length) {
              const value = encoder.encode(chunks[idx]);
              idx += 1;
              return { value, done: false };
            }
            return { value: undefined, done: true };
          },
        }),
      };
    };

    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url.includes('/api/v1/daemon/status')) {
        if (connectAttempt === 1) {
          return {
            ok: true,
            json: async () => ({ instance_id: 'inst-1', started_at: 't1', pid: 10 }),
          };
        }
        if (connectAttempt === 2) {
          return {
            ok: true,
            json: async () => ({ instance_id: 'inst-2', started_at: 't2', pid: 20 }),
          };
        }
        if (connectAttempt === 3) {
          return { ok: false, status: 404 };
        }
        throw new Error('status probe offline');
      }
      if (url.includes('/api/v1/client/state')) {
        return { ok: true, json: async () => ({ snapshot: null }) };
      }
      if (connectAttempt === 1) {
        return {
          ok: true,
          body: makeStreamBody([
            'data: :keepalive\n\n',
            'data: {"seq":5,"id":"act_5","action":"get_appearance","params":{},"createdAt":"2026-12-27T00:00:00Z"}\n\n',
          ]),
        };
      }
      if (connectAttempt === 2) {
        return {
          ok: true,
          body: makeStreamBody([
            'data: {"seq":1,"id":"act_reset_1","action":"get_appearance","params":{},"createdAt":"2026-12-27T00:00:00Z"}\n\n',
          ]),
        };
      }
      if (connectAttempt === 3) {
        return { ok: false, status: 503, body: null };
      }
      return {
        ok: true,
        body: makeStreamBody([
          'data: {"seq":2,"id":"act_after_err","action":"get_appearance","params":{},"createdAt":"2026-12-27T00:00:00Z"}\n\n',
        ]),
      };
    });

    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      if (url.includes('/api/v1/daemon/status')) {
        connectAttempt += 1;
      }
      return fetchMock(url, init);
    });

    const received: string[] = [];
    const connected: Array<{ reconnected: boolean; instanceReset: boolean }> = [];
    const stop = subscribeClientSurfaceActions(
      (event) => {
        received.push(event.id);
      },
      {
        onConnected: (info) => connected.push(info),
      },
    );

    await vi.advanceTimersByTimeAsync(10);
    await vi.advanceTimersByTimeAsync(1600);
    await vi.advanceTimersByTimeAsync(1600);
    await vi.advanceTimersByTimeAsync(3200);
    stop();
    vi.useRealTimers();

    expect(connected).toEqual([
      { reconnected: false, instanceReset: false },
      { reconnected: true, instanceReset: true },
      { reconnected: true, instanceReset: false },
    ]);
    expect(received).toEqual(['act_5', 'act_reset_1', 'act_after_err']);
  });
});
