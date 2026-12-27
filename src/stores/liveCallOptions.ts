import {
  CueMeshLiveError,
  withLiveDeadline,
  type CueMeshLiveEvent,
  type CueMeshLiveOptionsReceipt,
} from '../api/liveCallClient';
import type { LiveDccTarget } from '@dcc-mcp/live-call/types';

export interface LiveCallRunOptionsSync {
  sessionId?: string | null;
  model?: string | null;
  modelLabel?: string | null;
  effort?: string | null;
  permissionMode?: string | null;
}

export type ModelFeedback = 'checking' | 'rejected' | 'denied' | 'unconfirmed' | 'unsupported';

export interface LiveOptionState {
  activeModel: string | null;
  activeModelLabel: string | null;
  activeEffort: string | null;
  activePermissionMode: string | null;
  pendingModel: string | null;
  pendingModelLabel: string | null;
  modelFeedback: ModelFeedback | null;
}

export const emptyLiveOptions: LiveOptionState = {
  activeModel: null,
  activeModelLabel: null,
  activeEffort: null,
  activePermissionMode: null,
  pendingModel: null,
  pendingModelLabel: null,
  modelFeedback: null,
};

interface OptionSyncDeps {
  callId: string;
  sessionId: string;
  agentId?: string;
  target?: LiveDccTarget;
  signal: AbortSignal;
  current: () => boolean;
  state: () => LiveOptionState;
  publish: (state: Partial<LiveOptionState>) => void;
  patch: (params: LiveCallRunOptionsSync) => Promise<CueMeshLiveOptionsReceipt | null>;
  read: () => Promise<CueMeshLiveOptionsReceipt>;
  terminal: (cause: unknown) => boolean;
}

export function sameLiveTarget(expected?: LiveDccTarget | null, actual?: unknown) {
  if (expected === undefined || expected === null) return actual === undefined || actual === null;
  return typeof actual === 'object' && actual !== null &&
    'app' in actual && actual.app === expected.app &&
    'instanceId' in actual && actual.instanceId === expected.instanceId &&
    'pid' in actual && actual.pid === expected.pid;
}

function failureFeedback(cause: unknown): ModelFeedback {
  const status = cause instanceof CueMeshLiveError ? cause.status : 0;
  if (status === 401 || status === 403) return 'denied';
  if (status === 404 || status === 405 || status === 501) return 'unsupported';
  if (!status || status === 408 || status === 504) return 'unconfirmed';
  return 'rejected';
}

function matchesSelection(model: string | null | undefined, effective: string | null | undefined) {
  return !model || model === 'default' || model === effective;
}

const optionTimeout = 8000;
const clearPending = { pendingModel: null, pendingModelLabel: null };
const validCounter = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/**
 * One writer per admitted conversation. SSE can arrive before a PATCH returns.
 * The pinned server exposes an event sequence and GET lastSeq. Newer servers
 * can additionally attach a call-scoped option revision.
 */
