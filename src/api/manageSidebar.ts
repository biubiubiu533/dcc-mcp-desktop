import { cuemeshClient } from './cuemeshClient';
import { getCueMeshHostStatus } from './workbenchCommands';
import { isLoopbackOriginForPort, usesManagedCueMeshOrigin } from '../platform/platformAdapter';
import { useWorkbenchStore, type WorkbenchState } from '../stores/useWorkbenchStore';
import { activeProject } from '../lib/personalSidebar/activity';
import { failed, SidebarRuntime, type SidebarReceipt } from '../lib/personalSidebar/runtime';

export {
  MANAGE_SIDEBAR_INPUT_SCHEMA, SIDEBAR_OPERATIONS, type ManageSidebarParams, type SidebarManifest,
} from '../lib/personalSidebar/contract';
export type { SidebarReceipt } from '../lib/personalSidebar/runtime';

const runtime = new SidebarRuntime({
  getItem: key => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
}, useWorkbenchStore.getState);

function identity(state: WorkbenchState) {
  const revision = cuemeshClient.getConnectionRevision();
  if (!state.runtimeConfig || !state.cuemeshOnline || state.bootstrapPhase !== 'ready'
    || state.liveRosterRevision !== revision) return null;
  const home = state.runtimeConfig.personalAgentHomeDir?.trim() || '~/.dcc-buddy';
  return { revision, home, project: activeProject(state) };
}

type Identity = ReturnType<typeof identity>;

function same(a: Identity, b: Identity) {
  return a?.home === b?.home && a?.project === b?.project && a?.revision === b?.revision;
}

let bound: Identity = null;
let resolving: Identity = null;
let clients = 0;
let stop: (() => void) | undefined;
let failure: SidebarReceipt | undefined;

function invalidate() {
  bound = null;
  resolving = null;
  failure = undefined;
  runtime.disconnect();
}

// An in-process server can be assigned a new port at every launch. Only the
// verified native owner can replace the network origin with a stable home.
async function sidebarAccount() {
  const origin = cuemeshClient.getBaseUrl();
  const resolved = await cuemeshClient.getDisplayAccountScope();
  if (!resolved?.account || origin !== cuemeshClient.getBaseUrl()) return null;
  if (!usesManagedCueMeshOrigin(origin)) return resolved;
  const host = await getCueMeshHostStatus();
  if (!host?.online || host.loopback_url !== origin || !isLoopbackOriginForPort(origin, host.port) ||
      origin !== cuemeshClient.getBaseUrl() || !usesManagedCueMeshOrigin(origin)) return null;
  if (host.mode !== 'inproc') return resolved;
  if (!host.home_dir?.trim() || !resolved.userId) return null;
  return {
    revision: resolved.revision,
    account: JSON.stringify(['desktop', host.home_dir, resolved.userId]),
  };
}

async function connect(target: Identity) {
  invalidate();
  if (!target) return;
  bound = target;
  resolving = target;
  try {
    const resolved = await sidebarAccount();
    if (bound !== target || !same(target, identity(useWorkbenchStore.getState()))) return;
    if (!resolved?.account || resolved.revision !== target.revision) {
      failure = { ok: false, code: 'profile_unavailable', message: 'The active account could not be verified.' };
      return;
    }
    runtime.bind({
      profile: JSON.stringify([resolved.account, target.home]),
      generation: target.revision,
      project: target.project,
    });
  } catch (error) {
    if (bound === target) {
      runtime.disconnect();
      failure = failed(error);
    }
  } finally {
    if (resolving === target) resolving = null;
  }
}

function refresh() {
  const target = identity(useWorkbenchStore.getState());
  if (!same(target, bound) || failure || (target && !resolving && !runtime.getSnapshot())) {
    void connect(target);
  } else if (runtime.getSnapshot()) {
    try {
      runtime.refresh();
    } catch (error) {
      runtime.disconnect();
      failure = failed(error);
    }
  }
}

/** Owned by the workspace, including while its rail is collapsed. No subscription is created on import. */
export function attachPersonalSidebar() {
  if (typeof window === 'undefined') return undefined;
  if (++clients === 1) {
    const unsubscribe = useWorkbenchStore.subscribe((state, previous) => {
      const target = identity(state);
      if (!same(target, bound)) {
        void connect(target);
      } else if (bound) {
        runtime.observe(state, previous);
      }
    });
    window.addEventListener?.('storage', refresh);
    window.addEventListener?.('focus', refresh);
    stop = () => {
      unsubscribe();
      window.removeEventListener?.('storage', refresh);
      window.removeEventListener?.('focus', refresh);
      invalidate();
    };
    refresh();
  }
  return () => {
    if (--clients === 0) stop?.();
  };
}

export function isSidebarAvailable() {
  return Boolean(clients && runtime.getSnapshot() && same(bound, identity(useWorkbenchStore.getState())));
}

/** Targeted action entry point. An assistant cannot supply the account, path, grants, or approval. */
export function manage_sidebar(params: unknown): SidebarReceipt {
  if (!isSidebarAvailable()) {
    const error = failure;
    if (clients) refresh();
    return error ?? { ok: false, code: 'unavailable', message: 'Wait for the current DCC Buddy workspace to connect.' };
  }
  const receipt = runtime.dispatch(params);
  if (!runtime.getSnapshot()) failure = receipt;
  return receipt;
}

/** Local component adapter. Never register this object or a decision action on the surface bridge. */
export const sidebarPanel = {
  subscribe: runtime.subscribe,
  getSnapshot: runtime.getSnapshot,
  recordRender: runtime.recordRender,
  acknowledge: runtime.acknowledge,
  decide(token: number, allow: boolean): SidebarReceipt {
    if (!isSidebarAvailable()) {
      if (clients) refresh();
      return { ok: false, code: 'stale_review' };
    }
    return runtime.decide(token, allow);
  },
};
