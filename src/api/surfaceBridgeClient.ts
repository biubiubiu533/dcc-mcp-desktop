/**
 * Bidirectional Surface Bridge client connecting DCC Buddy to CueMesh:
 * 1. Pushes bounded live desktop environment & curated hotspots snapshot via
 *    `POST /api/v1/client/state` so any agent turn (chat, voice, subagent) knows
 *    what view, mode, open tabs, online DCCs, and hotspots are currently active.
 * 2. Subscribes to `GET /api/v1/client/actions/stream` (SSE) so agent-dispatched
 *    `control_desktop_ui` & `schedules_updated` actions execute immediately in
 *    Desktop's right split pane and sidebar.
 */

import type { ResolvedInterfaceActionEntry } from '../lib/interfaceActionCatalog';
import {
  isLoopbackHostname,
  isTauriShell,
  resolveCueMeshOrigin,
} from '../platform/platformAdapter';
import { loopbackAwareFetch as fetch } from './tauriLoopbackFetch';
import { getCueMeshHostStatus } from './workbenchCommands';

export interface ClientSurfaceTabSnapshot {
  /** Position in this inventory only. Resource references require a scoped query. */
  id: string;
  kind: string;
  title: string;
}

export interface ClientSurfaceDccSnapshot {
  id: string;
  dccApp: string;
  name: string;
  scene?: string;
  port?: number;
}

export interface ClientSurfaceHotspotSnapshot {
  id: string;
  title: string;
  summary?: string;
  topicTag?: string;
  source?: string;
  linkUrl?: string;
  publishedAt?: string;
  liked?: boolean;
}

export interface ClientSurfaceSnapshotPayload {
  clientId: string;
  appName: string;
  appVersion?: string;
  workspaceMode?: string;
  activeView?: string;
  activeSessionId?: string | null;
  activeAgentId?: string | null;
  sidebarCollapsed: boolean;
  rightPaneCollapsed: boolean;
  themePreference?: 'light' | 'dark' | 'system';
  effectiveTheme?: 'light' | 'dark';
  openTabs: ClientSurfaceTabSnapshot[];
  onlineDccs: ClientSurfaceDccSnapshot[];
  hotspots: ClientSurfaceHotspotSnapshot[];
  supportedActions: string[];
  actionCatalogVersion?: string;
  actionCatalog?: ResolvedInterfaceActionEntry[];
}

export interface ClientSurfaceActionResultPayload {
  actionId: string;
  seq: number;
  action: string;
  ok: boolean;
  result?: Record<string, unknown>;
  error?: string;
}

const MAX_ACTION_RESULT_BYTES = 64 * 1024;

function boundedReceipt(payload: ClientSurfaceActionResultPayload): ClientSurfaceActionResultPayload {
  if (payload.result === undefined ||
      new TextEncoder().encode(JSON.stringify(payload.result)).byteLength <= MAX_ACTION_RESULT_BYTES) {
    return payload;
  }
  const { actionId, seq, action } = payload;
  return { actionId, seq, action, ok: false, error: 'result_too_large' };
}

export interface ClientSurfaceActionEvent {
  seq: number;
  id: string;
  targetClientId?: string;
  action:
    | 'open_url'
    | 'open_file'
    | 'open_report'
    | 'open_artifact'
    | 'open_session_tab'
    | 'navigate_view'
    | 'toggle_right_pane'
    | 'toggle_sidebar'
    | 'collapse_side_panels'
    | 'get_appearance'
    | 'set_appearance'
    | 'switch_workspace_mode'
    | 'refresh_feed'
    | 'schedules_updated'
    | string;
  params: Record<string, unknown>;
  agentId?: string;
  runId?: string;
  sessionId?: string;
  createdAt: string;
}

function readBearerToken(): string | null {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem('cuemesh_token') : null;
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = readBearerToken();
  return token ? { ...extra, Authorization: `Bearer ${token}` } : extra;
}

// The proof belongs to one live response stream. Keep it out of URLs,
// published state, event payloads and serializable application stores.
const connectionHeader = 'x-cuemesh-surface';
const bindings = new WeakMap<SurfaceActionSource, { clientId: string; proof: string }>();

