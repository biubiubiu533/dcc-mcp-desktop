/**
 * Shared, versioned catalog of DCC Buddy desktop interface actions.
 *
 * Single source of truth for:
 * - User-facing commands inventoried by UI surface
 * - Which actions are callable by the assistant over the Surface Bridge
 * - Typed input parameter descriptors, availability, and permission boundaries
 * - Explicit reasons for excluded / non-callable actions
 */

export const INTERFACE_ACTION_CATALOG_VERSION = '1.0.0';

export type InterfaceActionSurface =
  | 'chat'
  | 'sidebar'
  | 'right_pane'
  | 'settings'
  | 'feed'
  | 'workspace'
  | 'updates'
  | 'dcc'
  | 'overlay';

export type InterfaceActionKind = 'read' | 'write' | 'event';

export type InterfaceActionAvailability =
  | 'available'
  | 'desktop_only'
  | 'connected_only'
  | 'excluded';

export type InterfaceActionPermission =
  | 'none'
  | 'surface_bridge'
  | 'user_confirmation'
  | 'local_window';

export interface InterfaceActionInputSpec {
  name: string;
  type: 'string' | 'boolean' | 'number' | 'enum' | 'array' | 'object';
  required: boolean;
  enumValues?: readonly string[];
  description: string;
}

export interface InterfaceActionDefinition {
  id: string;
  surface: InterfaceActionSurface;
  kind: InterfaceActionKind;
  /** Whether the assistant may invoke this action directly via Surface Bridge. */
  callable: boolean;
  availability: InterfaceActionAvailability;
  permission: InterfaceActionPermission;
  inputs: readonly InterfaceActionInputSpec[];
  returns: string;
  summary: string;
  /** Required whenever `callable` is false. */
  exclusionReason?: string;
}

export interface InterfaceActionRuntimeContext {
  cuemeshOnline: boolean;
  isMobile: boolean;
  supportsRightPane: boolean;
  activeCall?: boolean;
}

export interface ResolvedInterfaceActionEntry extends InterfaceActionDefinition {
  currentlyAvailable: boolean;
  unavailableReason?: string;
}

