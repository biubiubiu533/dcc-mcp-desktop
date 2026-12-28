import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startVoiceDictation } from './voiceClient';
import { isLocalVoiceReady, transcribeBlobViaLocalVoice } from './localVoiceClient';

vi.mock('./localVoiceClient', () => ({
  isLocalVoiceReady: vi.fn(), transcribeBlobViaLocalVoice: vi.fn(),
}));

type VoicePayload = { session_id: string; kind: string; text: string };
const bridge = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  unlisten: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: bridge.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: bridge.listen }));

class Recognition {
  static current: Recognition;
  constructor() { Recognition.current = this; }
  start = vi.fn();
  stop = vi.fn();
  abort = vi.fn();
  onend: (() => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onresult: ((event: { resultIndex: number; results: { isFinal: boolean; 0: { transcript: string } }[] }) => void) | null = null;
}

class Recorder {
  static current: Recorder;
  constructor() { Recorder.current = this; }
  state = 'inactive';
  onstop?: () => void;
  onerror?: () => void;
  start() { this.state = 'recording'; }
  stop = vi.fn(() => { this.state = 'inactive'; this.onstop?.(); });
}

const track = { stop: vi.fn() };
const stream = { getTracks: () => [track] };
const getUserMedia = vi.fn(async () => stream);
const webRequest = vi.fn();
const onFinal = vi.fn(), onPartial = vi.fn();
const controller = () => new AbortController();
const start = (abort: AbortController, engine: 'webspeech' | 'codex-openai' = 'webspeech') =>
  startVoiceDictation({
    engine, locale: 'zh-CN', instanceHint: 'fixture', openAiApiKey: 'synthetic-test-value',
    signal: abort.signal, onPartial, onFinal,
  });
const speech = (text: string) => ({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: text } }] });

beforeEach(() => {
  vi.stubGlobal('window', { SpeechRecognition: Recognition });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  vi.stubGlobal('MediaRecorder', Recorder);
  vi.stubGlobal('fetch', webRequest);
  vi.mocked(isLocalVoiceReady).mockResolvedValue(false);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  getUserMedia.mockResolvedValue(stream);
});

