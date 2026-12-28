import { invoke } from '@tauri-apps/api/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearTelemetryLogs, getTelemetryLogs } from '../lib/telemetryLogger';
import { loopbackAwareFetch } from './tauriLoopbackFetch';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  clearTelemetryLogs();
});

describe('live offer transport telemetry', () => {
  it.each([
    ['browser-fetch', 'sessions'],
    ['browser-fetch', 'dcc-sessions'],
    ['tauri-loopback', 'sessions'],
    ['tauri-loopback', 'dcc-sessions'],
  ])('omits echoed offer data on %s POST %s while keeping the sanitized URL', async (transport, route) => {
    const native = transport === 'tauri-loopback';
    const url = 'http://127.0.0.1:14701/api/v1/live/' + route + '?token=qa-url&view=voice';
    const body = JSON.stringify({ startProof: 'qa-current', previousStartProof: 'qa-prior', sdp: 'qa-sdp' });
    const failure = native ? body : new Error(body);
    if (native) vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.mocked(invoke).mockRejectedValue(failure);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(failure));

    await expect(loopbackAwareFetch(url, { method: 'post', body })).rejects.toBe(failure);

    const logs = getTelemetryLogs({ category: 'http' });
    expect(logs).toHaveLength(1);
    const safe = url.replace('qa-url', '%5BREDACTED%5D');
    expect(logs[0]).toMatchObject({
      action: 'POST ' + safe, ok: false, level: 'error',
      meta: { transport, method: 'POST', url: safe, error: 'Live offer transport failed' },
    });
    expect(JSON.stringify(logs)).not.toMatch(/qa-url|qa-current|qa-prior|qa-sdp|startProof/i);
  });

  it.each([
    ['browser-fetch', 'state'],
    ['tauri-loopback', 'state'],
    ['browser-fetch', 'actions/result'],
    ['tauri-loopback', 'actions/result'],
  ])('omits window credentials and query data on %s POST client/%s', async (transport, route) => {
    const failure = new Error('x-cuemesh-surface: test-binding, private-checkpoint');
    if (transport === 'tauri-loopback') vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.mocked(invoke).mockRejectedValue(failure);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(failure));
    const headers = { 'x-cuemesh-surface': 'test-binding' };
    const endpoint = 'http://127.0.0.1:14701/api/v1/client/' + route;
    await expect(loopbackAwareFetch(endpoint, { method: 'POST', headers, body: 'private-checkpoint' }))
      .rejects.toBe(failure);
    const logs = getTelemetryLogs({ category: 'http' });
    expect(logs[0].meta?.error).toBe('Desktop bridge transport failed');
    expect(JSON.stringify(logs)).not.toMatch(/test-binding|private-checkpoint|x-cuemesh-surface/);
  });

  it.each([
    ['GET', '/api/v1/live/sessions'],
    ['PATCH', '/api/v1/live/sessions/call'],
    ['POST', '/api/v1/live/sessions/call/utterances'],
    ['POST', '/api/v1/sessions'],
    ['POST', '/api/v1/other?next=/api/v1/live/sessions'],
  ])('retains the original transport error for %s %s', async (method, path) => {
    const failure = new Error('Connection refused');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(failure));
    await expect(loopbackAwareFetch('http://127.0.0.1:14701' + path, { method })).rejects.toBe(failure);
    expect(getTelemetryLogs({ category: 'http' })[0].meta?.error).toBe(failure.message);
  });
});
