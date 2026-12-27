import {
  CueMeshLiveError,
  withLiveDeadline,
  type CueMeshLiveEvent,
  type CueMeshLiveOptionsReceipt,
} from '../api/liveCallClient';
import type { LiveDccTarget } from '@dcc-mcp/live-call/types';
import type { LiveAcpModel } from './liveAcpModel';

export interface LiveCallRunOptionsSync {
  /** With no model this attaches a read-only observer. Only a local selection carries both. */
  execution?: LiveAcpModel | null;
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
  let execution: LiveAcpModel | undefined;
  let endpointRevision: number | undefined;
  let executionRead: symbol | undefined;
  let liveModel: string | null | undefined;

  // An options receipt describes the live service. ACP can still be executing a different model.
  async function confirmExecution(scope: LiveAcpModel, feedback: ModelFeedback | null = null) {
    const token = Symbol();
    executionRead = token;
    let model: string | undefined;
    try {
      model = await withLiveDeadline(scope.read(), optionTimeout, deps.signal);
    } catch (cause) {
      feedback ??= failureFeedback(cause);
    }
    if (!deps.current() || token !== executionRead || execution !== scope) return;
    executionRead = undefined;
    if (!scope.current() || !model) {
      deps.publish({ ...clearPending, modelFeedback: feedback ?? 'unconfirmed' });
      return;
    }
    const state = deps.state();
    const label = model === state.pendingModel ? state.pendingModelLabel
      : model === state.activeModel ? state.activeModelLabel : null;
    deps.publish({
      ...clearPending, activeModel: model, activeModelLabel: label || model,
      modelFeedback: feedback ?? (model === liveModel ? null : 'unconfirmed'),
    });
  }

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
    const previous = liveModel === undefined ? current.activeModel : liveModel;
    if (execution && lastSeq > 0 && receipt.lastSeq === lastSeq && model !== previous) return false;
    if (receipt.revision !== undefined) {
      if (!validCounter(receipt.revision) || (revision !== undefined &&
          (receipt.revision < revision || (receipt.revision === revision && model !== previous)))) return false;
      revision = receipt.revision;
    } else if (revision !== undefined && previous !== model) {
      return false;
    }
    lastSeq = receipt.lastSeq ?? lastSeq;
    confirmations++;
    readGeneration++;
    liveModel = model;
    const extra = {
      ...(receipt.effort !== undefined && { activeEffort: receipt.effort }),
      ...(receipt.permissionMode !== undefined && { activePermissionMode: receipt.permissionMode }),
    };
    if (execution) {
      deps.publish(extra);
      if (!writing || executionRead) void confirmExecution(execution);
      return true;
    }
    const matches = matchesSelection(current.pendingModel, model);
    let modelLabel = model;
    if (model === current.activeModel) modelLabel = current.activeModelLabel;
    else if (model === current.pendingModel) modelLabel = current.pendingModelLabel;
    else if (model === requested?.model) modelLabel = requested.modelLabel ?? model;
    deps.publish({
      activeModel: model,
      activeModelLabel: modelLabel || model,
      ...extra,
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

  async function writeExecution(scope: LiveAcpModel, changes: LiveCallRunOptionsSync) {
    const { model, effort, permissionMode } = changes;
    const previous = deps.state().activeModel;
    const initial = liveModel;
    const current = () => deps.current() && execution === scope && scope.current() && !queued?.model;
    const wait = <T>(operation: Promise<T>) => withLiveDeadline(operation, optionTimeout, deps.signal);

    // Both reads use the admitted dial's original endpoint and account. A stale GET
    // cannot grant permission to write after another client selected a different model.
    async function readLive() {
      const before = confirmations;
      const snapshot = await wait(deps.read());
      return current() && snapshot?.agentId === scope.agentId &&
        sameLiveTarget(deps.target, snapshot.dccTarget) &&
        (before === confirmations || liveModel === snapshot.model) && accept(snapshot);
    }

    let feedback: ModelFeedback | null = 'unconfirmed';
    try {
      if (!model || !current() || !(await readLive())) return;
      const baseline = await wait(scope.read(model));
      if (!current() || (baseline !== model && (changes.execution !== scope || baseline !== previous)) ||
          (liveModel !== initial && liveModel !== model)) return;
      const before = confirmations;
      try {
        const ack = await wait(deps.patch({ model, effort, permissionMode }));
        if (!current()) return;
        if (before === confirmations || ack?.revision !== undefined) {
          if (!accept(ack, changes) || liveModel !== model) return;
        }
      } catch (cause) {
        if (!current() || deps.terminal(cause)) return;
        feedback = failureFeedback(cause);
        if (feedback !== 'unconfirmed') return;
        deps.publish({ modelFeedback: 'checking' });
      }
      if (!current() || (before !== confirmations && liveModel !== model) ||
          !(await readLive()) || liveModel !== model) return;
      feedback = null;
      if (baseline === model) return;
      const observed = confirmations;
      const effective = await wait(scope.read(model));
      if (!current() || effective === model) return;
      if (effective !== baseline || liveModel !== model || observed !== confirmations) {
        feedback = 'unconfirmed';
        return;
      }
      // Only an explicit local choice can change ACP. Never replay or roll back a PUT.
      await wait(scope.select(model));
    } catch (cause) {
      if (!deps.current() || deps.terminal(cause)) return;
      feedback = failureFeedback(cause);
    } finally {
      if (deps.current() && execution === scope && !queued?.model) {
        await confirmExecution(scope, feedback);
      }
    }
  }

  async function write(changes: LiveCallRunOptionsSync) {
    if (changes.execution && changes.execution !== execution) return;
    if (execution && changes.model) return writeExecution(execution, changes);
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
    if (deps.current() && !queued) {
      if (execution && liveModel !== deps.state().activeModel) await confirmExecution(execution, feedback);
      else deps.publish({ ...clearPending, modelFeedback: feedback });
    }
  }

  async function sync(options: LiveCallRunOptionsSync) {
    if (!deps.current() || options.sessionId !== deps.sessionId) return;
    const scope = options.execution;
    if (scope === null) {
      execution = undefined;
      executionRead = undefined;
      deps.publish({ ...clearPending, modelFeedback: null });
      return;
    }
    if (scope) {
      if (scope.sessionId !== deps.sessionId || scope.agentId !== deps.agentId || !scope.current()) return;
      endpointRevision ??= scope.revision;
      if (scope.revision !== endpointRevision) {
        deps.publish({ ...clearPending, modelFeedback: 'unconfirmed' });
        return;
      }
      if (liveModel === undefined) liveModel = deps.state().activeModel;
      if (!options.model) {
        const first = !execution;
        execution = scope;
        deps.publish({
          ...(first && { activeModel: scope.initialModel, activeModelLabel: scope.initialModel }),
          modelFeedback: 'checking',
        });
        await confirmExecution(scope);
        return;
      }
    }
    const { activeModel, pendingModel, activeEffort, activePermissionMode } = deps.state();
    const model = options.model?.trim();
    const changes: LiveCallRunOptionsSync = {};
    if (model && model !== (pendingModel ?? activeModel)) {
      changes.model = model;
      if (scope) {
        execution = scope;
        changes.execution = scope;
      }
      changes.modelLabel = options.modelLabel?.trim() || model;
    }
    if (options.effort && options.effort !== activeEffort) changes.effort = options.effort;
    if (options.permissionMode && options.permissionMode !== activePermissionMode) changes.permissionMode = options.permissionMode;
    if (!Object.keys(changes).length) return;
    readGeneration++;
    executionRead = undefined;
    if (changes.model && queued) delete queued.execution;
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