describe('ordinary dictation transport ownership', () => {
  it('waits for trailing words after stop and delivers once on browser end', async () => {
    const session = await start(controller());
    const web = Recognition.current;
    web.onresult!(speech('执行'));
    const pending = session.stop();
    expect(onFinal).not.toHaveBeenCalled();
    web.onresult!(speech('，先不要'));
    web.onend!();
    await pending;
    expect(onFinal).toHaveBeenCalledExactlyOnceWith('执行，先不要', expect.objectContaining({ source: 'web_speech' }));
    expect(webRequest).not.toHaveBeenCalled();
  });

  it('discards browser results on cancellation, even if the old callbacks were copied', async () => {
    const abort = controller();
    await start(abort);
    const web = Recognition.current;
    const result = web.onresult!, end = web.onend!;
    abort.abort();
    result(speech('late'));
    end();
    expect(web.abort).toHaveBeenCalledOnce();
    expect(onPartial).not.toHaveBeenCalled();
    expect(onFinal).not.toHaveBeenCalled();
  });

  it('does not turn a timed-out browser stop into a complete transcript', async () => {
    vi.useFakeTimers();
    const session = await start(controller());
    Recognition.current.onresult!(speech('incomplete'));
    const stop = session.stop();
    await vi.advanceTimersByTimeAsync(3000);
    await stop;
    expect(Recognition.current.abort).toHaveBeenCalledOnce();
    expect(onFinal.mock.calls.some(([text]) => text)).toBe(false);
  });

  it('releases a stream acquired after a cancelled start without starting a recorder', async () => {
    const abort = controller();
    vi.mocked(isLocalVoiceReady).mockResolvedValue(true);
    getUserMedia.mockImplementationOnce(async () => { abort.abort(); return stream; });
    await start(abort);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(transcribeBlobViaLocalVoice).not.toHaveBeenCalled();
    expect(webRequest).not.toHaveBeenCalled();
  });

  it('releases local tracks if the recorder never signals completion after stop', async () => {
    vi.useFakeTimers();
    vi.mocked(isLocalVoiceReady).mockResolvedValue(true);
    const session = await start(controller());
    Recorder.current.stop.mockImplementationOnce(() => { Recorder.current.state = 'inactive'; });
    const done = session.stop();
    await vi.advanceTimersByTimeAsync(3000);
    await done;
    expect(track.stop).toHaveBeenCalledOnce();
    expect(onFinal).toHaveBeenCalledExactlyOnceWith('');
    expect(transcribeBlobViaLocalVoice).not.toHaveBeenCalled();
  });

  it('discards a late local result and does not fall back to cloud after cancellation', async () => {
    vi.mocked(isLocalVoiceReady).mockResolvedValue(true);
    const abort = controller();
    vi.mocked(transcribeBlobViaLocalVoice).mockImplementationOnce(async () => {
      abort.abort();
      throw new Error('cancelled');
    });
    const session = await start(abort, 'codex-openai');
    await session.stop();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(webRequest).not.toHaveBeenCalled();
    expect(onFinal).not.toHaveBeenCalled();
  });

  it('does not upload a failed local recording to an unselected provider', async () => {
    vi.mocked(isLocalVoiceReady).mockResolvedValue(true);
    vi.mocked(transcribeBlobViaLocalVoice).mockRejectedValueOnce(new Error('unavailable'));
    const session = await start(controller(), 'webspeech');
    await session.stop();
    expect(webRequest).not.toHaveBeenCalled();
  });

  it('preserves local finalization while coalescing duplicate stops', async () => {
    vi.mocked(isLocalVoiceReady).mockResolvedValue(true);
    vi.mocked(transcribeBlobViaLocalVoice).mockResolvedValueOnce({ provider: 'local-whisper', text: 'local draft', filteredSilence: false });
    const session = await start(controller());
    await Promise.all([session.stop(), session.stop()]);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(transcribeBlobViaLocalVoice).toHaveBeenCalledOnce();
    expect(onFinal).toHaveBeenCalledExactlyOnceWith('local draft', expect.objectContaining({ source: 'local_voice' }));
    expect(webRequest).not.toHaveBeenCalled();
  });

  it('retains the configured transcription path without sending a prompt', async () => {
    webRequest.mockResolvedValueOnce(new Response('{"text":"draft"}'));
    const session = await start(controller(), 'codex-openai');
    await session.stop();
    expect(webRequest).toHaveBeenCalledOnce();
    expect(onFinal).toHaveBeenCalledExactlyOnceWith('draft', expect.objectContaining({ source: 'cloud_stt' }));
  });

  it('drops failed recorder data without transcribing or uploading a partial recording', async () => {
    vi.mocked(isLocalVoiceReady).mockResolvedValue(true);
    const session = await start(controller(), 'codex-openai');
    Recorder.current.onerror?.();
    await session.stop();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(transcribeBlobViaLocalVoice).not.toHaveBeenCalled();
    expect(webRequest).not.toHaveBeenCalled();
    expect(onFinal.mock.calls.some(([text]) => text)).toBe(false);
  });

  it('aborts the configured transcription and ignores an uncooperative late response', async () => {
    const abort = controller();
    webRequest.mockImplementationOnce(async () => {
      abort.abort();
      return new Response('{"text":"stale"}');
    });
    const session = await start(abort, 'codex-openai');
    await session.stop();
    expect(webRequest.mock.calls[0][1].signal?.aborted).toBe(true);
    expect(onFinal).not.toHaveBeenCalled();
  });

  it('releases acquired tracks when a recorder cannot start', async () => {
    vi.mocked(isLocalVoiceReady).mockResolvedValue(true);
    vi.stubGlobal('MediaRecorder', class { start() { throw new Error('not available'); } });
    vi.stubGlobal('window', {});
    await start(controller());
    expect(track.stop).toHaveBeenCalledOnce();
    expect(webRequest).not.toHaveBeenCalled();
  });
});