export const INTERFACE_ACTION_CATALOG: readonly InterfaceActionDefinition[] = [
  {
    id: 'open_url',
    surface: 'right_pane',
    kind: 'write',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [
      { name: 'url', type: 'string', required: true, description: 'HTTP/HTTPS URL to open in a browser tab.' },
      { name: 'title', type: 'string', required: false, description: 'Optional tab title.' },
    ],
    returns: 'Opened browser tab identifier and right pane visibility state.',
    summary: 'Open a web URL in the right split pane.',
  },
  {
    id: 'open_file',
    surface: 'right_pane',
    kind: 'write',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [
      { name: 'filePath', type: 'string', required: true, description: 'Workspace-readable file path.' },
      { name: 'title', type: 'string', required: false, description: 'Optional tab title.' },
    ],
    returns: 'Opened file tab state.',
    summary: 'Open a file preview in the right split pane.',
  },
  {
    id: 'open_report',
    surface: 'right_pane',
    kind: 'write',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [
      { name: 'markdown', type: 'string', required: true, description: 'Markdown report content.' },
      { name: 'title', type: 'string', required: false, description: 'Optional report tab title.' },
    ],
    returns: 'Opened report tab state; opening alone does not verify diagram rendering.',
    summary: 'Open a Markdown report tab in the right split pane.',
  },
  {
    id: 'open_artifact',
    surface: 'right_pane',
    kind: 'write',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [
      { name: 'artifactId', type: 'string', required: false, description: 'Optional artifact identifier.' },
      { name: 'title', type: 'string', required: false, description: 'Optional tab title.' },
    ],
    returns: 'Opened artifact tab state.',
    summary: 'Open an artifact preview tab in the right split pane.',
  },
  {
    id: 'open_session_tab',
    surface: 'right_pane',
    kind: 'write',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [
      { name: 'session_id', type: 'string', required: true, description: 'Target session identifier (also accepts sessionId).' },
      { name: 'parent_session_id', type: 'string', required: false, description: 'Parent session identifier.' },
      { name: 'agent_id', type: 'string', required: false, description: 'Owning agent identifier.' },
      { name: 'label', type: 'string', required: false, description: 'Display label for the tab.' },
      { name: 'role', type: 'string', required: false, description: 'Optional specialist role.' },
      { name: 'model', type: 'string', required: false, description: 'Requested model name.' },
      { name: 'effort', type: 'string', required: false, description: 'Requested reasoning effort.' },
    ],
    returns: 'Deduplicated subagent session split tab state.',
    summary: 'Open or update a subagent session tab in the right split pane.',
  },
  {
    id: 'navigate_view',
    surface: 'workspace',
    kind: 'write',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [
      { name: 'view', type: 'string', required: true, description: 'Target activity rail view identifier.' },
    ],
    returns: 'Active rail view identifier.',
    summary: 'Navigate the main activity rail to a view.',
  },
  {
    id: 'toggle_right_pane',
    surface: 'right_pane',
    kind: 'write',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [
      { name: 'open', type: 'boolean', required: false, description: 'Explicit desired open state; toggles when omitted.' },
    ],
    returns: 'Verified rightPaneCollapsed state.',
    summary: 'Show, hide, or toggle the right split pane.',
  },
  {
    id: 'toggle_sidebar',
    surface: 'sidebar',
    kind: 'write',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [
      { name: 'open', type: 'boolean', required: false, description: 'Explicit desired open state; toggles when omitted.' },
    ],
    returns: 'Verified sidebarCollapsed state.',
    summary: 'Show, hide, or toggle the left sidebar.',
  },
  {
    id: 'collapse_side_panels',
    surface: 'workspace',
    kind: 'write',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [
      { name: 'left', type: 'boolean', required: false, description: 'Collapse left sidebar when true (default true).' },
      { name: 'right', type: 'boolean', required: false, description: 'Collapse right split pane when true (default true).' },
    ],
    returns: 'Verified left/right collapsed states, partial failure indicator, tab preservation, and live call preservation.',
    summary: 'Idempotently collapse side panels without closing tabs or interrupting an active call.',
  },
  {
    id: 'get_appearance',
    surface: 'settings',
    kind: 'read',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [],
    returns: 'Saved theme preference (light | dark | system), effective theme (light | dark), and source.',
    summary: 'Read the current appearance preference and effective theme.',
  },
  {
    id: 'set_appearance',
    surface: 'settings',
    kind: 'write',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [
      {
        name: 'theme',
        type: 'enum',
        required: true,
        enumValues: ['light', 'dark', 'system'],
        description: 'Desired appearance preference.',
      },
    ],
    returns: 'Saved theme preference and effective theme after application and persistence.',
    summary: 'Set and persist light, dark, or system appearance preference.',
  },
  {
    id: 'switch_workspace_mode',
    surface: 'workspace',
    kind: 'write',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [
      { name: 'mode', type: 'string', required: true, description: 'Target workspace interaction mode.' },
    ],
    returns: 'Active workspaceMode identifier.',
    summary: 'Switch between supported workspace modes.',
  },
  {
    id: 'refresh_feed',
    surface: 'feed',
    kind: 'write',
    callable: true,
    availability: 'connected_only',
    permission: 'surface_bridge',
    inputs: [
      { name: 'query', type: 'string', required: false, description: 'Optional topic prompt for feed refresh.' },
    ],
    returns: 'Feed refresh request status.',
    summary: 'Refresh the curated feed with an optional prompt.',
  },
  {
    id: 'schedules_updated',
    surface: 'workspace',
    kind: 'event',
    callable: false,
    availability: 'connected_only',
    permission: 'surface_bridge',
    inputs: [
      { name: 'op', type: 'string', required: false, description: 'Schedule mutation type.' },
      { name: 'schedule', type: 'object', required: false, description: 'Schedule metadata payload.' },
    ],
    returns: 'Refreshed local automation list.',
    summary: 'Daemon push event notifying the desktop that schedules changed.',
    exclusionReason: 'Inbound daemon notification event; not an assistant-callable command.',
  },
  {
    id: 'propose_ecosystem_update',
    surface: 'updates',
    kind: 'event',
    callable: false,
    availability: 'desktop_only',
    permission: 'user_confirmation',
    inputs: [
      { name: 'components', type: 'array', required: true, description: 'Candidate ecosystem component updates.' },
      { name: 'summary', type: 'string', required: false, description: 'Update summary text.' },
    ],
    returns: 'Proactive update notice displayed for explicit user review.',
    summary: 'Display an update proposal notice in the desktop corner.',
    exclusionReason: 'Software updates require explicit user confirmation and local updater state.',
  },
  {
    id: 'propose_dcc_setup',
    surface: 'dcc',
    kind: 'event',
    callable: false,
    availability: 'desktop_only',
    permission: 'user_confirmation',
    inputs: [
      { name: 'dcc', type: 'string', required: true, description: 'DCC identifier.' },
      { name: 'autoOpen', type: 'boolean', required: false, description: 'Whether to open the setup drawer immediately.' },
    ],
    returns: 'Setup notice or drawer display.',
    summary: 'Surface a detected DCC setup suggestion to the user.',
    exclusionReason: 'Host setup and installation flows require local user confirmation.',
  },
  {
    id: 'open_update_corner',
    surface: 'updates',
    kind: 'event',
    callable: false,
    availability: 'desktop_only',
    permission: 'local_window',
    inputs: [],
    returns: 'Update modal or updates settings view opened.',
    summary: 'Focus the desktop update modal or settings tab.',
    exclusionReason: 'Local updater presentation only; not exposed as an assistant control action.',
  },
  {
    id: 'cua_settings_navigation',
    surface: 'settings',
    kind: 'write',
    callable: false,
    availability: 'excluded',
    permission: 'local_window',
    inputs: [
      { name: 'tab', type: 'enum', required: true, enumValues: ['general', 'appearance', 'language', 'window', 'automations', 'computer'], description: 'Settings tab identifier.' },
      { name: 'revision', type: 'string', required: true, description: 'Optimistic revision token.' },
    ],
    returns: 'Ticket-verified navigation snapshot.',
    summary: 'Native-pipe ticket-gated settings navigation for DCC-CUA.',
    exclusionReason: 'Requires one-shot local native pipe ticket bound to PID/HWND and cannot be called over the remote Surface Bridge.',
  },
  {
    id: 'close_tab',
    surface: 'right_pane',
    kind: 'write',
    callable: false,
    availability: 'excluded',
    permission: 'user_confirmation',
    inputs: [
      { name: 'tabId', type: 'string', required: true, description: 'Identifier of the tab to close.' },
    ],
    returns: 'Updated open tab list.',
    summary: 'Close a user tab in the right split pane.',
    exclusionReason: 'Closing user tabs is destructive to workspace context; panel collapse preserves open tabs instead.',
  },
  {
    id: 'interrupt_live_call',
    surface: 'overlay',
    kind: 'write',
    callable: false,
    availability: 'excluded',
    permission: 'user_confirmation',
    inputs: [],
    returns: 'Call termination state.',
    summary: 'End an active voice/live call.',
    exclusionReason: 'Layout and interface actions must never interrupt an active call without explicit user action.',
  },
];