export function createLiveOptionSync(deps: OptionSyncDeps, initialRevision?: number) {
  let revision = initialRevision;
  let lastSeq = 0;
  let confirmations = 0;
  let readGeneration = 0;
  let writing = false;
  let queued: LiveCallRunOptionsSync | undefined;

  function accept(receipt: CueMeshLiveOptionsReceipt | null, requested?: LiveCallRunOptionsSync) {
    if (!deps.current() || !receipt || receipt.callId !== deps.callId || receipt.sessionId !== deps.sessionId ||
        (deps.agentId && receipt.agentId !== undefined && receipt.agentId !== deps.agentId) ||
        (receipt.dccTarget !== undefined && !sameLiveTarget(deps.target, receipt.dccTarget)) ||
        (receipt.effort !== undefined && receipt.effort !== null && typeof receipt.effort !== 'string') ||
        (receipt.permissionMode !== undefined && receipt.permissionMode !== null && typeof receipt.permissionMode !== 'string') ||
        (receipt.model !== null && (typeof receipt.model !== 'string' || !receipt.model.trim()))) return false;
    if (receipt.lastSeq !== undefined && (!validCounter(receipt.lastSeq) || receipt.lastSeq < lastSeq)) return false;
    const current = deps.state();
    const model = receipt.model?.trim() || null;
    if (receipt.revision !== undefined) {
      if (!validCounter(receipt.revision) || (revision !== undefined &&
          (receipt.revision < revision || (receipt.revision === revision && model !== current.activeModel)))) return false;
      revision = receipt.revision;
    } else if (revision !== undefined && current.activeModel !== model) {
      return false;
    }
    lastSeq = receipt.lastSeq ?? lastSeq;
    confirmations++;
    readGeneration++;
    const matches = matchesSelection(current.pendingModel, model);
    let modelLabel = model;
    if (model === current.activeModel) modelLabel = current.activeModelLabel;
    else if (model === current.pendingModel) modelLabel = current.pendingModelLabel;
    else if (model === requested?.model) modelLabel = requested.modelLabel ?? model;
    deps.publish({
      activeModel: model,
      activeModelLabel: modelLabel || model,
      ...(receipt.effort !== undefined && { activeEffort: receipt.effort }),
      ...(receipt.permissionMode !== undefined && { activePermissionMode: receipt.permissionMode }),
      ...(matches && { ...clearPending, modelFeedback: null }),
    });
    return true;
  }

  function event({ seq, data }: CueMeshLiveEvent) {
    if (!validCounter(seq) || seq <= lastSeq) return;
    // The subscription belongs to this call. Explicit foreign identities always lose.
    accept({ callId: deps.callId, sessionId: deps.sessionId, ...data, lastSeq: seq });
  }

  async function refresh() {
    const before = ++readGeneration;
    try {
      const snapshot = await withLiveDeadline(deps.read(), optionTimeout, deps.signal);
      if (!deps.current() || before !== readGeneration || !sameLiveTarget(deps.target, snapshot.dccTarget)) return false;
      return accept(snapshot);
    } catch (cause) {
      if (deps.current() && before === readGeneration) deps.terminal(cause);
      return false;
    }
  }

  async function write(changes: LiveCallRunOptionsSync) {
    const before = confirmations;
    let feedback: ModelFeedback | null = null;
    try {
      const ack = await withLiveDeadline(deps.patch(changes), optionTimeout, deps.signal);
      if (!deps.current()) return;
      // A later sequenced event outranks an unordered HTTP acknowledgement.
      if (before !== confirmations && ack?.revision === undefined) {
        if (changes.model && deps.state().pendingModel) feedback = 'unconfirmed';
      } else if (!matchesSelection(changes.model, ack?.model) || !accept(ack, changes)) {
        // A 200 without the requested effective model is not a confirmation.
        feedback = 'unconfirmed';
      }
    } catch (cause) {
      if (!deps.current() || deps.terminal(cause)) return;
      if (before !== confirmations && !deps.state().pendingModel) return;
      feedback = failureFeedback(cause);
    }

    if (feedback === 'unconfirmed' && !queued) {
      deps.publish({ modelFeedback: 'checking' });
      const confirmed = await refresh();
      if (!deps.current()) return;
      if (confirmed || (before !== confirmations && !deps.state().pendingModel)) {
        feedback = matchesSelection(changes.model, deps.state().activeModel) ? null : 'rejected';
      }
    }
    if (deps.current() && !queued) deps.publish({ ...clearPending, modelFeedback: feedback });
  }

  async function sync(options: LiveCallRunOptionsSync) {
    if (!deps.current() || options.sessionId !== deps.sessionId) return;
    const { activeModel, pendingModel, activeEffort, activePermissionMode } = deps.state();
    const model = options.model?.trim();
    const changes: LiveCallRunOptionsSync = {};
    if (model && model !== (pendingModel ?? activeModel)) {
      changes.model = model;
      changes.modelLabel = options.modelLabel?.trim() || model;
    }
    if (options.effort && options.effort !== activeEffort) changes.effort = options.effort;
    if (options.permissionMode && options.permissionMode !== activePermissionMode) changes.permissionMode = options.permissionMode;
    if (!Object.keys(changes).length) return;
    readGeneration++;
    queued = { ...queued, ...changes };
    deps.publish({
      ...(changes.model && { pendingModel: changes.model, pendingModelLabel: changes.modelLabel }),
      modelFeedback: null,
    });
    if (writing) return;
    writing = true;
    try {
      while (queued && deps.current()) {
        const next = queued;
        queued = undefined;
        await write(next);
      }
    } finally {
      writing = false;
    }
  }

  return { sync, event, refresh };
}
