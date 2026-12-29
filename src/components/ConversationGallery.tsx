import { useId, useState, type ComponentProps } from 'react';
import { ChevronDown, Images } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Picture } from '../vendor/conversation/images';
import { useOverlayOcclusion } from '../lib/useOverlayOcclusion';
import { Gallery, PreviewGuard } from '../vendor/conversation/Gallery';

export function NativePreviewGuard() {
  useOverlayOcclusion(true);
  return null;
}

export function ConversationGallery(props: ComponentProps<typeof Gallery>) {
  return <PreviewGuard.Provider value={NativePreviewGuard}>
    <Gallery {...props} />
  </PreviewGuard.Provider>;
}

export function ImagePreviewGroup({ pictures, source }: {
  pictures: readonly Picture[];
  source: 'viewed' | 'linked' | 'generated';
}) {
  const { t } = useTranslation();
  const id = useId();
  const [open, setOpen] = useState(source !== 'linked');
  if (!pictures.length) return null;
  return <div className="dc-transcript dcc-image-previews">
    <section className="dc-viewed">
      <button type="button" className="dc-record" aria-expanded={open} aria-controls={id}
        onClick={() => setOpen(value => !value)}>
        <Images size={16} aria-hidden />
        <span>{t(source === 'viewed' ? 'chat.viewedImages' : 'chat.previewImages', { count: pictures.length })}</span>
        <ChevronDown size={14} aria-hidden />
      </button>
      <div id={id} hidden={!open} className="dc-viewed-grid" onClickCapture={event => {
        // Let the second mouse click reach Gallery. Keyboard activation, touch,
        // failed-image retry and controls inside the preview stay single-click.
        if (event.detail === 1 && (event.nativeEvent as PointerEvent).pointerType === 'mouse' &&
            (event.target as Element).closest('.dc-thumb[aria-haspopup="dialog"]')) {
          event.stopPropagation();
        }
      }}>
        {open && <ConversationGallery pictures={pictures} viewed />}
      </div>
    </section>
  </div>;
}
