/**
 * 2.2.26 — [ac:ac-typy-sprzezone-deklaracja-ref-o-staly] types coupled by a
 * `ref` with ONE FIXED target type ship in ONE envelope.
 *
 * `ui-view.designSystemSlug` declares `ref: 'design-system'`: the value names a
 * slug of exactly one type, so the pointing type and its target travel in the
 * same envelope (`c4s-plugin-frontend-mockups`). The plugin being the unit of
 * activation (M13 `m13plset`), the pair is then active or inactive together in
 * every project — no `disabledPlugins` entry and no type filter can leave a view
 * pointing at a design-system type the project does not have.
 *
 * A POLYMORPHIC ref is exempt: `ac.verifies[]` is a `{ type, slug }` pair whose
 * `slug` carries `ref: '$type'` (M13 `g8x8hyw9`), so it points at any active
 * type and the `ac` type checks its own targets — no envelope could hold all of
 * them, and none has to.
 *
 * The rule is a property of the BUILT-IN envelopes, asserted over all of them
 * through the real loader against the real `plugins/` tree, not over a list of
 * known pairs: a new built-in type with a fixed single-target ref into another
 * envelope fails here. A third-party plugin may still name a type of another
 * package (M13 `y32c4i58`) — that ref is resolved per project and renders as
 * broken while the target's plugin is inactive; the coupling rule binds what
 * the host ships.
 *
 * The field walk is THE walk the host uses (`collectRefFields`): it is what
 * decides a field is a reference at all, so the test and the write path, rename
 * propagation and `refLookup` cannot disagree about which fields are coupled.
 */

import { describe, expect, it, beforeAll } from 'vitest';
import { loadBuiltinEnvelopes } from '../../../src/server/core/plugin-host/loader.js';
import { PluginRegistryImpl } from '../../../src/server/core/plugin-host/registry.js';
import { SPEC_PROJECT_TYPE } from '../../../src/server/project-types/entries.js';
import type { ProjectTypeEntry } from '../../../src/server/project-types/registry.js';
import { collectRefFields } from '../../../src/shared/plugin-host/ref-fields.js';
import type { FieldNode } from '../../../src/shared/plugin-host/data-schema.js';

/** One `ref: '<type>'` field of one type, with the envelopes on both ends. */
interface CoupledRef {
  type: string;
  path: string;
  target: string;
  /** The envelope contributing `type`. */
  envelope: string | undefined;
  /** The envelope contributing `target`, or undefined when no envelope does. */
  targetEnvelope: string | undefined;
}

interface SchemaModule {
  type: string;
  data?: { schema?: Readonly<Record<string, FieldNode>> };
}

interface EnvelopeRecord {
  name: string;
  contributedTypes: readonly string[];
}

/**
 * Every fixed single-target ref of `modules`, with the envelope contributing
 * each end. Polymorphic refs are not in the list — the walk reports them apart.
 */
function coupledRefs(modules: readonly SchemaModule[], records: readonly EnvelopeRecord[]): CoupledRef[] {
  const envelopeOf = (type: string): string | undefined => records.find((r) => r.contributedTypes.includes(type))?.name;
  return modules.flatMap((module) =>
    collectRefFields(module.data?.schema).refs.map((site) => ({
      type: module.type,
      path: site.path,
      target: site.target,
      envelope: envelopeOf(module.type),
      targetEnvelope: envelopeOf(site.target),
    })),
  );
}

/** The refs that break the rule: the target is contributed by no envelope or by another one. */
const splitRefs = (refs: readonly CoupledRef[]): CoupledRef[] =>
  refs.filter((r) => r.targetEnvelope === undefined || r.targetEnvelope !== r.envelope);

const label = (r: CoupledRef): string => `${r.type}.${r.path} → ref: '${r.target}' (${r.envelope} → ${r.targetEnvelope ?? 'no envelope'})`;

