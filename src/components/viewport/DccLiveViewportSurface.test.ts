import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cuemeshClient } from '../../api/cuemeshClient';
import * as commands from '../../api/workbenchCommands';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { BuddyInstance, DccLiveFramePayload, RightTab } from '../../types/workbench';
import { DccLiveViewportSurface } from './DccLiveViewportSurface';
import { ViewportBuddyOverlay } from './ViewportBuddyOverlay';
import '../../i18n';

const initial = useWorkbenchStore.getState();
const openSource = vi.fn();
const first = 'data:image/png;base64,AAAA';
const second = 'data:image/png;base64,BBBB';
const stream = 'data:image/jpeg;base64,CCCC';
const frame = (pid: number, frameUrl = first): DccLiveFramePayload => ({
  dcc: 'demo', pid, frameUrl, ok: true, liveWindowFound: true, source: 'fixture',
});
const instance = (pid: number, parentPid?: number): BuddyInstance => ({
  id: 'demo-' + pid, name: 'Demo PID ' + pid, dccApp: 'demo', version: 'test', scene: 'fixture',
  port: String(8000 + pid), protocol: 'mcp', pid, parentPid, instanceType: parentPid ? 'worker' : 'gui',
  online: true, nodes: [], loadedSkills: [],
});

let view: ReturnType<typeof create> | undefined;
let stageBox: { left: number; top: number; width: number; height: number };
let imageBox: typeof stageBox;
const observers = new Set<() => void>();
const byId = (id: string) => view!.root.findByProps({ 'data-testid': id });
const image = () => byId('dcc-live-viewport-img');
const stage = () => view!.root.find(node => node.type === 'div' && typeof node.props.onWheel === 'function');
const capture = () => vi.mocked(cuemeshClient.getDccLiveFrame);
const resize = () => act(() => { for (const notify of [...observers]) notify(); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    location: new URL('http://localhost/'), navigator: { userAgent: '' }, innerWidth: 1440,
    setTimeout, clearTimeout, requestAnimationFrame: (run: FrameRequestCallback) => run(0),
  }));
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false, visibilityState: 'visible' }));
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly notify: () => void) {}
    observe() { observers.add(this.notify); }
    disconnect() { observers.delete(this.notify); }
  });
  stageBox = { left: 120, top: 40, width: 640, height: 480 };
  imageBox = { left: 140, top: 60, width: 600, height: 400 };
  vi.spyOn(commands, 'getDccViewportStreamUrlNative').mockResolvedValue(null);
  vi.spyOn(cuemeshClient, 'getDccLiveStreamUrl').mockReturnValue(null);
  vi.spyOn(cuemeshClient, 'getDccLiveFrame').mockImplementation(async (_, pid) => frame(pid ?? 701));
  vi.spyOn(cuemeshClient, 'wakeDccWindowBehind').mockResolvedValue({ ok: false, dcc: 'demo' });
  vi.spyOn(cuemeshClient, 'sendDccViewportInput').mockResolvedValue({ ok: false, dcc: 'demo' });
  useWorkbenchStore.setState({
    instances: [], runningDccWindows: [], threads: [], activeBuddyDispatches: {},
    openDccLiveViewportTab: openSource, showToast: vi.fn(),
  });
});

afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  useWorkbenchStore.setState(initial, true);
  observers.clear();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function select(pid = 701) {
  const tab: RightTab = { id: 'viewport', kind: 'dcc-viewport', dccApp: 'demo', dccPid: pid, title: 'Demo', fav: '', favBg: '' };
  const surface = createElement(DccLiveViewportSurface, { tab });
  await act(async () => {
    if (view) view.update(surface);
    else view = create(surface, {
      createNodeMock: ({ props }) => {
        if (props.onWheel) return { focus: vi.fn(), getBoundingClientRect: () => stageBox };
        if (props['data-testid'] === 'dcc-live-viewport-img') {
          return { naturalWidth: 1600, naturalHeight: 900, getBoundingClientRect: () => imageBox };
        }
        return null;
      },
    });
  });
}