export function getCallableInterfaceActionIds(): string[] {
  return INTERFACE_ACTION_CATALOG.filter((entry) => entry.callable).map((entry) => entry.id);
}

export function getInterfaceActionById(id: string): InterfaceActionDefinition | undefined {
  return INTERFACE_ACTION_CATALOG.find((entry) => entry.id === id);
}

export function resolveInterfaceActionCatalog(
  context: InterfaceActionRuntimeContext,
): ResolvedInterfaceActionEntry[] {
  return INTERFACE_ACTION_CATALOG.map((entry) => {
    if (!entry.callable) {
      return {
        ...entry,
        currentlyAvailable: false,
        unavailableReason: entry.exclusionReason ?? 'not_callable',
      };
    }
    if (entry.availability === 'connected_only' && !context.cuemeshOnline) {
      return {
        ...entry,
        currentlyAvailable: false,
        unavailableReason: 'client_disconnected',
      };
    }
    if (entry.availability === 'desktop_only' && context.isMobile) {
      return {
        ...entry,
        currentlyAvailable: false,
        unavailableReason: 'mobile_layout',
      };
    }
    if (
      entry.surface === 'right_pane' &&
      !context.isMobile &&
      !context.supportsRightPane &&
      entry.id !== 'toggle_right_pane'
    ) {
      return {
        ...entry,
        currentlyAvailable: false,
        unavailableReason: 'right_pane_not_supported_in_view',
      };
    }
    return {
      ...entry,
      currentlyAvailable: true,
    };
  });
}
