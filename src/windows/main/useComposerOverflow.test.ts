import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { composerLayout, useComposerOverflow } from './useComposerOverflow';

const { portal } = vi.hoisted(() => ({ portal: vi.fn(children => children) }));
vi.mock('react-dom', () => ({ createPortal: portal }));

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('composer options within a split chat lane', () => {
  it('keeps primary choices on the row until the lane itself is narrow', () => {
    expect([168, 299, 300, 400, 401, 900].map(composerLayout)).toEqual([
      'narrow', 'narrow', 'compact', 'compact', 'inline', 'inline',
    ]);
  });

  it('moves the same controls into More on resize and disconnects the observer', () => {
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const toolbar = { clientWidth: 720 };
    const host = { closest: () => toolbar };
    const observe = vi.fn();
    const disconnect = vi.fn();
    let measure: () => void;
    vi.stubGlobal('ResizeObserver', class {
      constructor(read: () => void) { measure = read; }
      observe = observe;
      disconnect = disconnect;
    });
    function Row() {
      const { extra, place } = useComposerOverflow();
      return h('div', { ref: extra }, place('model', 'model'), place('preferences', 'preferences'));
    }
    let view: ReturnType<typeof create>;
    act(() => { view = create(h(Row), { createNodeMock: () => host }); });
    expect(observe).toHaveBeenCalledWith(toolbar);
    expect(portal).not.toHaveBeenCalled();
    const resize = (width: number) => {
      portal.mockClear();
      act(() => { toolbar.clientWidth = width; measure(); });
      return portal.mock.calls.map(call => call[0]);
    };
    expect(resize(360)).toEqual(['preferences']);
    expect(resize(168)).toEqual(['model', 'preferences']);
    expect(portal).toHaveBeenCalledWith('model', host, 'model');
    expect(resize(200)).toEqual([]);
    expect(resize(700)).toEqual([]);
    expect(view.root.findByType('div').children).toEqual(['model', 'preferences']);
    act(() => view.unmount());
    expect(disconnect).toHaveBeenCalledOnce();
  });
});