async function click(id: string) {
  await act(async () => { byId(id).props.onClick(); });
}

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

it('tracks the letterboxed image in stage coordinates and drops clipped or degenerate overlays', async () => {
  await select();
  const bounds = () => view!.root.findByType(ViewportBuddyOverlay).props.contentBounds;
  expect(bounds()).toEqual({ left: 20, top: 51.25, width: 600, height: 337.5 });
  imageBox = { left: 40, top: 0, width: 800, height: 450 };
  resize();
  expect(bounds()).toEqual({ left: 0, top: 0, width: 640, height: 410 });
  imageBox.left = 750;
  resize();
  expect(bounds()).toBeNull();
  imageBox = { left: 120, top: 40, width: 16, height: 16 };
  resize();
  expect(bounds()).toBeNull();
  expect(observers.size).toBe(1);
  act(() => view!.unmount());
  view = undefined;
  expect(observers.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

it('deduplicates discovery, pins the selected PID and ignores a late native stream from the old tab target', async () => {
  const gui = instance(701);
  useWorkbenchStore.setState({
    instances: [gui, { ...gui }, instance(702)],
    runningDccWindows: [{ dccApp: 'demo', pid: 701, title: 'Already registered', iconic: false }],
  });
  let resolveOld!: (url: string) => void;
  const old = new Promise<string>(resolve => { resolveOld = resolve; });
  vi.mocked(commands.getDccViewportStreamUrlNative).mockImplementation(async (_, pid) => pid === 701 ? old : stream);
  await select();
  const picker = () => byId('viewport-source-select');
  const choices = picker().findAllByType('option');
  expect(choices.map(choice => choice.children.join(''))).toEqual(['Demo #701', 'Demo #702']);
  const [original, peer] = choices.map(choice => choice.props.value);
  expect(picker().props.value).toBe(original);
  act(() => picker().props.onChange({ target: { value: peer } }));
  expect(openSource).toHaveBeenCalledExactlyOnceWith('demo', 'Demo #702', 702);
  await select(702);
  expect(picker().props.value).toBe(peer);
  expect(image().props.src).toBe(stream);
  await act(async () => resolveOld(second));
  expect(image().props.src).toBe(stream);
  expect(capture()).toHaveBeenLastCalledWith('demo', 702, 1080);
  expect(cuemeshClient.wakeDccWindowBehind).not.toHaveBeenCalled();
});

it('keeps a worker capture-free and offers only its actual parent GUI', async () => {
  const worker = instance(703, 702);
  useWorkbenchStore.setState({ instances: [instance(701), instance(702), worker] });
  await select(703);
  await advance(5000);
  const workerTile = () => byId('viewport-headless-telemetry');
  expect(capture()).not.toHaveBeenCalled();
  expect(commands.getDccViewportStreamUrlNative).not.toHaveBeenCalled();
  act(() => workerTile().findByType('button').props.onClick());
  expect(openSource).toHaveBeenCalledExactlyOnceWith('demo', 'Demo #702', 702);
  act(() => { useWorkbenchStore.setState({ instances: [instance(701), worker] }); });
  expect(workerTile().findAllByType('button')).toHaveLength(0);
  expect(capture()).not.toHaveBeenCalled();
});

it('uses slow probes for a healthy stream, falls back to stills and suspends polling on pause', async () => {
  vi.mocked(cuemeshClient.getDccLiveStreamUrl).mockReturnValue(stream);
  await select();
  expect(image().props.src).toBe(stream);
  await act(async () => image().props.onLoad());
  capture().mockClear();
  await advance(3999);
  expect(capture()).not.toHaveBeenCalled();
  await advance(1);
  expect(capture()).toHaveBeenCalledOnce();
  await act(async () => image().props.onError());
  expect(image().props.src).toBe(first);
  capture().mockResolvedValue(frame(701, second));
  await advance(33);
  expect(image().props.src).toBe(second);
  await click('viewport-live-pill');
  capture().mockClear();
  await advance(8000);
  expect(capture()).not.toHaveBeenCalled();
  expect(image().props.src).toBe(second);
  await click('viewport-live-pill');
  expect(image().props.src).toBe(stream);
  expect(capture()).toHaveBeenCalledOnce();
});

it('reflows the automatic monitor wall on resize and retires an emptied slot before refocusing its peer', async () => {
  useWorkbenchStore.setState({ instances: [instance(701), instance(702)] });
  await select();
  await click('viewport-layout-trigger');
  await click('viewport-layout-auto');
  const grid = () => byId('viewport-multigrid-2');
  const slot = (index: number) => byId('viewport-grid-tile-' + index).findByType('select');
  expect(grid().props.style.gridTemplateColumns).toBe('repeat(2, minmax(0, 1fr))');
  await advance(40);
  expect(capture()).toHaveBeenCalledWith('demo', 702, 960);
  const selectedPeer = slot(1).props.value;
  expect(selectedPeer).toBeTruthy();
  stageBox = { ...stageBox, width: 320, height: 780 };
  resize();
  expect(grid().props.style.gridTemplateColumns).toBe('repeat(1, minmax(0, 1fr))');
  expect(grid().props.style.gridTemplateRows).toBe('repeat(2, minmax(0, 1fr))');
  expect(slot(1).props.value).toBe(selectedPeer);
  act(() => slot(0).props.onChange({ target: { value: '' } }));
  expect(slot(0).props.value).toBe('');
  expect(byId('viewport-grid-tile-0').findAllByType('img')).toHaveLength(0);
  capture().mockClear();
  await advance(100);
  expect(capture()).toHaveBeenCalled();
  expect(capture().mock.calls.every(([, pid, width]) => pid === 702 && width === 960)).toBe(true);
  await click('viewport-tile-focus-1');
  expect(openSource).toHaveBeenCalledWith('demo', expect.any(String), 702);
  expect(view!.root.findAllByProps({ 'data-testid': 'viewport-multigrid-2' })).toHaveLength(0);
  await select(702);
  expect(capture()).toHaveBeenLastCalledWith('demo', 702, 1080);
});

it('pans only a zoomed preview, resets the offset at fit and never forwards local input to the host', async () => {
  await select();
  const currentTarget = {
    setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn(),
  };
  const down = { currentTarget, button: 0, clientX: 130, clientY: 90, pointerId: 7, preventDefault: vi.fn() };
  const wheel = { deltaY: -100, preventDefault: vi.fn() };
  const transform = () => image().parent!.props.style.transform;
  act(() => stage().props.onPointerDown(down));
  expect(currentTarget.setPointerCapture).not.toHaveBeenCalled();
  act(() => stage().props.onWheel(wheel));
  expect(wheel.preventDefault).toHaveBeenCalledOnce();
  expect(byId('viewport-zoom-readout').children.join('')).toBe('114%');
  act(() => stage().props.onPointerDown(down));
  expect(currentTarget.setPointerCapture).toHaveBeenCalledWith(7);
  act(() => stage().props.onPointerMove({ clientX: 165, clientY: 80 }));
  expect(transform()).toContain('translate3d(35px, -10px, 0)');
  act(() => stage().props.onPointerUp(down));
  expect(currentTarget.releasePointerCapture).toHaveBeenCalledWith(7);
  act(() => stage().props.onPointerMove({ clientX: 180, clientY: 120 }));
  expect(transform()).toContain('translate3d(35px, -10px, 0)');
  act(() => stage().props.onWheel({ ...wheel, deltaY: 100 }));
  expect(transform()).toBe('translate3d(0px, 0px, 0) scale(1)');
  await click('viewport-zoom-in-btn');
  expect(byId('viewport-zoom-readout').children.join('')).toBe('125%');
  await click('viewport-zoom-out-btn');
  expect(byId('viewport-zoom-readout').children.join('')).toBe('100%');
  act(() => stage().props.onKeyDown({ key: 'a' }));
  expect(cuemeshClient.sendDccViewportInput).not.toHaveBeenCalled();
});
