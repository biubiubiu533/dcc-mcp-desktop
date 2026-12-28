import { create } from 'zustand';

export const shortcutIds = ['reference', 'inspect', 'plan', 'review'] as const;
export const workflowIds = ['turnaround', 'materials', 'topology'] as const;
export const snowModes = ['off', 'subtle', 'festive'] as const;
export type SnowMode = typeof snowModes[number];
export type HomeGroup = 'shortcuts' | 'gallery';
export type HomeItem = typeof shortcutIds[number] | typeof workflowIds[number];

interface HomeList {
  visible: boolean;
  order: HomeItem[];
  hidden: HomeItem[];
}

export interface HomePreferences {
  shortcuts: HomeList;
  gallery: HomeList;
  snow: SnowMode;
}

const storageKey = 'dcc-buddy.home.v1';
const defaults = (): HomePreferences => ({
  shortcuts: { visible: true, order: [...shortcutIds], hidden: ['review'] },
  gallery: { visible: true, order: [...workflowIds], hidden: [] },
  snow: 'subtle',
});

function readList(value: Partial<HomeList> | undefined, fallback: HomeList): HomeList {
  const valid = (ids: HomeItem[] | undefined, initial: HomeItem[]) =>
    Array.isArray(ids) ? ids.filter(id => fallback.order.includes(id)) : initial;
  return {
    visible: typeof value?.visible === 'boolean' ? value.visible : fallback.visible,
    order: [...new Set([...valid(value?.order, []), ...fallback.order])],
    hidden: [...new Set(valid(value?.hidden, fallback.hidden))],
  };
}

/** Only local presentation choices and known catalog IDs may cross a restart. */
export function readHomePreferences(): HomePreferences {
  const fallback = defaults();
  try {
    if (localStorage.getItem('dcc-buddy.composer.snow') === 'off') fallback.snow = 'off';
    const raw = localStorage.getItem(storageKey);
    if (!raw || raw.length > 4096) return fallback;
    const data: Partial<HomePreferences> = JSON.parse(raw);
    return {
      shortcuts: readList(data.shortcuts, fallback.shortcuts),
      gallery: readList(data.gallery, fallback.gallery),
      snow: snowModes.includes(data.snow) ? data.snow : fallback.snow,
    };
  } catch {
    return fallback;
  }
}

export const useHomePreferences = create<HomePreferences>(() => readHomePreferences());

export function saveHomePreferences(patch: Partial<HomePreferences>) {
  const preferences = { ...useHomePreferences.getState(), ...patch };
  useHomePreferences.setState(preferences);
  try {
    localStorage.setItem(storageKey, JSON.stringify(preferences));
  } catch {
    // In private sessions the settings still apply to this window.
  }
}

export function resetHomePreferences() {
  saveHomePreferences(defaults());
}

export function visibleItems(list: HomeList) {
  return list.visible ? list.order.filter(id => !list.hidden.includes(id)) : [];
}

export function changeHomeItem(
  group: HomeGroup, id: HomeItem, action: 'toggle' | 'earlier' | 'later' | 'pin',
) {
  const list = useHomePreferences.getState()[group];
  const order = [...list.order];
  const index = order.indexOf(id);
  if (index < 0) return;
  if (action === 'toggle') {
    const hidden = list.hidden.includes(id) ? list.hidden.filter(item => item !== id) : [...list.hidden, id];
    saveHomePreferences({ [group]: { ...list, hidden } });
    return;
  }
  const target = action === 'pin' ? 0 : index + (action === 'earlier' ? -1 : 1);
  if (target < 0 || target >= order.length || target === index) return;
  order.splice(index, 1);
  order.splice(target, 0, id);
  saveHomePreferences({ [group]: { ...list, order } });
}
