import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../api/cuemeshClient';
import type { LoadedWorkspaceFile, WorkbenchThread, WorkspaceFileItem } from '../types/workbench';
import { useWorkbenchStore } from './useWorkbenchStore';

const initial = useWorkbenchStore.getState();

function makeFile(path: string, relativePath: string): WorkspaceFileItem {
  return {
    path,
    relativePath,
    name: relativePath.split('/').pop() || relativePath,
    ext: '.mp4',
    language: 'binary',
    sizeBytes: 1024,
    updatedAt: '',
    source: 'workspace',
  };
}

function makeLoaded(path: string): LoadedWorkspaceFile {
  return {
    path,
    name: path.split('/').pop()!,
    ext: '.mp4',
    language: 'binary',
    sizeBytes: 1024,
    updatedAt: '',
    content: '',
    mediaKind: 'video',
    mediaUrl: `http://127.0.0.1:7474/api/media?path=${encodeURIComponent(path)}`,
    exists: true,
  };
}

function makeThread(id: string, projectDir: string): WorkbenchThread {
  return {
    id,
    title: 'Media Thread',
    agentId: 'voxy-lead',
    projectDir,
    turns: [],
    createdAt: '',
    updatedAt: '',
  } as unknown as WorkbenchThread;
}

beforeEach(() => {
  useWorkbenchStore.setState({
    rightTabs: [],
    activeRightTabId: '',
    loadedFiles: {},
    threads: [makeThread('thread-ws', 'P:/ws')],
    activeThreadId: 'thread-ws',
    draftProjectDir: '',
    toastMessage: null,
    workspaceFiles: [
      makeFile('P:/ws/another/renders/demo.mp4', 'another/renders/demo.mp4'),
      makeFile('P:/ws/renders/demo.mp4', 'renders/demo.mp4'),
    ],
  });
  vi.spyOn(cuemeshClient, 'postTraceLog').mockResolvedValue(undefined);
});

afterEach(() => {
  useWorkbenchStore.setState(initial, true);
  vi.restoreAllMocks();
});

