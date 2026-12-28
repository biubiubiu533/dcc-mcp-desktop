import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ViewportSources, type ViewportSource } from './ViewportSources';

vi.mock('../DccBrandLogo', () => ({ DccBrandLogo: () => null }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const choices: ViewportSource[] = [416, 417].map(pid => ({
  key: 'demo-' + pid, pid, label: 'Demo #' + pid, dccApp: 'demo', online: true, mcpConnected: true,
}));
let view: ReturnType<typeof create>;
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });
afterEach(() => { act(() => view.unmount()); vi.unstubAllGlobals(); });

it('preserves the exact process on both the compact selector and the full row', () => {
  const onSelect = vi.fn();
  act(() => { view = create(createElement(ViewportSources, { choices, activeKey: choices[1].key, onSelect })); });
  const select = view.root.findByType('select');
  expect(select.props.value).toBe('demo-417');
  expect(select.findAllByType('option').map(option => option.children.join(''))).toEqual(['Demo #416', 'Demo #417']);
  const buttons = view.root.findAllByType('button');
  expect(buttons.map(btn => btn.props['aria-pressed'])).toEqual([false, true]);
  select.props.onChange({ target: { value: 'unknown' } });
  expect(onSelect).not.toHaveBeenCalled();
  select.props.onChange({ target: { value: choices[0].key } });
  buttons[0].props.onClick();
  expect(onSelect.mock.calls).toEqual([['demo', 'Demo #416', 416], ['demo', 'Demo #416', 416]]);
});

it('never switches to a peer when its target is absent', () => {
  const onSelect = vi.fn();
  act(() => { view = create(createElement(ViewportSources, { choices, activeKey: 'gone', onSelect })); });
  expect(view.root.findByType('select').props.value).toBe('');
  act(() => { view.update(createElement(ViewportSources, { choices: [], onSelect })); });
  expect(view.root.findAllByType('select')).toHaveLength(0);
  expect(view.root.findByProps({ 'data-testid': 'viewport-standby-status' }).props.className).toContain('min-w-0');
  expect(onSelect).not.toHaveBeenCalled();
});
