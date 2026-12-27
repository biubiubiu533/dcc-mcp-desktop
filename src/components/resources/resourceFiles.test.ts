import { afterEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../api/cuemeshClient';
import type { LoadedWorkspaceFile, WorkspaceFileItem } from '../../types/workbench';
import { downloadOriginal, loadResourceFile, outputEntry, workspaceEntry } from './resourceFiles';

const sample: WorkspaceFileItem = {
  name: 'one.pptx', path: 'C:/sample/one.pptx', relativePath: 'one.pptx', source: 'workspace',
  updatedAt: '2026-01-01', ext: '.pptx', language: '', sizeBytes: 100,
};
const signal = () => new AbortController().signal;
const origin = cuemeshClient.getBaseUrl();
const stream = (path: string) => `${origin}/api/v1/files/stream?path=${encodeURIComponent(path)}`;
const output = (path: string, previewUrl?: string, id = 'sample') =>
  outputEntry({ id, path, title: 'Sample', previewUrl, kind: 'document' });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Resource Space file routing', () => {
  it('preserves registered stream paths and opaque parameters and never opens arbitrary imported references', async () => {
    const url = stream(sample.path) + '&v=3';
    expect(output(sample.path, url)?.source).toEqual({ kind: 'output', url });
    expect(output(url)?.name).toBe(sample.name);
    expect(output(sample.path)?.source).toEqual({ kind: 'output', url: stream(sample.path) });
    expect(output('/api/media?path=C%3A%2Fsample%2Fone.pptx')?.name).toBe(sample.name);
    expect(output('/artifacts/one.pptx', undefined, 'local_1')?.source).toEqual({ kind: 'output', url: origin + '/artifacts/one.pptx' });
    expect(output('C:/secret.pptx', undefined, 'local_1')).toBeUndefined();
    expect(output('/artifacts/../api/v1/files/stream?path=secret.pptx', undefined, 'local_1')).toBeUndefined();
    expect(output('/artifacts/demo.mp4?path=other.pptx')?.name).toBe('demo.mp4');
    expect(outputEntry({ kind: 'space', title: 'App', id: 'x', path: '/artifacts/one.pptx', metadata: { artifact_id: 'x' } })).toBeUndefined();
    for (const path of ['javascript:alert(1)', 'data:text/html,hello', 'file:///etc/passwd', '//remote/share',
      'https://example.invalid/deck.pptx', '/artifacts/%2e%2e/private', '/artifacts/%ZZ',
      'C:/sample/../secret', '/api/v1/accounts/me', '/api/media?path=../escape', '']) {
      expect(output(path), path).toBeUndefined();
    }
    for (const ref of [url + '&path=another', url + '#fragment', 'file:///tmp/test', 'https://example.invalid/download',
      stream('C:/other.pptx'), origin + '/api/secret', 'https://[bad', origin.replace('://', '://user@') + '/artifacts/item.pptx']) {
      expect(output(sample.path, ref), ref).toBeUndefined();
    }
    const file = await loadResourceFile(output(url)!, signal());
    expect(file).toMatchObject({ mediaKind: 'presentation', name: sample.name, mediaUrl: url });
  });

  it('validates returned paths and refuses mismatched, missing or redirected local files', async () => {
    const read = vi.spyOn(cuemeshClient, 'readWorkspaceFile');
    const file: LoadedWorkspaceFile = { ...sample, content: '', exists: true, mediaKind: 'presentation', mediaUrl: stream(sample.path) };
    const entry = workspaceEntry(sample);
    const active = signal();
    read.mockResolvedValueOnce(file);
    expect(await loadResourceFile(entry, active)).toMatchObject(file);
    expect(read).toHaveBeenCalledWith(sample.path, active);
    for (const patch of [{ exists: false }, { path: 'C:/sample/linked.pptx' }, { name: 'other.pptx' },
      { mediaUrl: stream('C:/other.pptx') }, { mediaUrl: 'https://example.invalid/raw' }]) {
      read.mockResolvedValueOnce({ ...file, ...patch });
      await expect(loadResourceFile(entry, signal())).rejects.toThrow();
    }
    read.mockResolvedValueOnce({ ...file, mediaKind: 'html' });
    expect((await loadResourceFile(entry, signal())).mediaKind).toBeNull();
    await expect(loadResourceFile(workspaceEntry({ ...sample, path: '../outside' }), signal())).rejects.toThrow();
    expect(read).toHaveBeenCalledTimes(7);
  });

  it('keeps local file objects out of the bridge and distinguishes true PPTX from unsupported legacy decks', async () => {
    const read = vi.spyOn(cuemeshClient, 'readWorkspaceFile');
    for (const [name, kind] of [['a.PPTX', 'presentation'], ['shot.png', 'image'], ['shot.webm', 'video'],
      ['a.htm', 'html'], ['a.ppt', null], ['a.odp', null], ['a.bin', null]] as const) {
      const file = new File(['isolated'], name, { type: 'text/html' });
      const loaded = await loadResourceFile({ name, key: name, detail: '', source: { kind: 'import', file } }, signal());
      expect(loaded.mediaKind).toBe(kind);
      expect(loaded.mediaUrl).toMatch(/^blob:/);
      if (kind === 'html') expect(loaded.content).toBe('isolated');
      URL.revokeObjectURL(loaded.mediaUrl!);
    }
    expect(read).not.toHaveBeenCalled();
  });

  it('downloads original bytes as a non-navigating binary and refuses failed responses', async () => {
    const file = await loadResourceFile(output('/artifacts/demo.bin')!, signal());
    const link = { href: '', download: '', click: vi.fn() };
    vi.stubGlobal('document', { createElement: () => link });
    vi.stubGlobal('window', { setTimeout: (finish: () => void) => finish() });
    const fetcher = vi.fn().mockResolvedValueOnce(new Response('body', { headers: { 'Content-Type': 'text/html' } }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    vi.stubGlobal('fetch', fetcher);
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:original');
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    await downloadOriginal(file, signal());
    expect(create.mock.calls[0][0]).toMatchObject({ type: 'application/octet-stream' });
    expect(link).toMatchObject({ href: 'blob:original', download: file.name });
    expect(revoke).toHaveBeenCalledWith('blob:original');
    expect(fetcher).toHaveBeenCalledWith(file.mediaUrl, expect.objectContaining({ redirect: 'error' }));
    await expect(downloadOriginal(file, signal())).rejects.toThrow();
    await expect(downloadOriginal({ ...file, mediaUrl: undefined }, signal())).rejects.toThrow();
    expect(link.click).toHaveBeenCalledTimes(1);
  });
});
