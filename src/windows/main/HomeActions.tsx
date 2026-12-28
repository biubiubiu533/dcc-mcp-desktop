import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Box, ClipboardCheck, ImageOff, ListChecks, ScanSearch } from 'lucide-react';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { useHomePreferences, visibleItems, type HomeItem } from './homePreferences';
import { withSuggestion } from './homeSuggestions';
import { isNewChat } from './useChatLayout';

const shortcutIcons = { reference: Box, inspect: ScanSearch, plan: ListChecks, review: ClipboardCheck };

function WorkflowPreview({ id }: { id: HomeItem }) {
  const [unavailable, setUnavailable] = useState(false);
  return <span className="dcc-workflow-preview" aria-hidden>
    {unavailable ? <ImageOff size={18} /> :
      <img src={`/workflows/${id}.svg`} alt="" width={256} height={112} loading="lazy" decoding="async"
        onError={() => setUnavailable(true)} />}
  </span>;
}

/** Local, first-party prompt templates. Selecting one only edits the current New Chat draft. */
export function HomeActions() {
  const { t } = useTranslation();
  const preferences = useHomePreferences();
  const threadId = useWorkbenchStore(state => state.activeThreadId);
  const shortcuts = visibleItems(preferences.shortcuts);
  const workflows = visibleItems(preferences.gallery);
  function prepare(id: HomeItem) {
    const state = useWorkbenchStore.getState();
    if (state.railView !== 'home' || state.activeThreadId !== threadId || !isNewChat(state)) return;
    const existing = id === 'plan' || id === 'inspect' || id === 'review';
    const prompt = t((existing ? 'homeIdeas.' : 'chatLayout.') + id + 'Draft');
    const draft = withSuggestion(state.composerText, prompt);
    if (draft !== state.composerText) state.setComposerText(draft);
    globalThis.document?.querySelector<HTMLTextAreaElement>('.dcc-chat-pane .dcc-composer-box textarea')
      ?.focus({ preventScroll: true });
  }
  if (!shortcuts.length && !workflows.length) return null;
  return (
    <div className="dcc-home-actions mx-auto flex w-full min-w-0 flex-col gap-4">
      {shortcuts.length > 0 && (
        <section aria-label={t('chatLayout.shortcuts')} className="flex min-w-0 flex-wrap justify-center gap-2">
          {shortcuts.map(id => {
            const Icon = shortcutIcons[id as keyof typeof shortcutIcons];
            return <button key={id} type="button" data-home-shortcut={id} onClick={() => prepare(id)}
              className="inline-flex min-h-8 max-w-full shrink-0 items-center gap-2 whitespace-nowrap rounded-full border border-[var(--dcc-card-border)] px-3 text-xs text-[var(--dcc-secondary)] hover:bg-[var(--dcc-hover)] hover:text-[var(--dcc-text)]">
              <Icon aria-hidden size={14} className="shrink-0" /><span className="min-w-0 truncate">{t('chatLayout.' + id)}</span>
            </button>;
          })}
        </section>
      )}
      {workflows.length > 0 && (
        <section aria-label={t('chatLayout.gallery')} className="dcc-workflow-gallery">
          {workflows.map(id => (
            <button key={id} type="button" data-home-workflow={id} onClick={() => prepare(id)}
              className="min-w-0 rounded-xl border border-[var(--dcc-card-border)] bg-[var(--dcc-card)] text-left hover:border-[var(--dcc-border-strong)]">
              <WorkflowPreview id={id} />
              <span className="block min-w-0 space-y-1 px-3 py-2">
                <span className="block truncate text-sm font-medium">{t('chatLayout.' + id)}</span>
                <span className="block text-xs leading-4 text-[var(--dcc-secondary)]">{t('chatLayout.' + id + 'Output')}</span>
              </span>
            </button>
          ))}
        </section>
      )}
    </div>
  );
}
