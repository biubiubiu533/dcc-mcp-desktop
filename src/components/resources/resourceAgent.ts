import { cuemeshClient } from '../../api/cuemeshClient';
import { getCueMeshHostStatus } from '../../api/workbenchCommands';
import { isLoopbackOriginForPort, usesManagedCueMeshOrigin } from '../../platform/platformAdapter';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { bindingSupported } from '../../windows/main/cuemesh/AgentExtensions';
import { validAvatar } from '../../windows/main/cuemesh/Avatar';
import {
  read, request, type Agent, type AgentPlugin, type AgentProfile, type AgentResourceList,
  type AgentRuntime, type AgentSkill, type Connection, type Reply,
} from '../../windows/main/cuemesh/client';

interface ProfileAccess {
  read_only?: boolean;
  can_edit?: boolean;
}

export interface AgentScope {
  id: string;
  connectionRevision: number;
}

export interface ResourceAgent {
  profile: Reply<Agent & ProfileAccess>;
  skills?: AgentResourceList<AgentSkill>;
  plugins?: AgentResourceList<AgentPlugin>;
  runtime?: AgentRuntime;
}

function allowsEdit(value: ProfileAccess) {
  return (value.read_only === undefined || value.read_only === false) &&
    (value.can_edit === undefined || value.can_edit === true);
}

export function currentAgent(scope: AgentScope) {
  const state = useWorkbenchStore.getState();
  if (state.bootstrapPhase !== 'ready' || !state.cuemeshOnline ||
      state.liveRosterRevision !== scope.connectionRevision ||
      scope.connectionRevision !== cuemeshClient.getConnectionRevision()) return undefined;
  return state.cuemeshAgents.find((agent) => agent.id === scope.id);
}

// The native command resolves the managed host credential itself. Never substitute
// it for a user-selected endpoint, a remote session or an explicit account token.
function managedConnection(scope: AgentScope): Connection | undefined {
  const baseUrl = cuemeshClient.getBaseUrl();
  if (!currentAgent(scope) || !usesManagedCueMeshOrigin(baseUrl) || cuemeshClient.getAuthHeaders().Authorization) return;
  return { baseUrl, token: '' };
}

async function verifiedConnection(scope: AgentScope) {
  const connection = managedConnection(scope);
  if (!connection) return;
  const host = await getCueMeshHostStatus();
  if (host?.online === true && host.mode === 'inproc' && host.loopback_url === connection.baseUrl &&
      isLoopbackOriginForPort(connection.baseUrl, host.port) && managedConnection(scope)?.baseUrl === connection.baseUrl) {
    return connection;
  }
}

export function editableProfile(scope: AgentScope, profile?: ResourceAgent['profile']) {
  const agent = currentAgent(scope);
  return !!agent && !!managedConnection(scope) && !!profile && profile.data.id === scope.id &&
    Number.isSafeInteger(profile.revision) && profile.revision !== null && profile.revision >= 0 &&
    allowsEdit(agent as ProfileAccess) && allowsEdit(profile.data);
}

async function loadProfile(connection: Connection, scope: AgentScope) {
  const profile = await request<Agent & ProfileAccess>(connection, { kind: 'agent', id: scope.id });
  if (profile.data?.id !== scope.id || !currentAgent(scope)) throw new Error('Agent changed');
  return profile;
}

export async function loadResourceAgent(scope: AgentScope): Promise<ResourceAgent | undefined> {
  const connection = await verifiedConnection(scope);
  if (!connection) return;
  const id = scope.id;
  const [profile, skills, plugins, runtime] = await Promise.all([
    loadProfile(connection, scope),
    read<{ skills: ResourceAgent['skills'] }>(connection, { kind: 'agent_skills', id })
      .then((reply) => reply.skills).catch(() => undefined),
    read<{ servers: ResourceAgent['plugins'] }>(connection, { kind: 'agent_plugins', id })
      .then((reply) => reply.servers).catch(() => undefined),
    read<{ runtimes: AgentRuntime[] }>(connection, { kind: 'runtimes' })
      .then((reply) => reply.runtimes.find((item) => item.agent_id === id)).catch(() => undefined),
  ]);
  if (currentAgent(scope)) return { profile, skills, plugins, runtime };
}

export async function saveResourceProfile(scope: AgentScope, revision: number, fields: AgentProfile) {
  const connection = await verifiedConnection(scope);
  if (!connection || !fields.name.trim() || !validAvatar(fields.avatar)) throw new Error('Profile unavailable');
  const current = await loadProfile(connection, scope);
  if (!editableProfile(scope, current) || current.revision !== revision) throw new Error('Profile changed');
  // Use the revision the user edited. Only the four profile fields belong in this operation.
  const updated = await request<Agent & ProfileAccess>(connection, {
    kind: 'update_agent', id: scope.id, revision,
    profile: { name: fields.name.trim(), avatar: fields.avatar, description: fields.description, instructions: fields.instructions },
  });
  if (updated.data?.id !== scope.id || !currentAgent(scope)) throw new Error('Agent changed');
  const { name, avatar, description, instructions } = updated.data;
  useWorkbenchStore.setState((state) => ({
    cuemeshAgents: state.cuemeshAgents.map((agent) => agent.id === scope.id
      ? { ...agent, name: name ?? agent.id, avatar, description: description ?? '', instructions: instructions ?? '' }
      : agent),
  }));
  return updated;
}

export function canToggleBinding(scope: AgentScope, agent: ResourceAgent, plugin: AgentPlugin) {
  return editableProfile(scope, agent.profile) && agent.plugins?.status === 'supported' &&
    agent.runtime?.agent_id === scope.id && typeof plugin.enabled === 'boolean' &&
    plugin.drift === false && !!plugin.id && bindingSupported(agent.profile.data, agent.runtime, plugin);
}

export async function saveResourceBinding(scope: AgentScope, selected: AgentPlugin) {
  const agent = await loadResourceAgent(scope);
  const connection = managedConnection(scope);
  const matches = agent?.plugins?.items?.filter((item) => item.id === selected.id);
  const plugin = matches?.length === 1 ? matches[0] : undefined;
  if (!connection || !agent || !plugin || !canToggleBinding(scope, agent, plugin) ||
      plugin.enabled !== selected.enabled || plugin.source !== selected.source || plugin.name !== selected.name) {
    throw new Error('Binding changed');
  }
  const enabled = !plugin.enabled;
  const result = await read<{ enabled: boolean }>(connection, { kind: 'set_agent_plugin', id: scope.id, plugin_id: plugin.id, enabled });
  if (result.enabled !== enabled || !currentAgent(scope)) throw new Error('Unconfirmed binding');
}
