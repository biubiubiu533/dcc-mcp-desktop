import { personalSidebar, resolveEffectiveLayoutConfig } from '../../config/workspaceModes';
import type { WorkbenchState } from '../../stores/useWorkbenchStore';
import { SidebarBadges, type SidebarActivity } from './activity';
import {
  parseSidebarParams, permissionsFor, SidebarError, SIDEBAR_OPERATIONS, type SidebarPermission,
} from './contract';
import {
  commitChange, isCurrent, planChange, projectSidebar, readRegistry,
  type Registry, type SidebarBinding, type SidebarChange, type SidebarStorage,
} from './registry';

export type SidebarState = SidebarActivity & Pick<WorkbenchState, 'workspaceMode' | 'layoutOverrides'>;
const reviewLifetime = 120_000;

function nativeDestinations({ workspaceMode: mode, layoutOverrides }: SidebarState) {
  const layout = resolveEffectiveLayoutConfig(mode, layoutOverrides);
  if (mode === 'grok-bots') {
    return ['bots', ...(layout.showDccGatewayStrip ? ['files'] : []), 'assay', 'plugins', 'feed', 'automations'];
  }
  const sidebar = personalSidebar(layoutOverrides);
  const primary = mode === 'studio'
    ? ['home', 'work', 'feed', ...(layout.showCodeReview ? ['assay'] : [])]
    : ['home', ...(sidebar.showWork ? ['work'] : []), ...(sidebar.showFeed ? ['feed'] : [])];
  return [...primary, 'plugins', 'files'];
}

function project(registry: Registry, state: SidebarState) {
  const projection = projectSidebar(registry, state.workspaceMode);
  const builtIns = nativeDestinations(state);
  return { ...projection, builtIns, order: [...builtIns, ...projection.effective.map(tab => tab.id)] };
}

type Proposal = Omit<SidebarChange, 'next'> & { token: number };
type LastDecision = Pick<Proposal, 'id' | 'operation' | 'scope'> & { code: string };
export interface SidebarSnapshot extends ReturnType<typeof project> {
  registrations: ReturnType<SidebarBadges['snapshot']>;
  review: Proposal | null;
  lastDecision: LastDecision | null;
}

export interface SidebarReceipt {
  ok: boolean;
  code: string;
  message?: string;
  sidebar?: Omit<SidebarSnapshot, 'review' | 'registrations'> & {
    pending: Pick<Proposal, 'id' | 'operation' | 'scope'> | null;
    registrations: { id: string; events: string[] }[];
    renderedIds: string[] | null;
  };
  preview?: ReturnType<typeof project>;
  permissions?: SidebarPermission[];
  operations?: typeof SIDEBAR_OPERATIONS;
}

export function failed(error: unknown): SidebarReceipt {
  return error instanceof SidebarError
    ? { ok: false, code: error.code, message: error.message }
    : { ok: false, code: 'storage_failed', message: 'Could not verify sidebar storage. Check storage access and retry.' };
}

