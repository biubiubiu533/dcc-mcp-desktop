import { useLayoutEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

type Layout = 'inline' | 'compact' | 'narrow';

// Include the largest set of send, stop and steer controls. The chat lane
// can be much narrower than the desktop window when both panes are open.
export function composerLayout(width: number): Layout {
  return width < 300 ? 'narrow' : width <= 400 ? 'compact' : 'inline';
}

export function useComposerOverflow() {
  const [host, extra] = useState<HTMLDivElement | null>(null);
  const [slot, setSlot] = useState<{ layout: Layout; host: HTMLDivElement } | null>(null);
  useLayoutEffect(() => {
    const toolbar = host?.closest?.<HTMLElement>('[data-dcc-slot="toolbar"]');
    if (!host || !toolbar) return;
    let last: Layout | undefined;
    const measure = () => {
      const width = toolbar.clientWidth;
      if (!width) return;
      const layout = composerLayout(width);
      if (layout === last) return;
      last = layout;
      setSlot(layout === 'inline' ? null : { layout, host });
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(toolbar);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [host]);

  function place(group: 'model' | 'preferences', controls: ReactNode) {
    if (!slot || slot.host !== host || (group === 'model' && slot.layout !== 'narrow')) return controls;
    return createPortal(controls, slot.host, group);
  }

  return { extra, place };
}
