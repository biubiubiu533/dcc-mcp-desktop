import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../api/cuemeshClient';
import * as pptx from '../../lib/pptx';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { LoadedWorkspaceFile, WorkspaceFileItem } from '../../types/workbench';
import { ResourceSpace, type OpenResource } from './ResourceSpace';

const locale = vi.hoisted(() => ({ language: 'en-US' }));
vi.mock('react-i18next', async (original) => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key, i18n: locale }),
}));

const initial = useWorkbenchStore.getState();
const revision = cuemeshClient.getConnectionRevision();
const sample: WorkspaceFileItem = {
  name: 'review.pptx', path: 'C:/demo/review.pptx', relativePath: 'demo/review.pptx', source: 'workspace',
  updatedAt: '2026-12-27', ext: '.pptx', language: '', sizeBytes: 512,
};
const output = { id: 'out', path: '/artifacts/movie.mp4', title: 'Movie', kind: 'video' as const };
const deck = {
  width: 9000000, height: 6000000, objectUrls: [], entries: {},
  slides: [0, 1].map((index) => ({
    id: 'p' + index, xml: '', xmlPath: 'slides/' + index, index, backgroundColor: 'white',
    shapes: [{ id: 'title', name: 'Title', kind: 'text' as const, x: 0, y: 0, width: 5000, height: 5000, text: 'Slide ' + (index + 1) }],
  })),
};
let view: ReturnType<typeof create>;
let openResource: OpenResource;
const artifact = vi.fn();
const file: LoadedWorkspaceFile = { ...sample, mediaKind: 'presentation', content: '', mediaUrl: null };
function mount(local = true, ready = true) {
  const element = h(ResourceSpace, {
    ready, local, connectionRevision: revision, items: [output], onOpenArtifact: artifact,
    children: (open) => { openResource = open; return h('span', null, 'Existing library'); },
  });
  act(() => {
    if (view) view.update(element);
    else view = create(element);
  });
}

async function settle(callback: () => void) {
  await act(async () => { callback(); });
  await act(async () => { await vi.dynamicImportSettled(); });
}

async function click(label: string) {
  const target = view.root.findAllByType('button').find((node) =>
    node.props['aria-label'] === label || node.props.title === label || node.children.includes(label) ||
    node.findAllByType('span').some((span) => span.children.includes(label)));
  expect(target, label).toBeTruthy();
  await settle(() => target.props.onClick());
}

async function importFiles(...names: string[]) {
  const files = names.map((name) => new File(['<script>untrusted</script>'], name));
  const input = view.root.findByProps({ type: 'file' });
  await settle(() => input.props.onChange({ currentTarget: { files, value: '' } }));
}

beforeEach(() => {
  locale.language = 'en-US';
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    location: new URL(cuemeshClient.getBaseUrl()), navigator: { userAgent: '' }, setTimeout: vi.fn(),
  }));
  vi.stubGlobal('document', { activeElement: {}, body: {}, createElement: () => ({ click: vi.fn() }) });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('synthetic file')));
  vi.spyOn(pptx, 'parsePptx').mockResolvedValue(deck);
  vi.spyOn(cuemeshClient, 'readWorkspaceFile').mockResolvedValue(file);
  useWorkbenchStore.setState({
    cuemeshOnline: true, bootstrapPhase: 'ready', liveRosterRevision: revision, workspaceFiles: [sample],
    railView: 'files', openFileInRightPane: vi.fn(), setRailView: vi.fn(), activeThreadId: 'active-chat',
  });
  artifact.mockReset();
});

afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  useWorkbenchStore.setState(initial, true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Resource Space workspace', () => {
  it.each([['zh-CN', '工作区文件'], ['ja-JP', '作業ファイル'], ['en-US', 'Workspace files']])(
    'identifies the file list in %s', async (language, title) => {
      locale.language = language;
      mount();
      await click(title);
      expect(view.root.findByType('aside').props['aria-label']).toBe(title);
    },
  );

  it('keeps slide selection and edits across shared previews and returns to the same list', async () => {
    mount();
    expect(JSON.stringify(view.toJSON())).toContain('Existing library');
    await settle(() => openResource(sample));
    await click('Slides 2');
    await click('Edit');
    act(() => view.root.findByType('textarea').props.onChange({ target: { value: 'Private draft' } }));
    await click('Present');
    await click('Exit presentation');
    expect(view.root.findByProps({ 'aria-current': 'page' }).props['aria-label']).toBe('Slides 2');
    expect(view.root.findByType('textarea').props.value).toBe('Private draft');
    await click('Agent profile');
    await click('Workspace files');
    expect(view.root.findByProps({ 'aria-current': 'page' }).props['aria-label']).toBe('Slides 2');
    expect(view.root.findByType('textarea').props.value).toBe('Private draft');
    await click('movie.mp4');
    expect(view.root.findByType('video').props).toMatchObject({ src: cuemeshClient.getBaseUrl() + output.path, controls: true });
    expect(view.root.findAllByType('textarea')).toHaveLength(0);
    await click('Back to files');
    expect(view.root.findAllByType('video')).toHaveLength(0);
    await click('demo/review.pptx');
    expect(view.root.findByType('textarea').props.value).toBe('Private draft');
    await click('Library');
    await settle(() => openResource(output));
    expect(view.root.findByType('video').props.controls).toBe(true);
    expect(useWorkbenchStore.getState().activeThreadId).toBe('active-chat');
    expect(useWorkbenchStore.getState().openFileInRightPane).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().setRailView).not.toHaveBeenCalled();
  });

  it('routes explicitly picked images, static HTML, same-name decks and unsupported files without a bridge upload', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    mount();
    await click('Workspace files');
    await importFiles('preview.png', 'report.html', 'legacy.odp');
    const src = view.root.findByType('img').props.src;
    expect(src).toMatch(/^blob:/);
    await click('report.html');
    expect(revoke).toHaveBeenCalledWith(src);
    const frame = view.root.findByType('iframe');
    expect(frame.props).toMatchObject({ sandbox: '', referrerPolicy: 'no-referrer' });
    expect(frame.props.src).toMatch(/^blob:/);
    await click('legacy.odp');
    expect(view.root.findAllByType('iframe')).toHaveLength(0);
    expect(JSON.stringify(view.toJSON())).toContain('Preview is unavailable');
    await click('Download original');
    await importFiles('review.pptx');
    await click('Slides 2');
    await importFiles('review.pptx');
    expect(view.root.findByProps({ 'aria-current': 'page' }).props['aria-label']).toBe('Slides 1');
    expect(cuemeshClient.readWorkspaceFile).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().openFileInRightPane).not.toHaveBeenCalled();
  });

  it('ignores a late workspace read, handles errors and preserves the existing file viewer fallback', async () => {
    let finish: (result: LoadedWorkspaceFile) => void;
    vi.mocked(cuemeshClient.readWorkspaceFile).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockRejectedValueOnce(new Error('denied'));
    mount();
    await click('Workspace files');
    await click(sample.relativePath);
    const pending = vi.mocked(cuemeshClient.readWorkspaceFile).mock.calls[0][1];
    await click('movie.mp4');
    expect(pending.aborted).toBe(true);
    await settle(() => finish(file));
    expect(view.root.findByType('video')).toBeTruthy();
    await click(sample.relativePath);
    expect(view.root.findByProps({ role: 'alert' }).children[0]).toContain('Cannot read');
    await click('Retry');
    expect(view.root.findByProps({ 'aria-current': 'page' })).toBeTruthy();
    const binary = { ...sample, name: 'test.bin', path: 'C:/demo/test.bin', relativePath: 'demo/test.bin', ext: '.bin' };
    act(() => { useWorkbenchStore.setState({ workspaceFiles: [binary] }); });
    vi.mocked(cuemeshClient.readWorkspaceFile).mockResolvedValueOnce({ ...binary, content: '' });
    await click(binary.relativePath);
    await click('Open in file viewer');
    expect(useWorkbenchStore.getState().openFileInRightPane).toHaveBeenCalledWith(binary.path, binary.name);
  });

  it('restricts the local list, stops stale reads and delegates only declared artifacts', async () => {
    mount(false);
    await settle(() => openResource({ ...output, metadata: { artifact_id: 'demo' } }));
    expect(artifact).toHaveBeenCalledTimes(1);
    await settle(() => openResource({ ...output, path: 'file:///other.pptx' }));
    expect(view.root.findByProps({ role: 'alert' }).children[0]).toContain('Cannot read');
    expect(view.root.findAllByProps({ type: 'file' })).toHaveLength(0);
    expect(JSON.stringify(view.toJSON())).not.toContain(sample.name);
    expect(cuemeshClient.readWorkspaceFile).not.toHaveBeenCalled();
    mount(false, false);
    expect(view.root.findByProps({ role: 'status' }).children[0]).toContain('Reconnect');
    mount(true);
    await click('Workspace files');
    const search = vi.spyOn(cuemeshClient, 'searchWorkspaceFiles').mockRejectedValueOnce(new Error('offline')).mockResolvedValue([sample]);
    const submit = () => settle(() => view.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() }));
    await submit();
    expect(view.root.findByProps({ role: 'alert' })).toBeTruthy();
    act(() => view.root.findByProps({ type: 'search' }).props.onChange({ currentTarget: { value: 'review' } }));
    await submit();
    expect(search).toHaveBeenLastCalledWith('review', expect.any(AbortSignal));
    expect(view.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
    expect(JSON.stringify(view.toJSON())).not.toContain('movie.mp4');
  });
});
