import { createElement as h } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { openExternalUrlMock, openPathInOsMock } = vi.hoisted(() => ({
  openExternalUrlMock: vi.fn().mockResolvedValue(undefined),
  openPathInOsMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../api/workbenchCommands', () => ({
  openExternalUrl: openExternalUrlMock,
  openPathInOs: openPathInOsMock,
}));

import { MediaPreviewStage } from './MediaPreviewStage';

let ui: ReactTestRenderer | undefined;

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function findButtonByText(renderer: ReactTestRenderer, label: string) {
  return renderer.root.findAllByType('button').find((btn) =>
    btn.findAll((node) => node.children.includes(label)).length > 0,
  );
}

beforeEach(() => {
  openExternalUrlMock.mockClear();
  openPathInOsMock.mockClear();
});

afterEach(() => {
  if (ui) {
    act(() => ui!.unmount());
    ui = undefined;
  }
  vi.restoreAllMocks();
});

describe('MediaPreviewStage error handling and external open', () => {
  it('probes HTTP status on video error to distinguish 404 (missing) and 403 (access)', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce({ status: 404 } as Response)
      .mockResolvedValueOnce({ status: 403 } as Response);

    act(() => {
      ui = create(
        h(MediaPreviewStage, {
          url: 'http://127.0.0.1:7474/api/media?path=P%3A%2Fws%2Fmissing.mp4',
          filePath: 'P:/ws/missing.mp4',
          title: 'missing.mp4',
          mediaKind: 'video',
        }),
      );
    });

    act(() => {
      ui!.root.findByType('video').props.onError({
        currentTarget: { error: { code: 4 } },
      });
    });
    await flushMicrotasks();

    expect(fetchSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:7474/api/media?path=P%3A%2Fws%2Fmissing.mp4',
      expect.objectContaining({ method: 'HEAD' }),
    );
    expect(ui!.root.findByProps({ role: 'alert' }).findAll((n) => n.children.includes('File not found')).length).toBeGreaterThan(0);

    // Retry and trigger 403 error
    act(() => {
      findButtonByText(ui!, '重试加载')!.props.onClick();
    });
    act(() => {
      ui!.root.findByType('video').props.onError({
        currentTarget: { error: { code: 4 } },
      });
    });
    await flushMicrotasks();

    expect(ui!.root.findByProps({ role: 'alert' }).findAll((n) => n.children.includes('Access denied')).length).toBeGreaterThan(0);
  });

  it('uses openPathInOs for local file paths and openExternalUrl for HTTP URLs', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({ status: 404 } as Response);

    act(() => {
      ui = create(
        h(MediaPreviewStage, {
          url: 'http://127.0.0.1:7474/api/media?path=P%3A%2Fws%2Fdemo.mp4',
          filePath: 'P:/ws/demo.mp4',
          title: 'demo.mp4',
          mediaKind: 'video',
        }),
      );
    });

    act(() => {
      ui!.root.findByType('video').props.onError({
        currentTarget: { error: { code: 4 } },
      });
    });
    await flushMicrotasks();

    act(() => {
      findButtonByText(ui!, '外部打开')!.props.onClick();
    });

    expect(openPathInOsMock).toHaveBeenCalledWith('P:/ws/demo.mp4');
    expect(openExternalUrlMock).not.toHaveBeenCalled();

    // Now render an HTTP-only video URL without local filePath
    act(() => {
      ui!.update(
        h(MediaPreviewStage, {
          url: 'https://example.com/demo.mp4',
          title: 'demo.mp4',
          mediaKind: 'video',
        }),
      );
    });
    act(() => {
      ui!.root.findByType('video').props.onError({
        currentTarget: { error: { code: 2 } },
      });
    });
    await flushMicrotasks();

    act(() => {
      findButtonByText(ui!, '外部打开')!.props.onClick();
    });

    expect(openExternalUrlMock).toHaveBeenCalledWith('https://example.com/demo.mp4');
  });

  it('keeps crossOrigin="anonymous" on video elements for CORS frame capture', () => {
    act(() => {
      ui = create(
        h(MediaPreviewStage, {
          url: 'https://example.com/demo.mp4',
          title: 'demo.mp4',
          mediaKind: 'video',
        }),
      );
    });

    expect(ui!.root.findByType('video').props.crossOrigin).toBe('anonymous');
  });

  it('renders classified access-denied card with retry and external open when initialErrorStatus is 403', () => {
    const onReload = vi.fn().mockReturnValue(true);
    act(() => {
      ui = create(
        h(MediaPreviewStage, {
          filePath: 'P:/ws/restricted.mp4',
          title: 'restricted.mp4',
          mediaKind: 'video',
          initialErrorStatus: 403,
          onReload,
        }),
      );
    });

    expect(ui!.root.findByProps({ role: 'alert' }).findAll((n) => n.children.includes('Access denied')).length).toBeGreaterThan(0);

    act(() => {
      findButtonByText(ui!, '外部打开')!.props.onClick();
    });
    expect(openPathInOsMock).toHaveBeenCalledWith('P:/ws/restricted.mp4');

    act(() => {
      findButtonByText(ui!, '重试加载')!.props.onClick();
    });
    expect(onReload).toHaveBeenCalledWith('P:/ws/restricted.mp4');
  });
});
