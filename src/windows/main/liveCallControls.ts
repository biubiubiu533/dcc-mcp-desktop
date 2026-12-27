import { cuemeshClient } from '../../api/cuemeshClient';
import { isIncompatibleModelBackendPair, resolveExecutionBackend } from '../../lib/modelCompatibility';
import { resolveDispatchCatalog } from '../../lib/runOptions';
import { useLiveCallStore } from '../../stores/useLiveCallStore';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';

type Chat = ReturnType<typeof useWorkbenchStore.getState>;
type Call = ReturnType<typeof useLiveCallStore.getState>;

function conversation(chat: Chat) {
  const thread = chat.threads.find(item => item.id === chat.activeThreadId);
  const agentId = thread?.agentId || chat.activeAgentId || chat.leadAgentId;
  const sessionId = thread?.cuemeshSessionId;
  const { modelCatalog: catalog } = chat;
  const profile = chat.cuemeshAgents.find(agent => agent.id === agentId);
  const backend = resolveExecutionBackend({
    agentId, runtimes: chat.cuemeshRuntimes,
    catalogBackend: catalog.preferenceScope?.backend, runtimeConfigBackend: chat.runtimeConfig?.backend,
  });
  const current = !!agentId && profile?.can_chat !== false &&
    cuemeshClient.isCurrentModelCatalog(catalog, agentId, sessionId);
  return { agentId, sessionId, profile, backend, current };
}

/** Both dial buttons resolve the confirmed catalog after draft materialization. */
export function liveChatOptions(sessionId: string | null) {
  const chat = useWorkbenchStore.getState();
  const scope = conversation(chat);
  const catalog = scope.current && scope.sessionId === sessionId
    ? resolveDispatchCatalog(chat.modelCatalog, scope.profile?.model) : null;
  if (!catalog || isIncompatibleModelBackendPair(catalog.currentModel, scope.backend)) {
    return { sessionId, permissionMode: chat.permissionMode };
  }
  return {
    sessionId, permissionMode: chat.permissionMode, model: catalog.currentModel,
    modelLabel: catalog.models.find(item => item.value === catalog.currentModel)?.label ?? catalog.currentModel,
    effort: catalog.currentEffort,
  };
}

function matches(call: Call, scope: ReturnType<typeof conversation>) {
  return !!call.activeSessionId && scope.sessionId === call.activeSessionId &&
    (!call.activeAgentId || call.activeAgentId === scope.agentId);
}

export function liveCallControls(chat: Chat, call: Call) {
  const scope = conversation(chat);
  const ownsChat = matches(call, scope);
  const connected = call.phase === 'live' || call.phase === 'thinking';
  const choices = ownsChat && scope.current ? chat.modelCatalog.models.map(item => ({
    ...item, disabled: isIncompatibleModelBackendPair(item.value, scope.backend),
  })) : [];
  let modelUnavailable: 'conversation' | 'busy' | 'unavailable' | null = null;
  if (!ownsChat) modelUnavailable = 'conversation';
  else if (!connected || chat.runtimeChangePending || chat.pendingModelWrite) modelUnavailable = 'busy';
  else if (!choices.some(choice => !choice.disabled)) modelUnavailable = 'unavailable';
  const modelValue = call.activeModel ?? 'default';
  const brainModelLabel = choices.find(choice => choice.value === modelValue)?.label ||
    call.activeModelLabel || call.activeModel;
  const retryElsewhere = !!call.retrySessionId && call.retrySessionId !== scope.sessionId;
  const onSelectModel = (value: string) => {
    const choice = choices.find(item => item.value === value);
    if (modelUnavailable || !choice || choice.disabled || call.pendingModel) return;
    void call.syncRunOptions({ sessionId: call.activeSessionId, model: value, modelLabel: choice.label });
  };
  return {
    ownsChat,
    props: {
      brainModelLabel, modelValue, modelUnavailable, choices, onSelectModel,
      pendingModelLabel: ownsChat ? call.pendingModelLabel : null,
      modelFeedback: ownsChat ? call.modelFeedback : null,
      retryElsewhere,
      retryDisabled: chat.voiceListening,
      onRetry: () => {
        if (retryElsewhere) {
          const thread = chat.threads.find(item => item.cuemeshSessionId === call.retrySessionId);
          chat.setRailView('home');
          void chat.selectThread(thread?.id ?? call.retrySessionId);
          return;
        }
        void call.retryCall(liveChatOptions(call.retrySessionId));
      },
      onDismiss: call.dismissDisconnect,
    },
  };
}

/**
 * Keep the selected chat's dispatch catalog aligned with the confirmed call.
 * A session-local change must not write an agent-wide profile or borrow the
 * model of another conversation when the sidebar changes.
 */
export function bindLiveChatModels() {
  function project() {
    const call = useLiveCallStore.getState();
    const chat = useWorkbenchStore.getState();
    if (!call.activeSessionId || !call.activeModel || chat.pendingModelWrite || chat.runtimeChangePending) return;
    const scope = conversation(chat);
    const catalog = chat.modelCatalog;
    if (!scope.current || !matches(call, scope) || catalog.currentModel === call.activeModel ||
        !catalog.models.some(item => item.value === call.activeModel) ||
        isIncompatibleModelBackendPair(call.activeModel, scope.backend)) return;
    const next = { ...catalog, currentModel: call.activeModel };
    cuemeshClient.rememberModelSelection(next, scope.agentId, scope.sessionId);
    useWorkbenchStore.setState({ modelCatalog: next });
  }

  const stopCall = useLiveCallStore.subscribe((next, previous) => {
    if (next.activeModel !== previous.activeModel || next.activeSessionId !== previous.activeSessionId ||
        next.pendingModel !== previous.pendingModel || next.modelFeedback !== previous.modelFeedback) project();
  });
  const stopChat = useWorkbenchStore.subscribe((chat, previous) => {
    const call = useLiveCallStore.getState();
    if (!call.activeSessionId || (chat.modelCatalog === previous.modelCatalog &&
        chat.permissionMode === previous.permissionMode && chat.activeThreadId === previous.activeThreadId &&
        chat.pendingModelWrite === previous.pendingModelWrite && chat.runtimeChangePending === previous.runtimeChangePending)) return;
    const scope = conversation(chat);
    if (!scope.current || !matches(call, scope)) return;
    const catalog = chat.modelCatalog;
    const before = previous.modelCatalog;
    // Catalog discovery after navigation is a read, not a user selection.
    if (chat.activeThreadId !== previous.activeThreadId || !before.models.length ||
        catalog.models !== before.models || chat.runtimeChangePending) {
      project();
      return;
    }
    const modelChanged = catalog.currentModel !== before.currentModel && catalog.currentModel !== call.activeModel;
    const effortChanged = catalog.currentEffort !== before.currentEffort;
    const permissionChanged = chat.permissionMode !== previous.permissionMode;
    if (modelChanged || effortChanged || permissionChanged) {
      const choice = catalog.models.find(item => item.value === catalog.currentModel);
      void call.syncRunOptions({
        sessionId: scope.sessionId,
        ...(modelChanged && choice && !isIncompatibleModelBackendPair(choice.value, scope.backend) &&
          { model: choice.value, modelLabel: choice.label }),
        ...(effortChanged && { effort: catalog.currentEffort }),
        ...(permissionChanged && { permissionMode: chat.permissionMode }),
      });
    }
    project();
  });
  project();
  return () => { stopChat(); stopCall(); };
}