/** The bridge can propose a change. Only the local review control holds the decision callback. */
export class SidebarRuntime {
  private readonly badges = new SidebarBadges();
  private readonly listeners = new Set<() => void>();
  private snapshot: SidebarSnapshot | null = null;
  private registry: Registry | null = null;
  private binding: SidebarBinding | null = null;
  private pending: { change: SidebarChange; review: Proposal; expires: number } | null = null;
  private decision: LastDecision | null = null;
  private sequence = 0;
  private rendered: string[] | null = null;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly storage: SidebarStorage, private readonly state: () => SidebarState) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getSnapshot = () => this.snapshot;

  recordRender = (ids: string[] | null) => { this.rendered = ids; };

  private emit() {
    this.listeners.forEach(listener => listener());
  }

  private publish(reset = false) {
    const state = this.state();
    const view = this.registry && project(this.registry, state);
    this.badges.reconcile(view?.effective ?? [], state, reset);
    this.snapshot = view ? {
      ...view, registrations: this.badges.snapshot(), review: this.pending?.review ?? null,
      lastDecision: this.decision,
    } : null;
    this.emit();
  }

  private clearReview() {
    clearTimeout(this.timer);
    this.pending = null;
  }

  disconnect() {
    this.clearReview();
    this.registry = null;
    this.binding = null;
    this.decision = null;
    this.rendered = null;
    this.publish(true);
  }

  bind(binding: SidebarBinding) {
    this.disconnect();
    this.binding = binding;
    this.registry = readRegistry(this.storage, binding);
    this.publish(true);
  }

  refresh() {
    if (!this.binding || !this.registry) throw new SidebarError('unavailable', 'Open a connected DCC Buddy workspace.');
    try {
      if (isCurrent(this.storage, this.registry)) return;
      this.clearReview();
      this.decision = null;
      this.registry = readRegistry(this.storage, this.binding);
      this.publish();
    } catch (error) {
      this.disconnect();
      throw error;
    }
  }

  observe(current: SidebarState, previous: SidebarState) {
    if (!this.registry) return;
    if (current.workspaceMode !== previous.workspaceMode || current.layoutOverrides !== previous.layoutOverrides) {
      this.publish();
    }
    if (this.badges.observe(current, previous)) {
      this.snapshot = { ...this.snapshot, registrations: this.badges.snapshot() };
      this.emit();
    }
  }

  acknowledge = (id: string) => {
    this.badges.acknowledge(id);
    this.publish();
  };

  private readback(): SidebarReceipt['sidebar'] {
    const { review, registrations, ...sidebar } = this.snapshot;
    return structuredClone({
      ...sidebar, renderedIds: this.rendered,
      pending: review && { id: review.id, operation: review.operation, scope: review.scope },
      registrations: registrations.map(({ id, events }) => ({ id, events })),
    });
  }

  dispatch(raw: unknown): SidebarReceipt {
    try {
      const input = parseSidebarParams(raw);
      this.refresh();
      const sidebar = this.readback();
      if (input.operation === 'list') return { ok: true, code: 'listed', sidebar, operations: SIDEBAR_OPERATIONS };
      if (input.scope === 'project' && !this.binding.project) {
        throw new SidebarError('project_unavailable', 'Select a conversation bound to a project first.');
      }
      if (input.operation === 'validate') {
        return { ok: true, code: 'valid', permissions: permissionsFor(input.manifest), sidebar };
      }
      if (input.operation === 'preview') {
        const planned = planChange(this.registry, { ...input, operation: 'install' });
        return { ok: true, code: 'preview', permissions: planned.permissions, preview: project(planned.next, this.state()), sidebar };
      }
      if (this.pending) return { ok: false, code: 'review_pending', message: 'Finish the existing sidebar review first.', sidebar };
      const change = planChange(this.registry, input);
      const { next: _next, ...summary } = change;
      const token = ++this.sequence;
      this.pending = { change, review: { ...summary, token }, expires: Date.now() + reviewLifetime };
      this.timer = setTimeout(() => this.decide(token, false), reviewLifetime);
      this.publish();
      return {
        ok: false, code: 'approval_required', permissions: [...change.permissions], sidebar: this.readback(),
        message: 'Review this change in the expanded sidebar within two minutes, then call list to verify it.',
      };
    } catch (error) {
      return failed(error);
    }
  }

  decide(token: number, allow: boolean): SidebarReceipt {
    if (!this.pending || this.pending.review.token !== token) {
      return { ok: false, code: 'stale_review' };
    }
    const { change, expires } = this.pending;
    const { scope, operation, id } = change;
    this.clearReview();
    try {
      const expired = Date.now() >= expires;
      const code = expired ? 'expired' : allow ? 'applied' : 'denied';
      if (code === 'applied') this.registry = commitChange(this.storage, this.binding, change);
      this.decision = { scope, operation, id, code };
      this.publish();
      return { ok: code === 'applied', code, sidebar: this.readback() };
    } catch (error) {
      const receipt = failed(error);
      try {
        this.registry = readRegistry(this.storage, this.binding);
        this.decision = { scope, operation, id, code: receipt.code };
        this.publish(true);
      } catch {
        this.disconnect();
      }
      return receipt;
    }
  }
}
