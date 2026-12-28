import { cuemeshClient } from '../../api/cuemeshClient';
import { isIncompatibleModelBackendPair, resolveExecutionBackend } from '../../lib/modelCompatibility';
import { resolveDispatchCatalog } from '../../lib/runOptions';
import { liveAcpModel, type LiveAcpModel } from '../../stores/liveAcpModel';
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
  const runtime = chat.cuemeshRuntimes.find(item => item.agent_id === agentId);
  const protocol = runtime?.entrypoints?.acp?.protocol;
  const implicitAcp = catalog.source === 'acp_options' && (protocol
    ? !['codex-app-server', 'claude-cli'].includes(protocol)
    : backend !== 'codex' && backend !== 'claude-code');
  return { agentId, sessionId, profile, backend, current, implicitAcp };
}

/** Both dial buttons resolve the confirmed catalog after draft materialization. */
export function liveChatOptions(sessionId: string | null) {
  const chat = useWorkbenchStore.getState();
  const scope = conversation(chat);
  const catalog = scope.current && scope.sessionId === sessionId
    ? resolveDispatchCatalog(chat.modelCatalog, scope.profile?.model) : null;
  // Managed ACP already has a picker. Sending it as a per-turn override can reject the entire dial.
  if (scope.implicitAcp) return { sessionId, permissionMode: chat.permissionMode, model: null, effort: null };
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

function acpSession(chat: Chat, call: Call, scope: ReturnType<typeof conversation>) {
  const catalog = chat.modelCatalog;
  if (catalog.source !== 'acp_options' || !scope.current || !matches(call, scope) ||
      !call.activeAgentId || !catalog.modelConfigId || !scope.sessionId) return;
  const { activeThreadId } = chat;
  const { audioStream, activeAgentId } = call;
  return liveAcpModel({
    sessionId: scope.sessionId, agentId: call.activeAgentId, configId: catalog.modelConfigId,
    initialModel: catalog.currentModel,
    selected: () => {
      const next = useWorkbenchStore.getState();
      const active = useLiveCallStore.getState();
      const owner = conversation(next);
      return next.activeThreadId === activeThreadId && active.audioStream === audioStream &&
        owner.sessionId === scope.sessionId && owner.agentId === scope.agentId &&
        owner.backend === scope.backend && owner.current && matches(active, owner) &&
        active.activeAgentId === activeAgentId && !next.runtimeChangePending && !next.pendingModelWrite &&
        next.modelCatalog.source === 'acp_options' && next.modelCatalog.models === catalog.models &&
        next.modelCatalog.modelConfigId === catalog.modelConfigId;
    },
  });
}

export function liveCallControls(chat: Chat, call: Call) {
  const scope = conversation(chat);
  const ownsChat = matches(call, scope);
  const execution = acpSession(chat, call, scope);
  // A named call model is authoritative even before runtime discovery finishes.
  const inheritsPicker = ownsChat && scope.implicitAcp && call.liveModelRevision != null && !call.activeModel;
  const connected = call.phase === 'live' || call.phase === 'thinking';
  const choices = ownsChat && scope.current ? chat.modelCatalog.models.map(item => ({
    ...item, disabled: isIncompatibleModelBackendPair(item.value, scope.backend),
  })) : [];
  let modelUnavailable: 'conversation' | 'busy' | 'unavailable' | null = null;
  if (!ownsChat) modelUnavailable = 'conversation';
  else if (!connected || chat.runtimeChangePending || chat.pendingModelWrite) modelUnavailable = 'busy';
  else if (inheritsPicker || !choices.some(choice => !choice.disabled) ||
      (chat.modelCatalog.source === 'acp_options' && !execution?.current())) modelUnavailable = 'unavailable';
  const modelValue = call.activeModel ?? (inheritsPicker && scope.current ? chat.modelCatalog.currentModel : 'default');
  const brainModelLabel = choices.find(choice => choice.value === modelValue)?.label ||
    call.activeModelLabel || call.activeModel;
  const retryElsewhere = !!call.retrySessionId && call.retrySessionId !== scope.sessionId;
  const onSelectModel = (value: string) => {
    const choice = choices.find(item => item.value === value);
    if (modelUnavailable || !choice || choice.disabled || call.pendingModel) return;
    if (execution && (!execution.current() || useLiveCallStore.getState().pendingModel)) return;
    void call.syncRunOptions({
      sessionId: call.activeSessionId, model: value, modelLabel: choice.label,
      ...(execution && { execution }),
    });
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
  let attached: LiveAcpModel | undefined;
  let projection: {
    threadId: Chat['activeThreadId'];
    original: Chat['modelCatalog'];
    applied: Chat['modelCatalog'];
  } | undefined;

  function restore() {
    const previous = projection;
    projection = undefined;
    // Never restore over a catalog installed by navigation, rediscovery or another writer.
    const chat = useWorkbenchStore.getState();
    if (previous && chat.activeThreadId === previous.threadId && chat.modelCatalog === previous.applied) {
      useWorkbenchStore.setState({ modelCatalog: previous.original });
    }
  }

  function project() {
    const call = useLiveCallStore.getState();
    const chat = useWorkbenchStore.getState();
    if (!call.activeSessionId || chat.pendingModelWrite || chat.runtimeChangePending) return;
    const scope = conversation(chat);
    const catalog = chat.modelCatalog;
    if (!scope.current || !matches(call, scope)) return;
    // A revisioned call owns its selection. The saved picker is only a legacy authority.
    if (catalog.source === 'acp_options' && call.liveModelRevision == null) {
      if (!attached?.current()) {
        attached = acpSession(chat, call, scope);
        if (attached?.current()) void call.syncRunOptions({ sessionId: scope.sessionId, execution: attached });
        return;
      }
    } else if (attached && catalog.source === 'run_options') {
      attached = undefined;
      void call.syncRunOptions({ sessionId: scope.sessionId, execution: null });
    }
    if (!call.activeModel || catalog.currentModel === call.activeModel ||
        !catalog.models.some(item => item.value === call.activeModel) ||
        isIncompatibleModelBackendPair(call.activeModel, scope.backend)) return;
    const next = { ...catalog, currentModel: call.activeModel };
    if (call.liveModelRevision != null) {
      const original = projection?.applied === catalog ? projection.original : catalog;
      projection = { threadId: chat.activeThreadId, original, applied: next };
    } else if (!call.modelFeedback) {
      cuemeshClient.rememberModelSelection(next, scope.agentId, scope.sessionId);
    }
    useWorkbenchStore.setState({ modelCatalog: next });
  }

  const stopCall = useLiveCallStore.subscribe((next, previous) => {
    if (next.activeSessionId !== previous.activeSessionId || next.activeAgentId !== previous.activeAgentId) {
      attached = undefined;
      restore();
    }
    if (next.liveModelRevision !== previous.liveModelRevision || next.activeModel !== previous.activeModel ||
        next.activeSessionId !== previous.activeSessionId ||
        next.pendingModel !== previous.pendingModel || next.modelFeedback !== previous.modelFeedback) project();
  });
  const stopChat = useWorkbenchStore.subscribe((chat, previous) => {
    const call = useLiveCallStore.getState();
    if (chat.activeThreadId !== previous.activeThreadId) attached = undefined;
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
    const modelChanged = call.liveModelRevision == null && catalog.currentModel !== before.currentModel &&
      catalog.currentModel !== call.activeModel;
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
  return () => { stopChat(); stopCall(); restore(); };
}
