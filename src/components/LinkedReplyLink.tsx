import { useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { cuemeshClient } from '../api/cuemeshClient';
import { matchesLinkedRun } from '../lib/dccRunTarget';
import { currentLinkedDcc, linkedDcc, type LinkedDcc } from '../platform/linkedDcc';
import { currentLinkedInput, requiresLinkedInput, useLinkedInput, type LinkedInput } from '../platform/linkedInput';
import { resolveWorkbenchHost, useWorkbenchStore, type WorkbenchState } from '../stores/useWorkbenchStore';
import type { ChatTurn } from '../types/workbench';
import type { ReplyTarget } from './linkedReplyTargets';
import type { ReplyEvidence } from './remarkLinkedReply';

export function embeddedReader() {
  return requiresLinkedInput() || resolveWorkbenchHost().isEmbeddedDcc;
}

export interface LinkedReply extends ReplyEvidence {
  input: LinkedInput;
  current: () => boolean;
}

function activeScene(state: WorkbenchState, panel: LinkedDcc, turn: ChatTurn, sessionId: string) {
  if (!state.cuemeshOnline || state.liveRosterRevision !== cuemeshClient.getConnectionRevision() ||
      !sessionId || turn.source !== panel.app ||
      turn.streaming || turn.interrupted || turn.errorText || turn.reconnecting || turn.quotedText ||
      turn.threadRefs?.length || turn.feedRefs?.length ||
      turn.userText.includes('[跨端会话摘要') || turn.replyMarkdown.includes('[跨端会话摘要') ||
      (turn.dccRun && !matchesLinkedRun(panel, turn.dccRun)) ||
      (turn.replySource?.event?.session_id && turn.replySource.event.session_id !== sessionId)) return;
  const owner = turn.inputOwner;
  if (owner && (owner.sessionId !== sessionId || owner.agentId !== turn.agentId ||
      owner.connection !== cuemeshClient.getConnectionRevision())) return;
  const thread = state.threads.find(item => item.id === state.activeThreadId);
  if (!thread || thread.cuemeshSessionId !== sessionId || thread.agentId !== turn.agentId ||
      (thread.importSource && thread.importSource !== panel.app) || thread.sourceChannel ||
      thread.forkedFrom || thread.dispatchedFromThreadId) return;
  const instances = state.instances.filter(row => row.id === panel.id);
  const row = instances[0];
  if (instances.length !== 1 || !row.online || row.source !== 'linked-desktop' || row.instanceType !== 'gui' ||
      row.dccApp !== panel.app || row.hostPid !== panel.pid) return;
  const target = turn.dccRun?.target;
  if (target?.kind === 'instance' && target.binding.launchId && target.binding.launchId !== row.launchId) return;
  return row.scene;
}

/** Opt-in is restricted to the main assistant turn. Other Markdown readers are unscoped. */
export function useLinkedReply(turn: ChatTurn, sessionId: string): LinkedReply | undefined {
  const input = useLinkedInput();
  const panel = useMemo(() => input?.capabilities.links?.length ? linkedDcc() : undefined, [input]);
  const liveScene = useWorkbenchStore(state => panel ? activeScene(state, panel, turn, sessionId) : undefined);
  return useMemo(() => {
    if (!panel || !input || liveScene === undefined || !currentLinkedDcc(panel, cuemeshClient.getBaseUrl())) return;
    return {
      input, panel, liveScene, recordedRun: !!turn.dccRun,
      current() {
        const state = useWorkbenchStore.getState();
        return input === currentLinkedInput() && currentLinkedDcc(panel, cuemeshClient.getBaseUrl()) &&
          activeScene(state, panel, turn, sessionId) === liveScene &&
          state.threads.some(thread => thread.id === state.activeThreadId && thread.turns.includes(turn));
      },
    };
  }, [input, panel, turn, sessionId, liveScene]);
}

const copy = {
  zh: {
    revealFile: ['在文件资源管理器中定位', '正在定位', '已定位文件', '未确认文件位置'],
    selectObject: ['在 Maya 中选中', '正在选择', '已选中', '未确认选中，请检查场景和对象'],
    busy: '请先结束听写',
  },
  en: {
    revealFile: ['Show in File Explorer', 'Locating…', 'File revealed', 'File location unconfirmed'],
    selectObject: ['Select in Maya', 'Selecting…', 'Selected', 'Selection unconfirmed. Check the scene and object.'],
    busy: 'Finish dictation first',
  },
  ja: {
    revealFile: ['エクスプローラーで表示', '検索中', 'ファイルを表示しました', 'ファイルの場所を確認できません'],
    selectObject: ['Maya で選択', '選択中', '選択しました', 'シーンとオブジェクトを確認してください'],
    busy: '先に音声入力を終了してください',
  },
};

export function LinkedReplyLink({ reply, target, children }: {
  reply: LinkedReply;
  target: ReplyTarget;
  children: ReactNode;
}) {
  const { i18n } = useTranslation();
  const locale = i18n.language?.split('-')[0];
  const labels = copy[locale === 'zh' || locale === 'ja' ? locale : 'en'];
  const [verb, pending, success, failure] = labels[target.action];
  const title = verb + ' · ' + (target.action === 'revealFile' ? target.path : target.object + ' · ' + target.scene);
  const [status, setStatus] = useState('');
  const inFlight = useRef(false);
  if (!reply.input.capabilities.links?.includes(target.action)) return <>{children}</>;

  async function activate(event: MouseEvent<HTMLButtonElement>) {
    if (!event?.nativeEvent?.isTrusted || event.nativeEvent.view !== window || event.button !== 0 ||
        event.detail > 1 || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey ||
        event.shiftKey || inFlight.current) return;
    event.preventDefault();
    event.stopPropagation();
    if (!reply.current()) return setStatus(failure);
    if (useWorkbenchStore.getState().voiceListening) return setStatus(labels.busy);
    inFlight.current = true;
    setStatus(pending);
    try {
      // Spend the current trusted click synchronously. The port rejects busy,
      // revoked or unconfirmed operations and owns the exact native receipt.
      if (target.action === 'revealFile') await reply.input.revealFile(target.path);
      else await reply.input.selectObject(target.scene, target.object);
      setStatus(reply.current() ? success : failure);
    } catch {
      setStatus(failure);
    } finally {
      inFlight.current = false;
    }
  }

  return <>
    <button type="button" title={title} aria-label={title} aria-busy={inFlight.current}
      onClick={activate} onKeyDown={event => {
        if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
      }}
      className="max-w-full min-w-0 whitespace-normal text-left align-baseline text-[var(--dcc-link)] underline underline-offset-2 [overflow-wrap:anywhere] hover:decoration-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--dc-focus,var(--dcc-link))]">
      {children}
    </button>
    <span role="status" className="text-[12px] leading-4 [overflow-wrap:anywhere]"
      style={{ color: status === success ? 'var(--dcc-connected)' : status === pending ? 'var(--dcc-secondary)' : 'var(--dcc-danger)' }}>
      {status && ' · ' + status}
    </span>
  </>;
}