describe('[ac:ac-typy-sprzezone-deklaracja-ref-o-staly] built-in envelopes — a fixed single-target ref never crosses an envelope', () => {
  let registry: PluginRegistryImpl;
  let refs: CoupledRef[];

  beforeAll(async () => {
    registry = new PluginRegistryImpl();
    await loadBuiltinEnvelopes(registry);
    refs = coupledRefs(registry.listAvailable(), registry.listPluginRecords());
  });

  it('every ref: <type> field of every built-in type has its target contributed by the SAME envelope', () => {
    expect(splitRefs(refs).map(label)).toEqual([]);
  });

  it('the walk is not vacuous: ui-view.designSystemSlug → design-system is among the coupled refs, inside c4s-plugin-frontend-mockups', () => {
    const designSystem = refs.find((r) => r.type === 'ui-view' && r.path === 'designSystemSlug');
    expect(designSystem).toBeDefined();
    expect(designSystem!.target).toBe('design-system');
    expect(designSystem!.envelope).toBe('c4s-plugin-frontend-mockups');
    expect(designSystem!.targetEnvelope).toBe(designSystem!.envelope);
  });

  it('a polymorphic ref is exempt: ac.verifies[].slug is reported as polymorphic, never as a coupled ref', () => {
    const ac = registry.listAvailable().find((m) => m.type === 'ac');
    expect(ac, 'the built-in ac type is not registered').toBeDefined();
    const walk = collectRefFields(ac!.data?.schema);
    expect(walk.polymorphic.map((s) => s.path)).toContain('verifies[].slug');
    expect(walk.refs.map((s) => s.path)).not.toContain('verifies[].slug');
    expect(refs.filter((r) => r.type === 'ac').map(label)).toEqual([]);
  });

  /**
   * The consequence the rule exists for, read off the real pool: whatever
   * envelope a project disables, the two ends of every coupled ref have the
   * same activity.
   */
  it('so every coupled pair has one activity, whichever envelope disabledPlugins names', () => {
    const noFilter: ProjectTypeEntry = { ...SPEC_PROJECT_TYPE, pluginActivationFilter: null };
    const configs: Array<Record<string, unknown>> = [
      {},
      ...registry.listPluginRecords().map((r) => ({ disabledPlugins: [r.name] })),
      { disabledPlugins: registry.listPluginRecords().map((r) => r.name) },
    ];
    for (const config of configs) {
      for (const type of [noFilter, SPEC_PROJECT_TYPE]) {
        const host = registry.consolidate(config, type);
        for (const ref of refs) {
          expect(host.isActive(ref.type), `${label(ref)} under ${JSON.stringify(config)}`).toBe(host.isActive(ref.target));
        }
      }
    }
  });
});

describe('the coupling check itself — it flags a split and exempts a polymorphic ref', () => {
  const string = (over: Partial<FieldNode> = {}): FieldNode => ({ type: 'string', ...over }) as FieldNode;
  const modules: SchemaModule[] = [
    { type: 'view', data: { schema: { title: string(), systemSlug: string({ ref: 'system' } as Partial<FieldNode>) } } },
    { type: 'system', data: { schema: { title: string() } } },
    { type: 'screen', data: { schema: { title: string(), systemSlug: string({ ref: 'system' } as Partial<FieldNode>) } } },
    { type: 'orphan', data: { schema: { title: string(), ghost: string({ ref: 'nowhere' } as Partial<FieldNode>) } } },
    {
      type: 'check',
      data: {
        schema: {
          title: string(),
          verifies: {
            type: 'collection',
            collection: { kind: 'value', identity: ['type', 'slug'] },
            item: {
              type: 'object',
              fields: { type: string(), slug: string({ ref: '$type' } as Partial<FieldNode>) },
            },
          } as unknown as FieldNode,
        },
      },
    },
  ];
  const records: EnvelopeRecord[] = [
    { name: '@fixture/mockups', contributedTypes: ['view', 'system'] },
    { name: '@fixture/screens', contributedTypes: ['screen'] },
    { name: '@fixture/orphans', contributedTypes: ['orphan'] },
    { name: '@fixture/checks', contributedTypes: ['check'] },
  ];

  it('a ref into the same envelope passes; into another envelope or into no envelope is flagged; $type is not a coupled ref', () => {
    const refs = coupledRefs(modules, records);
    expect(refs.map((r) => `${r.type}.${r.path}`).sort()).toEqual(['orphan.ghost', 'screen.systemSlug', 'view.systemSlug']);
    expect(splitRefs(refs).map((r) => `${r.type}.${r.path}`).sort()).toEqual(['orphan.ghost', 'screen.systemSlug']);
  });
});