describe('Windows composer dictation bridge', () => {
  let emit: (kind: string, text?: string, session?: string) => void;
  let sessionId: string;
  const native = (abort = controller()) => startVoiceDictation({
    engine: 'codex-openai', locale: 'en-US', instanceHint: 'fixture',
    signal: abort.signal, onPartial, onFinal,
  });

  beforeEach(() => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {}, SpeechRecognition: Recognition });
    bridge.listen.mockImplementation(async (_, send: (event: { payload: VoicePayload }) => void) => {
      emit = (kind, text = '', session = sessionId) => send({ payload: { session_id: session, kind, text } });
      return bridge.unlisten;
    });
    bridge.invoke.mockImplementation(async (command, args) => {
      if (command === 'start_native_voice') sessionId = args.sessionId;
    });
  });

  it('keeps interim text provisional, waits for ended and commits the merged final just once', async () => {
    const session = await native();
    expect(bridge.invoke).toHaveBeenCalledWith('start_native_voice', { sessionId, language: 'en-US' });
    emit('ready');
    emit('interim', 'foreign', 'another');
    expect(onPartial).not.toHaveBeenCalled();
    emit('interim', 'show');
    expect(onPartial).toHaveBeenCalledWith('show');
    emit('final', 'show');
    const pending = Promise.all([session.stop(), session.stop()]);
    emit('final', 'lights');
    expect(onFinal).not.toHaveBeenCalled();
    emit('ended');
    emit('final', 'late');
    emit('ended');
    await pending;
    expect(onFinal).toHaveBeenCalledExactlyOnceWith('show lights', expect.objectContaining({ provider: 'windows-speech' }));
    expect(bridge.unlisten).toHaveBeenCalledOnce();
    expect(bridge.invoke.mock.calls.map(([command]) => command)).toEqual(['start_native_voice', 'finish_native_voice']);
  });

  it('drops late speech on route cancellation during finish', async () => {
    const abort = controller();
    const session = await native(abort);
    emit('final', 'discard');
    const pending = session.stop();
    abort.abort();
    emit('ended');
    await pending;
    expect(onFinal).not.toHaveBeenCalled();
    expect(bridge.invoke).toHaveBeenCalledWith('cancel_native_voice', { sessionId });
  });

  it('never starts after cancellation while installing the listener', async () => {
    const abort = controller();
    bridge.listen.mockImplementationOnce(async () => {
      abort.abort();
      return bridge.unlisten;
    });
    await native(abort);
    expect(bridge.invoke).not.toHaveBeenCalled();
    expect(bridge.unlisten).toHaveBeenCalledOnce();
  });

  it('cancels a delayed registration again when start resolves after route cancellation', async () => {
    const abort = controller();
    bridge.invoke.mockImplementationOnce(async () => { abort.abort(); });
    await native(abort);
    expect(bridge.invoke.mock.calls.map(([command]) => command)).toEqual([
      'start_native_voice', 'cancel_native_voice', 'cancel_native_voice',
    ]);
    expect(new Set(bridge.invoke.mock.calls.map(([, args]) => args.sessionId)).size).toBe(1);
    expect(onFinal).not.toHaveBeenCalled();
  });

  it.each(['error', 'rejected', 'stalled', 'missing-end'])('discards partial text on %s finish', async mode => {
    vi.useFakeTimers();
    const session = await native();
    emit('final', 'incomplete');
    if (mode === 'rejected') bridge.invoke.mockRejectedValueOnce(new Error('bridge gone'));
    if (mode === 'stalled') bridge.invoke.mockReturnValueOnce(new Promise(() => {}));
    const pending = session.stop();
    if (mode === 'error') emit('error', 'finish_timeout');
    await vi.advanceTimersByTimeAsync(6000);
    emit('ended');
    await pending;
    expect(bridge.invoke).toHaveBeenCalledWith('cancel_native_voice', { sessionId });
    expect(bridge.unlisten).toHaveBeenCalledOnce();
    expect(onFinal).toHaveBeenCalledExactlyOnceWith('');
  });

  it('bounds a missing ready event and revokes a delayed native registration', async () => {
    vi.useFakeTimers();
    let finishStart!: () => void;
    let invoked!: () => void;
    const dispatched = new Promise<void>(resolve => { invoked = resolve; });
    bridge.invoke.mockImplementationOnce(() => {
      invoked();
      return new Promise<void>(resolve => { finishStart = resolve; });
    });
    const opening = native();
    // Dynamic Tauri imports can settle after a fake-timer advance.
    await dispatched;
    await vi.advanceTimersByTimeAsync(13000);
    await opening;
    finishStart();
    await vi.advanceTimersByTimeAsync(0);
    expect(bridge.invoke.mock.calls.map(([command]) => command)).toEqual([
      'start_native_voice', 'cancel_native_voice', 'cancel_native_voice',
    ]);
    expect(bridge.unlisten).toHaveBeenCalledOnce();
    expect(onFinal).toHaveBeenCalledExactlyOnceWith('');
  });

  it('falls back to Web Speech once when native start fails', async () => {
    bridge.invoke.mockRejectedValueOnce(new Error('unavailable'));
    const session = await native();
    const web = Recognition.current;
    web.onresult!(speech('fallback'));
    web.onend!();
    await session.stop();
    expect(onFinal).toHaveBeenCalledExactlyOnceWith('fallback', expect.objectContaining({ source: 'web_speech' }));
    expect(bridge.unlisten).toHaveBeenCalledOnce();
  });
});
