import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  getCallableInterfaceActionIds,
  getInterfaceActionById,
  INTERFACE_ACTION_CATALOG,
  INTERFACE_ACTION_CATALOG_VERSION,
  resolveInterfaceActionCatalog,
} from './interfaceActionCatalog';

function extractMainWorkbenchActionCases(): string[] {
  const source = readFileSync(
    resolve(process.cwd(), 'src/windows/main/MainWorkbench.tsx'),
    'utf8',
  );
  const start = source.indexOf('switch (ev.action)');
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf('default:', start);
  expect(end).toBeGreaterThan(start);
  const block = source.slice(start, end);
  const matches = [...block.matchAll(/case\s+'([^']+)'\s*:/g)];
  return matches.map((match) => match[1]);
}

describe('interfaceActionCatalog', () => {
  it('publishes a versioned catalog with unique ids and explicit exclusion reasons', () => {
    expect(INTERFACE_ACTION_CATALOG_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    const ids = INTERFACE_ACTION_CATALOG.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);

    for (const entry of INTERFACE_ACTION_CATALOG) {
      expect(entry.surface).toBeTruthy();
      expect(entry.permission).toBeTruthy();
      expect(entry.returns.trim().length).toBeGreaterThan(0);
      expect(entry.summary.trim().length).toBeGreaterThan(0);
      if (!entry.callable) {
        expect(entry.exclusionReason?.trim().length ?? 0).toBeGreaterThan(0);
      }
      for (const input of entry.inputs) {
        expect(input.name.trim().length).toBeGreaterThan(0);
        expect(input.description.trim().length).toBeGreaterThan(0);
        if (input.type === 'enum') {
          expect(input.enumValues && input.enumValues.length > 0).toBe(true);
        }
      }
    }
  });

  it('stays strictly in sync with MainWorkbench switch(ev.action) handlers (no drift)', () => {
    const handledCases = new Set(extractMainWorkbenchActionCases());
    const catalogIds = new Set(INTERFACE_ACTION_CATALOG.map((entry) => entry.id));

    for (const actionId of handledCases) {
      expect(
        catalogIds.has(actionId),
        `MainWorkbench handles "${actionId}" but it is missing from INTERFACE_ACTION_CATALOG`,
      ).toBe(true);
    }

    for (const callableId of getCallableInterfaceActionIds()) {
      expect(
        handledCases.has(callableId),
        `Catalog exposes callable action "${callableId}" without a MainWorkbench handler`,
      ).toBe(true);
    }
  });

  it('defines typed inputs for appearance and panel collapse actions', () => {
    const setAppearance = getInterfaceActionById('set_appearance');
    expect(setAppearance?.callable).toBe(true);
    expect(setAppearance?.inputs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'theme',
          type: 'enum',
          required: true,
          enumValues: ['light', 'dark', 'system'],
        }),
      ]),
    );

    const collapsePanels = getInterfaceActionById('collapse_side_panels');
    expect(collapsePanels?.callable).toBe(true);
    expect(collapsePanels?.inputs.map((i) => i.name)).toEqual(['left', 'right']);

    const closeTab = getInterfaceActionById('close_tab');
    expect(closeTab?.callable).toBe(false);
    expect(closeTab?.exclusionReason).toMatch(/destructive/i);
  });

  it('computes runtime availability for disconnected clients and unsupported views', () => {
    const offline = resolveInterfaceActionCatalog({
      cuemeshOnline: false,
      isMobile: false,
      supportsRightPane: true,
    });
    const refreshOffline = offline.find((item) => item.id === 'refresh_feed');
    expect(refreshOffline?.currentlyAvailable).toBe(false);
    expect(refreshOffline?.unavailableReason).toBe('client_disconnected');

    const settingsView = resolveInterfaceActionCatalog({
      cuemeshOnline: true,
      isMobile: false,
      supportsRightPane: false,
    });
    const openReport = settingsView.find((item) => item.id === 'open_report');
    expect(openReport?.currentlyAvailable).toBe(false);
    expect(openReport?.unavailableReason).toBe('right_pane_not_supported_in_view');
    const toggleRight = settingsView.find((item) => item.id === 'toggle_right_pane');
    expect(toggleRight?.currentlyAvailable).toBe(true);
  });
});
