import type { WorkspaceModeId } from '../../config/workspaceModes';

export const SIDEBAR_OPERATIONS = [
  'list', 'validate', 'preview', 'install', 'reorder', 'disable', 'remove', 'rollback',
] as const;
export const SIDEBAR_MODES = ['muse', 'studio', 'grok-bots'] as const satisfies readonly WorkspaceModeId[];
const sources = ['approvals', 'runs'] as const;
const triggers = ['approval_requested', 'run_finished'] as const;
const views = ['review', 'activity'] as const;
const scopes = ['profile', 'project'] as const;
const idPattern = /^personal\.[a-z][a-z0-9_-]{0,47}$/;
const titlePattern = /^[^\s<>\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069][^<>\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]*$/u;
const maxTitle = 48;
const maxOrder = 9999;

export type SidebarScope = typeof scopes[number];
export type SidebarSource = typeof sources[number];
export type SidebarTrigger = typeof triggers[number];
export type SidebarPermission = `read:${SidebarSource}` | `badge:${SidebarTrigger}`;

export interface SidebarManifest {
  version: 1;
  id: string;
  title: string;
  view: typeof views[number];
  placement: { modes: WorkspaceModeId[]; order: number };
  dataSources: SidebarSource[];
  triggers?: SidebarTrigger[];
}

type Scoped = { scope?: SidebarScope };
type WithManifest = Scoped & { manifest: SidebarManifest };
export type SidebarMutation =
  | (WithManifest & { operation: 'install' })
  | (Scoped & { operation: 'reorder'; id: string; order: number })
  | (Scoped & { operation: 'disable'; id: string })
  | (Scoped & { operation: 'remove'; id: string })
  | (Scoped & { operation: 'rollback' });

export type ManageSidebarParams =
  | { operation: 'list' }
  | (WithManifest & { operation: 'validate' })
  | (WithManifest & { operation: 'preview' })
  | SidebarMutation;

const enumList = (values: readonly string[], minItems = 1) => ({
  type: 'array', items: { type: 'string', enum: values },
  minItems, maxItems: values.length, uniqueItems: true,
});
const order = { type: 'integer', minimum: 0, maximum: maxOrder };
const id = { type: 'string', pattern: idPattern.source };
const requiresSource = (field: 'view' | 'triggers', value: string, source: SidebarSource) => ({
  if: {
    required: [field],
    properties: { [field]: field === 'view' ? { const: value } : { type: 'array', contains: { const: value } } },
  },
  then: { properties: { dataSources: { type: 'array', contains: { const: source } } } },
});

const manifestSchema = {
  type: 'object', additionalProperties: false,
  required: ['version', 'id', 'title', 'view', 'placement', 'dataSources'],
  properties: {
    version: { type: 'integer', const: 1 }, id,
    title: { type: 'string', minLength: 1, maxLength: maxTitle, pattern: titlePattern.source },
    view: { type: 'string', enum: views },
    placement: {
      type: 'object', additionalProperties: false, required: ['modes', 'order'],
      properties: { modes: enumList(SIDEBAR_MODES), order },
    },
    dataSources: enumList(sources),
    triggers: { ...enumList(triggers, 0), description: 'Local unread badges only.' },
  },
  allOf: [
    requiresSource('view', 'review', 'approvals'), requiresSource('view', 'activity', 'runs'),
    requiresSource('triggers', 'approval_requested', 'approvals'),
    requiresSource('triggers', 'run_finished', 'runs'),
  ],
} as const;

const argumentsByOperation = {
  list: [], validate: ['manifest'], preview: ['manifest'], install: ['manifest'],
  reorder: ['id', 'order'], disable: ['id'], remove: ['id'], rollback: [],
} as const;

/** JSON Schema for the targeted client action. Identity and approval are never wire parameters. */
export const MANAGE_SIDEBAR_INPUT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['operation'],
  properties: {
    operation: { type: 'string', enum: SIDEBAR_OPERATIONS },
    scope: { type: 'string', enum: scopes, default: 'profile' },
    manifest: manifestSchema, id, order,
  },
  oneOf: SIDEBAR_OPERATIONS.map(operation => ({
    properties: {
      operation: { const: operation },
      ...Object.fromEntries(argumentsByOperation[operation].map(field => [field, {}])),
    },
    required: ['operation', ...argumentsByOperation[operation]],
    propertyNames: { enum: fieldsFor(operation) },
  })),
} as const;