describe('chat relative media link routing to right pane', () => {
  it('resolves renders/demo.mp4 against the active workspace root instead of picking an earlier suffix match', async () => {
    const readSpy = vi
      .spyOn(cuemeshClient, 'readWorkspaceFile')
      .mockImplementation(async (path) => makeLoaded(path));

    await useWorkbenchStore.getState().openFileInRightPane('renders/demo.mp4');

    expect(readSpy).toHaveBeenCalledWith('P:/ws/renders/demo.mp4');
    const { rightTabs, activeRightTabId } = useWorkbenchStore.getState();
    const tab = rightTabs.find((t) => t.id === activeRightTabId);
    expect(tab?.kind).toBe('media');
    expect(tab?.mediaKind).toBe('video');
    expect(tab?.filePath).toBe('P:/ws/renders/demo.mp4');
    expect(tab?.url).toBe('http://127.0.0.1:7474/api/v1/files/stream?path=P%3A%2Fws%2Frenders%2Fdemo.mp4');
  });

  it('prefers exact relativePath match over an earlier suffix match even without a projectDir', async () => {
    useWorkbenchStore.setState({
      threads: [],
      activeThreadId: '',
      draftProjectDir: '',
    });
    const readSpy = vi
      .spyOn(cuemeshClient, 'readWorkspaceFile')
      .mockImplementation(async (path) => makeLoaded(path));

    await useWorkbenchStore.getState().openFileInRightPane('renders/demo.mp4');

    expect(readSpy).toHaveBeenCalledWith('P:/ws/renders/demo.mp4');
  });

  it('rejects relative media traversal paths before calling readWorkspaceFile', async () => {
    const readSpy = vi.spyOn(cuemeshClient, 'readWorkspaceFile');

    await useWorkbenchStore.getState().openFileInRightPane('../../secret.mp4');

    expect(readSpy).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().rightTabs).toHaveLength(0);
    expect(useWorkbenchStore.getState().toastMessage).toBe('无效的媒体路径或超出工作区范围');
  });

  it('handles percent-encoded spaces and non-ASCII characters in relative media links', async () => {
    useWorkbenchStore.setState({ workspaceFiles: [] });
    const readSpy = vi
      .spyOn(cuemeshClient, 'readWorkspaceFile')
      .mockImplementation(async (path) => makeLoaded(path));

    await useWorkbenchStore.getState().openFileInRightPane('renders/my%20clip%20%E4%B8%AD%E6%96%87.mp4');

    expect(readSpy).toHaveBeenCalledWith('P:/ws/renders/my clip 中文.mp4');
  });

  it('keeps percent-encoded hash (%23) as part of the filename when resolving relative paths', async () => {
    useWorkbenchStore.setState({ workspaceFiles: [] });
    const readSpy = vi
      .spyOn(cuemeshClient, 'readWorkspaceFile')
      .mockImplementation(async (path) => makeLoaded(path));

    await useWorkbenchStore.getState().openFileInRightPane('renders/my%23clip.mp4');

    expect(readSpy).toHaveBeenCalledWith('P:/ws/renders/my#clip.mp4');
  });

  it('keeps already-decoded hash (#) as part of the filename with an empty file index', async () => {
    useWorkbenchStore.setState({ workspaceFiles: [] });
    const readSpy = vi
      .spyOn(cuemeshClient, 'readWorkspaceFile')
      .mockImplementation(async (path) => makeLoaded(path));

    await useWorkbenchStore.getState().openFileInRightPane('renders/my#clip.mp4');

    expect(readSpy).toHaveBeenCalledWith('P:/ws/renders/my#clip.mp4');
    const { rightTabs, activeRightTabId } = useWorkbenchStore.getState();
    const tab = rightTabs.find((t) => t.id === activeRightTabId);
    expect(tab?.kind).toBe('media');
    expect(tab?.filePath).toBe('P:/ws/renders/my#clip.mp4');
  });

  it('preserves a newly supplied filePath when reusing an existing media tab by URL', () => {
    const url = 'http://127.0.0.1:7474/api/v1/files/stream?path=P%3A%2Fws%2Fdemo.mp4';
    useWorkbenchStore.getState().openMediaInRightPane(url, 'demo.mp4', 'video');
    expect(useWorkbenchStore.getState().rightTabs[0]?.filePath).toBeUndefined();

    useWorkbenchStore.getState().openMediaInRightPane(url, 'demo.mp4', 'video', 'P:/ws/demo.mp4');
    const tabs = useWorkbenchStore.getState().rightTabs;
    expect(tabs).toHaveLength(1);
    expect(tabs[0]?.filePath).toBe('P:/ws/demo.mp4');
  });

  it('opens a classified media error tab when workspace pre-read fails with 403', async () => {
    const err = new Error('Read file HTTP 403') as Error & { status?: number };
    err.status = 403;
    vi.spyOn(cuemeshClient, 'readWorkspaceFile').mockRejectedValue(err);

    await useWorkbenchStore.getState().openFileInRightPane('renders/demo.mp4');

    const { rightTabs, activeRightTabId } = useWorkbenchStore.getState();
    const tab = rightTabs.find((t) => t.id === activeRightTabId);
    expect(tab?.kind).toBe('media');
    expect(tab?.mediaKind).toBe('video');
    expect(tab?.filePath).toBe('P:/ws/renders/demo.mp4');
    expect(tab?.mediaError).toBe(true);
    expect(tab?.mediaErrorStatus).toBe(403);
  });

  it('opens a media error tab even when workspace pre-read fails without an HTTP status', async () => {
    vi.spyOn(cuemeshClient, 'readWorkspaceFile').mockRejectedValue(new Error('IPC read failed'));

    await useWorkbenchStore.getState().openFileInRightPane('renders/demo.mp4');

    const { rightTabs, activeRightTabId } = useWorkbenchStore.getState();
    const tab = rightTabs.find((t) => t.id === activeRightTabId);
    expect(tab?.kind).toBe('media');
    expect(tab?.mediaKind).toBe('video');
    expect(tab?.filePath).toBe('P:/ws/renders/demo.mp4');
    expect(tab?.mediaError).toBe(true);
    expect(tab?.mediaErrorStatus).toBeUndefined();
  });
});
