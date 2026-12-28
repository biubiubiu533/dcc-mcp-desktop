import { cuemeshClient } from '../api/cuemeshClient';
import { CueMeshLiveError } from '../api/liveCallClient';
import { resolveCueMeshOrigin } from '../platform/platformAdapter';

interface AcpModelScope {
  sessionId: string;
  agentId: string;
  configId: string;
  initialModel: string;
  selected: () => boolean;
}

interface Choice {
  value?: string;
  disabled?: boolean;
  options?: Choice[];
}

interface Option {
  id?: string;
  category?: string;
  currentValue?: unknown;
  options?: Choice[];
  disabled?: boolean;
  readOnly?: boolean;
}

interface AcpOptions {
  sessionId?: string;
  session_id?: string;
  agentId?: string;
  agent_id?: string;
  configOptions?: Option[];
}

function offers(options: Choice[] | undefined, model: string): boolean {
  return Array.isArray(options) && options.some(choice => choice && !choice.disabled &&
    (choice.value === model || (Array.isArray(choice.options) &&
      choice.options.some(entry => entry?.value === model && !entry.disabled))));
}

/** Bind once to the selected ACP session. Never borrow credentials from a different endpoint. */
export function liveAcpModel(scope: AcpModelScope) {
  const { sessionId, agentId, configId } = scope;
  const endpoint = cuemeshClient.getBaseUrl();
  const revision = cuemeshClient.getConnectionRevision();
  const current = () => !!agentId && !!sessionId && sessionId !== '.' && sessionId !== '..' &&
    !!configId?.trim() && scope.selected() && endpoint === resolveCueMeshOrigin() &&
    revision === cuemeshClient.getConnectionRevision() && endpoint === cuemeshClient.getBaseUrl();

  function assertCurrent() {
    if (!current()) throw new CueMeshLiveError('acp_changed', 'Model selection is no longer current.', 0);
  }

  async function request(value?: string) {
    assertCurrent();
    let result: AcpOptions;
    try {
      result = await cuemeshClient.requestAcpOptions<AcpOptions>(value === undefined
        ? { kind: 'session_acp_options', session_id: sessionId }
        : { kind: 'set_session_acp_option', session_id: sessionId, config_id: configId, value });
    } catch (cause) {
      // The existing ACP client exposes HTTP status through its error prefix.
      const status = cause instanceof Error ? Number(/^CueMesh HTTP (\d{3})\b/.exec(cause.message)?.[1]) : 0;
      throw new CueMeshLiveError('acp_request', 'Could not confirm the session model.', status || 0);
    }
    assertCurrent();
    return result;
  }

  async function read(choice?: string) {
    const result = await request();
    const matches = Array.isArray(result?.configOptions)
      ? result.configOptions.filter(item => item?.id === configId) : [];
    const option = matches[0];
    if (!result || [result.sessionId, result.session_id].some(id => id !== undefined && id !== sessionId) ||
        [result.agentId, result.agent_id].some(id => id !== undefined && id !== agentId) ||
        matches.length !== 1 || option.category !== 'model' || typeof option.currentValue !== 'string' ||
        !option.currentValue.trim() || !offers(option.options, option.currentValue)) {
      throw new CueMeshLiveError('acp_unconfirmed', 'No verified session model.', 0);
    }
    if (choice && (option.disabled || option.readOnly || !offers(option.options, choice))) {
      throw new CueMeshLiveError('acp_unsupported', 'Model unavailable for this session.', 405);
    }
    return option.currentValue;
  }

  return {
    sessionId, agentId, revision, initialModel: scope.initialModel,
    current, read, select: (value: string) => request(value),
  };
}

export type LiveAcpModel = ReturnType<typeof liveAcpModel>;