function fieldsFor(operation: ManageSidebarParams['operation']): string[] {
  return operation === 'list' ? ['operation'] : ['operation', 'scope', ...argumentsByOperation[operation]];
}

export class SidebarError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function only(value: Record<string, unknown>, fields: string[]) {
  if (Object.keys(value).some(key => !fields.includes(key))) {
    throw new SidebarError('invalid_input', 'Unexpected field. Only declared sidebar fields are allowed.');
  }
}

function member<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && values.some(item => item === value);
}

function selection<T extends string>(values: readonly T[], list: unknown, allowEmpty = false): list is T[] {
  return Array.isArray(list) && (allowEmpty || list.length > 0) && list.length <= values.length
    && new Set(list).size === list.length && [...list].every(item => member(values, item));
}

export function isSidebarId(value: unknown): value is string {
  return typeof value === 'string' && idPattern.test(value);
}

function isOrder(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= maxOrder;
}

export function parseManifest(raw: unknown): SidebarManifest {
  if (!isRecord(raw) || !isSidebarId(raw.id)) {
    throw new SidebarError('invalid_input', 'Use a stable personal.<slug> ID.');
  }
  if (raw.version !== 1) {
    throw new SidebarError('incompatible_version', 'Only sidebar manifest version 1 is supported. Restore or install a compatible tab.');
  }
  only(raw, Object.keys(manifestSchema.properties));
  const { title, view, placement, dataSources } = raw;
  if (typeof title !== 'string' || title.length > maxTitle * 2 || [...title].length > maxTitle
    || !titlePattern.test(title) || !member(views, view)) {
    throw new SidebarError('invalid_input', 'Provide a short plain title and a supported view.');
  }
  if (!isRecord(placement) || !selection(SIDEBAR_MODES, placement.modes) || !isOrder(placement.order)) {
    throw new SidebarError('invalid_input', 'Choose distinct workspace modes and an integer order from 0 to 9999.');
  }
  only(placement, ['modes', 'order']);
  const events = raw.triggers === undefined ? [] : raw.triggers;
  if (!selection(sources, dataSources) || !selection(triggers, events, true)) {
    throw new SidebarError('invalid_input', 'Choose distinct supported data sources and badge triggers.');
  }
  if (((view === 'review' || events.includes('approval_requested')) && !dataSources.includes('approvals'))
    || ((view === 'activity' || events.includes('run_finished')) && !dataSources.includes('runs'))) {
    throw new SidebarError('missing_permission', 'The view and each trigger require their corresponding data source.');
  }
  return {
    version: 1, id: raw.id, title, view,
    placement: { modes: [...placement.modes], order: placement.order },
    dataSources: [...dataSources], triggers: [...events],
  };
}

export function permissionsFor(manifest: SidebarManifest): SidebarPermission[] {
  return [
    ...manifest.dataSources.map(source => `read:${source}` as const),
    ...(manifest.triggers ?? []).map(event => `badge:${event}` as const),
  ];
}

export function parseSidebarParams(raw: unknown): ManageSidebarParams {
  if (!isRecord(raw) || !member(SIDEBAR_OPERATIONS, raw.operation)) {
    throw new SidebarError('invalid_input', 'Unknown sidebar operation.');
  }
  const { operation } = raw;
  only(raw, fieldsFor(operation));
  if (operation === 'list') return { operation };
  const scope = raw.scope === undefined ? 'profile' : raw.scope;
  if (!member(scopes, scope)) throw new SidebarError('invalid_input', 'Scope must be profile or project.');
  if (operation === 'rollback') return { operation, scope };
  if (operation === 'validate' || operation === 'preview' || operation === 'install') {
    return { operation, scope, manifest: parseManifest(raw.manifest) };
  }
  if (!isSidebarId(raw.id)) throw new SidebarError('invalid_input', 'Use a personal tab ID.');
  if (operation !== 'reorder') return { operation, scope, id: raw.id };
  if (!isOrder(raw.order)) throw new SidebarError('invalid_input', 'Invalid sidebar order.');
  return { operation, scope, id: raw.id, order: raw.order };
}
