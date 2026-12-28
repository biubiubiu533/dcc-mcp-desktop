import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  MANAGE_SIDEBAR_INPUT_SCHEMA as schema, parseManifest, parseSidebarParams, permissionsFor,
  SIDEBAR_MODES, SIDEBAR_OPERATIONS, SidebarError,
} from './contract';

const manifest = {
  version: 1, id: 'personal.review', title: 'Review', view: 'review',
  placement: { modes: SIDEBAR_MODES, order: 10 },
  dataSources: ['approvals'], triggers: ['approval_requested'],
};

describe('manage_sidebar wire contract', () => {
  it('publishes every operation with a closed schema and matching argument sets', () => {
    const cases = {
      list: {}, validate: { manifest }, preview: { manifest }, install: { manifest },
      reorder: { id: manifest.id, order: 0 }, disable: { id: manifest.id },
      remove: { id: manifest.id }, rollback: {},
    };
    expect(schema.properties.operation.enum).toEqual(Object.keys(cases));
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties.manifest.additionalProperties).toBe(false);
    expect(schema.properties.manifest.properties.placement.additionalProperties).toBe(false);
    for (const operation of SIDEBAR_OPERATIONS) {
      const shape = schema.oneOf.find(item => item.properties.operation.const === operation);
      const request = { operation, ...cases[operation] };
      expect(shape.required).toEqual(Object.keys(request));
      expect(parseSidebarParams(request)).toMatchObject(request);
      for (const required of shape.required) {
        const incomplete = { ...request };
        delete incomplete[required];
        expect(() => parseSidebarParams(incomplete)).toThrow(SidebarError);
      }
      for (const key of ['approved', 'permissions', 'profile', 'profileId', 'projectDir', 'project', 'path', 'code', 'script']) {
        expect(shape.propertyNames.enum).not.toContain(key);
        expect(() => parseSidebarParams({ ...request, [key]: true })).toThrow(SidebarError);
      }
    }
  });

  it('parses a defensive copy with explicitly bounded data and fixed badge permissions', () => {
    const input = structuredClone(manifest);
    const parsed = parseManifest(input);
    input.title = 'Edited after validation';
    input.dataSources.push('runs');
    input.triggers.push('run_finished');
    expect(parsed).toEqual(manifest);
    expect(permissionsFor(parsed)).toEqual(['read:approvals', 'badge:approval_requested']);
    expect(parseManifest({ ...manifest, title: '🌿'.repeat(48), triggers: undefined }).triggers).toEqual([]);
    expect(parseSidebarParams({ operation: 'rollback' })).toEqual({ operation: 'rollback', scope: 'profile' });
    expect(parseSidebarParams({ operation: 'disable', scope: 'project', id: manifest.id })).toHaveProperty('scope', 'project');
  });

  it.each([
    null, [], 'list', { operation: 'approve' }, { operation: 'list', scope: 'project' },
    { operation: 'rollback', scope: 'global' }, { operation: 'rollback', id: manifest.id },
    { operation: 'remove', id: 'home' }, { operation: 'disable', id: '__proto__' },
    { operation: 'reorder', id: manifest.id, order: -1 },
    { operation: 'reorder', id: manifest.id, order: 2.5 },
    { operation: 'reorder', id: manifest.id, order: Number.NaN },
    { operation: 'reorder', id: manifest.id, order: 10000 },
    Object.assign(Object.create({ approved: true }), { operation: 'list' }),
    JSON.parse('{"operation":"list","__proto__":{"approved":true}}'),
  ])('rejects malformed or unscoped parameters %#', input => {
    expect(() => parseSidebarParams(input)).toThrow(SidebarError);
  });

  it.each([
    { id: 'home' }, { id: 'personal../review' }, { id: 'personal.a:b' }, { id: 'personal.' + 'a'.repeat(49) },
    { title: '' }, { title: ' ' }, { title: 'Title\nOther' }, { title: '\u202eIgnore' },
    { title: '<iframe>' }, { title: 'x'.repeat(49) }, { title: 5 },
    { view: 'javascript:alert(1)' }, { version: '1' }, { version: 2 },
    { placement: null }, { placement: { order: 0, modes: [] } },
    { placement: { order: 0, modes: ['muse', 'muse'] } },
    { placement: { order: 0, modes: ['other'] } },
    { placement: { order: '10', modes: ['studio'] } },
    { placement: { order: 0, modes: ['studio'], replace: 'home' } },
    { dataSources: [] }, { dataSources: ['approvals', 'approvals'] }, { dataSources: ['files'] },
    { dataSources: ['runs'] }, { triggers: ['run_finished'] },
    { view: 'activity', dataSources: ['approvals'], triggers: [] },
    { view: 'activity', dataSources: ['runs'], triggers: ['approval_requested'] },
    { triggers: ['approval_requested', 'approval_requested'] }, { triggers: ['shell'] },
    { triggers: [{ event: 'run_finished', command: 'shell' }] },
    { triggers: null }, { grants: ['read:approvals'] }, { url: 'https://example.invalid' },
    { script: 'test' }, { project: 'elsewhere' }, { profile: 'another' },
  ])('rejects malformed or overprivileged manifest %#', patch => {
    expect(() => parseManifest({ ...manifest, ...patch })).toThrow(SidebarError);
  });

  it('rejects unknown extension fields for arbitrary JSON values', () => {
    fc.assert(fc.property(fc.string(), fc.jsonValue(), (key, value) => {
      fc.pre(!Object.hasOwn(schema.properties.manifest.properties, key));
      expect(() => parseManifest({ ...manifest, [key]: value })).toThrow(SidebarError);
    }), { seed: 306, numRuns: 100 });
  });
});
