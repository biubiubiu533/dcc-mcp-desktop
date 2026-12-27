import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';

/** Agent UI owns the open state. Mirror its trigger for native airspace and dismissal. */
export function HeaderPopoverBoundary({ children }: { children: ReactNode }) {
  const container = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useOverlayOcclusion(open);

  useEffect(() => {
    const host = container.current;
    if (!host) return;
    const sync = () => setOpen(!!host.querySelector('button[aria-expanded="true"]'));
    const observer = new MutationObserver(sync);
    observer.observe(host, { attributes: true, attributeFilter: ['aria-expanded'], subtree: true });
    sync();
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const host = container.current;
    if (!host || !open) return;
    const dismiss = (restoreFocus: boolean) => {
      const button = host.querySelector<HTMLButtonElement>('button[aria-expanded="true"]');
      if (!button) return;
      button.click();
      if (restoreFocus) button.focus({ preventScroll: true });
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      dismiss(true);
    };
    const outside = (event: PointerEvent) => {
      if (!event.composedPath().includes(host)) dismiss(false);
    };
    document.addEventListener('keydown', keyboard);
    document.addEventListener('pointerdown', outside, true);
    return () => {
      document.removeEventListener('keydown', keyboard);
      document.removeEventListener('pointerdown', outside, true);
    };
  }, [open]);

  return <div ref={container} className="contents">{children}</div>;
}