function jsonHeaders(source?: SurfaceActionSource): Record<string, string> {
  const binding = source && bindings.get(source);
  return authHeaders({
    'Content-Type': 'application/json',
    ...(binding && { [connectionHeader]: binding.proof }),
  });
}

export async function pushClientSurfaceState(
  payload: ClientSurfaceSnapshotPayload,
  source?: SurfaceActionSource,
): Promise<boolean> {
  try {
    if (source && (!source.isCurrent() || bindings.get(source)?.clientId !== payload.clientId)) return false;
    const origin = resolveCueMeshOrigin();
    const response = await fetch(`${origin}/api/v1/client/state`, {
      method: 'POST',
      signal: source?.signal,
      redirect: 'error',
      headers: jsonHeaders(source),
      body: JSON.stringify(payload),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function pushClientSurfaceActionResult(
  payload: ClientSurfaceActionResultPayload,
  source?: SurfaceActionSource,
): Promise<boolean> {
  try {
    if (source && !source.isCurrent()) return false;
    const origin = resolveCueMeshOrigin();
    const response = await fetch(`${origin}/api/v1/client/actions/result`, {
      method: 'POST',
      signal: source?.signal,
      redirect: 'error',
      headers: jsonHeaders(source),
      body: JSON.stringify(boundedReceipt(payload)),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function matchesHostedCueMeshOrigin(
  origin: string,
  host: { port?: number } | null,
): boolean {
  if (!host || typeof host.port !== 'number' || host.port <= 0) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:') return false;
    if (!isLoopbackHostname(parsed.hostname)) return false;
    const targetPort = parsed.port ? Number.parseInt(parsed.port, 10) : 80;
    return targetPort === host.port;
  } catch {
    return false;
  }
}

export async function resolveScopedCueMeshSseHeaders(
  origin: string,
  extra: Record<string, string> = {},
): Promise<Record<string, string>> {
  let token = readBearerToken();
  if (!token && isTauriShell()) {
    const host = await getCueMeshHostStatus().catch(() => null);
    if (host?.sse_token && host.sse_token.trim() && matchesHostedCueMeshOrigin(origin, host)) {
      token = host.sse_token.trim();
    }
  }
  return token ? { ...extra, Authorization: `Bearer ${token}` } : extra;
}

export interface SurfaceActionSource {
  signal: AbortSignal;
  isCurrent(): boolean;
}

export interface SurfaceActionSubscriptionOptions {
  clientId?: string;
  onBinding?: (source: SurfaceActionSource | null) => void;
  onConnected?: (info: { reconnected: boolean; instanceReset: boolean }) => void;
}

export function subscribeClientSurfaceActions(
  onAction: (event: ClientSurfaceActionEvent, source?: SurfaceActionSource) => void,
  options?: SurfaceActionSubscriptionOptions,
): () => void {
  const controller = new AbortController();
  let lastSeq = 0;
  let lastInstanceKey: string | null = null;
  let lastOrigin: string | undefined;
  let lastToken: string | null = null;
  let hasConnectedOnce = false;

  const connectLoop = async () => {
    let backoffMs = 1500;
    while (!controller.signal.aborted) {
      const stream = new AbortController();
      let activeBinding: SurfaceActionSource | undefined;
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      const disconnect = () => {
        // A fetch implementation may leave an idle read pending after abort.
        // Cancel the owned body as well, including a late or rejected handshake.
        if (reader) {
          void reader.cancel().catch(() => {});
          reader.releaseLock();
          reader = undefined;
        }
        stream.abort();
      };
      controller.signal.addEventListener('abort', disconnect, { once: true });
      try {
        const origin = resolveCueMeshOrigin();
        const token = readBearerToken();
        const source: SurfaceActionSource = {
          signal: stream.signal,
          isCurrent: () => !stream.signal.aborted && resolveCueMeshOrigin() === origin && readBearerToken() === token,
        };
        const headers = await resolveScopedCueMeshSseHeaders(origin, {
          Accept: 'text/event-stream',
        });

        if (!source.isCurrent()) continue;
        let instanceReset = lastOrigin !== undefined && (lastOrigin !== origin || lastToken !== token);
        if (instanceReset) {
          lastSeq = 0;
          lastInstanceKey = null;
        }
        lastOrigin = origin;
        lastToken = token;
        try {
          const statusHeaders = await resolveScopedCueMeshSseHeaders(origin, {
            Accept: 'application/json',
          });
          const statusResp = await globalThis.fetch(`${origin}/api/v1/daemon/status`, {
            method: 'GET',
            headers: statusHeaders,
            signal: stream.signal,
          });
          if (statusResp.ok) {
            const body = (await statusResp.json()) as {
              instance_id?: string;
              started_at?: string;
              pid?: number;
            };
            const key = `${body.instance_id ?? ''}|${body.started_at ?? ''}|${body.pid ?? ''}`;
            if (key !== '||') {
              if (lastInstanceKey !== null && lastInstanceKey !== key) {
                lastSeq = 0;
                instanceReset = true;
              }
              lastInstanceKey = key;
            }
          } else if (lastSeq > 0) {
            const stateResp = await globalThis.fetch(`${origin}/api/v1/client/state`, {
              method: 'GET',
              headers: statusHeaders,
              signal: stream.signal,
            });
            if (stateResp.ok) {
              const stateBody = (await stateResp.json()) as { state?: unknown; snapshot?: unknown };
              // The current endpoint returns "state". Older servers used "snapshot".
              // An unrecognized response must not discard the last replay position.
              if (('state' in stateBody ? stateBody.state : stateBody.snapshot) === null) {
                lastSeq = 0;
                lastInstanceKey = null;
                instanceReset = true;
              }
            }
          }
        } catch {
          // Non-fatal probe failure; proceed to SSE connect.
        }

        if (!source.isCurrent()) continue;
        const clientId = options?.clientId;
        const target = clientId ? '&clientId=' + encodeURIComponent(clientId) : '';
        const url = `${origin}/api/v1/client/actions/stream?after=${lastSeq}${target}`;
        // Always use native streaming fetch for SSE (loopbackAwareFetch buffers full body).
        const response = await globalThis.fetch(url, {
          method: 'GET',
          redirect: 'error',
          cache: 'no-store',
          headers,
          signal: stream.signal,
        });
        reader = response.body?.getReader();
        if (!source.isCurrent()) continue;
        if (!response.ok || !reader) {
          throw new Error(`HTTP ${response.status}`);
        }
        const proof = clientId && response.headers.get(connectionHeader);
        if (clientId && proof) {
          if (!/^[a-f0-9]{32}$/.test(proof)) throw new Error('Invalid desktop stream binding');
          bindings.set(source, { clientId, proof });
          activeBinding = source;
          options.onBinding?.(source);
        }
        backoffMs = 1500;
        const reconnected = hasConnectedOnce;
        hasConnectedOnce = true;
        options?.onConnected?.({ reconnected, instanceReset });
        const decoder = new TextDecoder();
        let buffer = '';

        while (source.isCurrent()) {
          const { value, done } = await reader.read();
          if (done || !source.isCurrent()) break;
          buffer += decoder.decode(value, { stream: true });
          buffer = buffer.replace(/\r\n/g, '\n');
          let boundary = buffer.indexOf('\n\n');
          while (boundary !== -1) {
            const chunk = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            const dataLines: string[] = [];
            for (const line of chunk.split(/\r?\n/)) {
              if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trim());
              }
            }
            if (dataLines.length > 0) {
              try {
                const parsed = JSON.parse(dataLines.join('\n')) as ClientSurfaceActionEvent;
                const addressed = parsed.targetClientId == null ||
                  (activeBinding === source && parsed.targetClientId === clientId);
                if (addressed && source.isCurrent() && Number.isSafeInteger(parsed.seq) && parsed.seq > lastSeq &&
                    typeof parsed.id === 'string' && parsed.id && typeof parsed.action === 'string') {
                  lastSeq = parsed.seq;
                  onAction(parsed, source);
                }
              } catch {
                // Ignore non-JSON keep-alive frames.
              }
            }
            boundary = buffer.indexOf('\n\n');
          }
        }
      } catch {
        // Reconnect with bounded backoff while CueMesh restarts or comes online.
      } finally {
        controller.signal.removeEventListener('abort', disconnect);
        disconnect();
        if (activeBinding) {
          bindings.delete(activeBinding);
          options?.onBinding?.(null);
        }
      }
      if (controller.signal.aborted) break;
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
      backoffMs = Math.min(backoffMs * 2, 12_000);
    }
  };

  void connectLoop();
  return () => controller.abort();
}
