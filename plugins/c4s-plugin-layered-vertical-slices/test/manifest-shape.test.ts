import { describe, expect, it } from 'vitest';
import { PluginRegistryImpl } from '../../../src/server/core/plugin-host/registry.js';
import { HOST_API_VERSION } from '../../../src/shared/plugin-host/manifest.js';
import { moduleDependencyEntity } from '../src/entity/module-dependency/index.js';
import { MODULE_DEPENDENCY_TYPE } from '../src/entity/module-dependency/identity.js';
import { manifest } from '../src/manifest.js';
import { layeredVerticalSlicesStyle } from '../src/skills/layered-vertical-slices.js';
import { layeredSliceReader } from '../src/subagents/layered-slice-reader.js';
import { layeredSpecReview } from '../src/subagents/layered-spec-review.js';
import { layeredSpecScout } from '../src/subagents/layered-spec-scout.js';

/**
 * The envelope's own shape, asserted against the REAL host registry rather than a
 * stub. 0.2.70 inverts what this file is here to settle: the claim used to be
 * that a manifest with NO entity type is a first-class one, and it is now that
 * this particular manifest carries one — so only the real `validateAndLower` can
 * say whether the contribution is well-formed.
 */
describe('c4s-plugin-layered-vertical-slices — manifest', () => {
  it('[ac:ac-manifest-koperty-c4s-plugin-layered-v] contributes module-dependency, and the host accepts it', () => {
    const registry = new PluginRegistryImpl();
    expect(manifest.contributes.entities).toEqual([moduleDependencyEntity]);
    expect(() => registry.registerPlugin(manifest)).not.toThrow();

    const record = registry.listPluginRecords().find((r) => r.name === manifest.name);
    expect(record).toBeDefined();
    expect(record!.contributedTypes).toEqual([MODULE_DEPENDENCY_TYPE]);
    // The type reaches the pool through the manifest fan-out, not through the
    // core's `registerAllPlugins` — this package is not wired into that at all.
    expect(registry.listAvailable().map((m) => m.type)).toEqual([MODULE_DEPENDENCY_TYPE]);
  });

  it('[ac:ac-manifest-koperty-c4s-plugin-layered-v-2] carries all three POPULATED contributions and nothing else — three subagents among them', () => {
    expect(Object.keys(manifest.contributes).sort()).toEqual([
      'entities',
      'subagents',
      'writingStyles',
    ]);
    expect(manifest.contributes.entities).toEqual([moduleDependencyEntity]);
    expect(manifest.contributes.writingStyles).toEqual([layeredVerticalSlicesStyle]);
    // THREE subagents: a scout that says where, a reader of one module that says
    // what, and a reviewer of the saved change — a style whose saved changes
    // nobody re-reads is a style only at the moment of writing.
    expect(manifest.contributes.subagents).toEqual([layeredSpecScout, layeredSliceReader, layeredSpecReview]);
    expect(manifest.contributes.subagents?.map((s) => s.name)).toEqual([
      'layered-spec-scout',
      'layered-slice-reader',
      'spec-review',
    ]);
  });

  /**
   * The gate `continue`s BEFORE `registerPlugin`, so a stale range does not fail
   * loudly — the style is simply not there, and `config.writingStyle` then has no
   * carrier. For a built-in envelope the range agrees by construction; this test
   * is what keeps "by construction" true after a host bump.
   */
  it('targets the current Host API, so the floor invariant cannot silently lapse', () => {
    expect(manifest.hostApiVersion).toBe('^2.0.0');
    expect(HOST_API_VERSION.startsWith('2.')).toBe(true);
  });

  /** Purely declarative: no resource of its own, so no teardown hook of its own. */
  it('declares no onUnregister', () => {
    expect(manifest.onUnregister).toBeUndefined();
  });
});
