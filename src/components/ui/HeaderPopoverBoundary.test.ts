import { act, createElement as h } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { HeaderPopoverBoundary } from './HeaderPopoverBoundary';

const occlusion = vi.hoisted(() => vi.fn());
vi.mock('../../lib/useOverlayOcclusion', () => ({ useOverlayOcclusion: occlusion }));

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('closes a shared popover without losing focus to a native surface or swallowing IME Escape', () => {
  const doc = new EventTarget();
  vi.stubGlobal('document', doc);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let observe: () => void;
  const disconnect = vi.fn();
  vi.stubGlobal('MutationObserver', class {
    constructor(cb: () => void) { observe = cb; }
    observe() {}
    disconnect = disconnect;
  });
  let expanded = true;
  const trigger = { click: vi.fn(() => { expanded = false; observe(); }), focus: vi.fn() };
  const host = { querySelector: () => expanded ? trigger : null };
  let view: ReturnType<typeof create>;
  act(() => {
    view = create(h(HeaderPopoverBoundary, { children: 'menu' }), { createNodeMock: () => host });
  });
  expect(occlusion).toHaveBeenLastCalledWith(true);
  const escape = (composing = false) => Object.assign(new Event('keydown', { cancelable: true }), {
    key: 'Escape', isComposing: composing,
  });
  const inside = Object.assign(new Event('pointerdown'), { composedPath: () => [host] });
  doc.dispatchEvent(inside);
  doc.dispatchEvent(escape(true));
  expect(trigger.click).not.toHaveBeenCalled();
  const close = escape();
  act(() => { doc.dispatchEvent(close); });
  expect(close.defaultPrevented).toBe(true);
  expect(trigger.focus).toHaveBeenCalledWith({ preventScroll: true });
  expect(occlusion).toHaveBeenLastCalledWith(false);
  act(() => { expanded = true; observe(); });
  act(() => { doc.dispatchEvent(new Event('pointerdown')); });
  expect(trigger.click).toHaveBeenCalledTimes(2);
  expect(trigger.focus).toHaveBeenCalledOnce();
  act(() => view.unmount());
  expect(disconnect).toHaveBeenCalledOnce();
});
