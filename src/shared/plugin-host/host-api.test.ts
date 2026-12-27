import { describe, expect, it } from 'vitest';
import { HOST_API_VERSION } from './manifest.js';
import {
  buildMigrationInfo,
  HOST_API_MINOR_RELEASES,
  HOST_API_RELEASES,
  HOST_API_UNVERSIONED_CHANGES,
  migrationsBetween,
  recordedUiKitStableComponents,
  rangeMajor,
  VERSIONED_UI_KIT_COMPONENTS,
} from './host-api.js';
import { UI_KIT_CATALOG } from '../../client/host-ui-kit/registry.js';
import { UI_KIT_STABLE_COMPONENTS } from './ui-kit-surface.js';

/**
 * M34/L12 (0.1.144): `stability` describes the contract towards PLUGINS only.
 * The host consuming a catalog component — including an `experimental` one —
 * is not a versioned surface, so it must not enter the `hostApiVersion` gate
 * nor force a promotion to `stable`.
 */
describe('M34/L12 — the version gate counts contribution, not consumption', () => {
  it('[ac:ac-konsumpcja-komponentu-experimental-przez] versions only the stable tier, never the experimental one', () => {
    const experimental = UI_KIT_CATALOG.filter((c) => c.stability === 'experimental').map(
      (c) => c.name,
    );
    expect(experimental.length).toBeGreaterThan(0);
    for (const name of experimental) {
      expect(VERSIONED_UI_KIT_COMPONENTS).not.toContain(name);
    }

    const stable = UI_KIT_CATALOG.filter((c) => c.stability === 'stable').map((c) => c.name);
    expect([...VERSIONED_UI_KIT_COMPONENTS].sort()).toEqual([...stable].sort());
  });

  it('[ac:ac-konsumpcja-komponentu-experimental-przez] keeps the major at the 1.0.0 baseline despite host-side consumption', () => {
    // The host consumes TagFilterBar, EntityListRow, Dialog, Popover, useToast,
    // EnumBadgePicker, GroupedRelationPicker and ActionBar — all experimental.
    // None of that is a published contract, so the major cannot have moved.
    // Back on the 2.0.0 baseline: 0.2.22 raised it for `title`, and 0.2.23
    // reverted that under the stabilisation rule. Either way the claim this
    // case makes is unchanged — consuming an experimental component moved
    // nothing.
    expect(HOST_API_VERSION).toBe('2.6.0');
    expect(migrationsBetween(1, 1)).toEqual([]);
  });

  /**
   * 0.2.24 — no source file may NAME a Host API version other than the constant.
   *
   * 0.2.22 raised the baseline to 3.0.0 and 0.2.23 reverted it, but nine
   * comments and — worse — three registration ERROR MESSAGES kept saying
   * "required in Host API 3.0.0". A plugin author reading that would go looking
   * for a major this host rejects, over a slot it actually requires. The
   * constant is one line; the sentences quoting it were not checked by
   * anything, so they drifted the moment the number moved back.
   */
  it('is the only Host API version any source file names', async () => {
    const { execFileSync } = await import('node:child_process');
    const root = new URL('../../../', import.meta.url).pathname;
    let out = '';
    try {
      out = execFileSync(
        'grep',
        ['-rIn', '--include=*.ts', '--include=*.tsx', '-E', 'Host API [0-9]+\\.[0-9]+\\.[0-9]+', 'src', 'plugins'],
        { cwd: root, encoding: 'utf8' },
      );
    } catch {
      out = ''; // grep exits 1 when it matches nothing
    }
    const offenders = out
      .split('\n')
      .filter((line) => line.trim() !== '')
      // This file is the one place that may name a wrong version: the rule has
      // to quote what it is banning to explain itself.
      .filter((line) => !line.startsWith('src/shared/plugin-host/host-api.test.ts:'))
      .filter((line) => !/Host API 2\.0\.0/.test(line))
      // 2.1.84 — naming the running constant itself is what the rule allows.
      .filter((line) => !line.includes(`Host API ${HOST_API_VERSION}`));
    expect(offenders).toEqual([]);
  });
});

describe('M33 — Host API versioning helpers', () => {
  it('parses the first major from a semver range', () => {
    expect(rangeMajor('^1.4.0')).toBe(1);
    expect(rangeMajor('>=2.5.0')).toBe(2);
    expect(rangeMajor('~3.0.0')).toBe(3);
    expect(rangeMajor('nonsense')).toBeNull();
  });

  it('carries the 1 → 2 crossing, and only that', () => {
    const crossing = migrationsBetween(1, 2);
    expect(crossing.map((m) => m.slot).sort()).toEqual([
      'backend.migrations',
      // 0.2.9 (tier D): the per-module rename hook, replaced by the `ref` flag.
      'backend.onEntityRenamed',
      'routes.prefix',
      /**
       * 0.2.9 (tier B): the hand-written snapshot/restore pair, now generated
       * from `data.schema`.
       *
       * Listed SEPARATELY from the view/semver/schema entry below, though both
       * name `serializer.*` and both landed in tier B. Item 53 calls for a
       * descriptor per removed slot, and these are the two halves a 1.x author
       * would look up independently: one is "how do I still render", the other
       * "how do I still persist". Collapsing them would have left `snapshot`
       * and `restore` — which the brief's own `plugins doctor` sample prints —
       * matching nothing a reader could grep for.
       */
      'serializer.{snapshot,restore}',
      // 0.2.9 (tier B): the serializer's five flat view callbacks, its advisory
      // semver and its hand-written schema — all derived now, all removed.
      'serializer.{version,inlineMention,singleElement,elementListItem,taggedListItem,schema}',
      'slugFrom',
    ]);
    // A span that crosses no boundary is empty, in both directions.
    expect(migrationsBetween(1, 1)).toEqual([]);
    expect(migrationsBetween(2, 2)).toEqual([]);
    // 1 → 2 is the ONLY crossing, so a wider span contains exactly it. The
    // shape changes 0.2.22/0.2.23 landed on top are absorbed into the 2.0.0
    // baseline under the stabilisation rule rather than opening a second one.
    expect(migrationsBetween(0, 9).length).toBe(crossing.length);
    expect(migrationsBetween(2, 3)).toEqual([]);
  });

  it('offers NO shim for a 1.x plugin — it must cross into 2.0.0', () => {
    const info = buildMigrationInfo('^1.0.0');
    expect(info).not.toBeNull();
    expect(info!.targetHostApiVersion).toBe(HOST_API_VERSION);
    // The one crossing, since a 1.x package is exactly one major behind.
    expect(info!.migrations).toHaveLength(6);
    expect(info!.migrations.every((m) => m.kind === 'slot-removed')).toBe(true);
    /**
     * The assertion that matters to a plugin author: there is no compatibility
     * path. Shimming these would mean inferring a logical schema from
     * hand-written DDL and a slug function — the exact inference 2.0.0 exists
     * to stop making — so the package simply does not load until it is
     * re-authored.
     */
    expect(info!.shimAvailable).toBe(false);
  });

  it('returns null when the plugin targets the current major (no migration needed)', () => {
    expect(buildMigrationInfo('^2.0.0')).toBeNull();
    expect(buildMigrationInfo('^2.6.0')).toBeNull(); // same major, even if unsatisfiable
  });

  /**
   * A package from the FUTURE gets no descriptor to walk — there is nothing
   * recorded past the current baseline, and inventing one would be guessing.
   */
  it('gives a 3.x plugin a descriptor with no crossings to make', () => {
    const info = buildMigrationInfo('^3.0.0');
    expect(info).not.toBeNull();
    expect(info!.migrations).toEqual([]);
    expect(info!.shimAvailable).toBe(false);
  });
});

describe('2.1.0 — the Host API changelog records the minor bump', () => {
  /**
   * 2.1.57 (M33 `m33load01`, M51 `klprfawm`) — the entry has ONE item: the
   * removal of `registerExtensionReferenceType`. The optional `form` of the XML
   * tag registration shape left it, because that shape is an internal host
   * contract outside the versioned surface.
   */
  it('[section:m33load01] the 2.1.0 minor release has one item, the removal of registerExtensionReferenceType', () => {
    const minor = HOST_API_MINOR_RELEASES.find((r) => r.version === '2.1.0')!;
    expect(minor).toBeDefined();
    expect(minor.changes).toHaveLength(1);
    expect(minor.changes[0]!.kind).toBe('slot-removed');
    expect(minor.changes[0]!.slot).toContain('registerExtensionReferenceType');
    expect(JSON.stringify(minor)).not.toMatch(/XmlTagDefinition|\.form\b/);
  });
});

/**
 * 2.1.84 (M33) — Host API 2.2.0, the end of the stabilisation phase: the minor
 * makes the surface members added inside the baseline after 2.1.0 requirable.
 */
describe('2.2.0 — the end of the stabilisation phase', () => {
  it('[section:m33load01] the 2.2.0 minor release follows the 2.1.0 entry and names refLookup / useRefLookup and operationClass', () => {
    const latest = HOST_API_MINOR_RELEASES.find((r) => r.version === '2.2.0')!;
    expect(HOST_API_MINOR_RELEASES.map((r) => r.version).slice(0, 2)).toEqual(['2.1.0', '2.2.0']);
    const slots = latest.changes.map((c) => c.slot).join('\n');
    for (const name of ['refLookup', 'useRefLookup', 'operationClass']) expect(slots).toContain(name);
    // A minor never cuts a package off: no migrations[] on a minor.
    const release = HOST_API_RELEASES.find((r) => r.version === '2.2.0')!;
    expect(release.kind).toBe('minor');
    expect(release.migrations).toBeUndefined();
  });

  it('[section:m33load01] every member 2.2.0 guarantees has an in-baseline record logged after the 2.1.0 entry', () => {
    const latest = HOST_API_MINOR_RELEASES.find((r) => r.version === '2.2.0')!;
    for (const change of latest.changes) {
      // The release's slot is the in-baseline record's slot (or its leading part).
      const record = HOST_API_UNVERSIONED_CHANGES.find((c) => c.slot.startsWith(change.slot));
      expect(record, change.slot).toBeDefined();
      expect(record!.kind).toBe('slot-added');
      // Logged after the 2.1.0 entry: an app release of the 2.1 line.
      expect(record!.release).toMatch(/^2\.1\.\d+$/);
      expect(record!.release).not.toBe('2.1.0');
    }
  });
});

/**
 * 2.1.89 (M33 `tdap83ol` / `b99k5iyl`) — Host API 2.3.0: one item, `code_reader`
 * joins the `ContextType` set; the release registry records the set per version.
 */
describe('2.3.0 — code_reader in ContextType', () => {
  it('[section:tdap83ol] [section:rr72s1tg] the 2.3.0 minor release has one item — code_reader and codebase_chat in ContextType — and the set per version', () => {
    const minor = HOST_API_MINOR_RELEASES.find((r) => r.version === '2.3.0')!;
    expect(minor.changes).toHaveLength(1);
    expect(minor.changes[0]).toMatchObject({ kind: 'slot-added' });
    expect(minor.changes[0]!.slot).toContain('code_reader');
    expect(minor.changes[0]!.slot).toContain('codebase_chat');
    const release = HOST_API_RELEASES.find((r) => r.version === '2.3.0')!;
    expect(release.kind).toBe('minor');
    expect(release.migrations).toBeUndefined();
    const set = (v: string) => [...HOST_API_RELEASES.find((r) => r.version === v)!.contextTypes];
    expect(set('2.2.0')).toEqual(['chat', 'brief', 'patch', 'ask']);
    expect(set('2.3.0')).toEqual(['chat', 'patch', 'pages_reader', 'code_reader', 'codebase_chat']);
    expect(set('2.3.0')).not.toContain('brief');
  });

  it('[section:rr72s1tg] codebase_chat in place of brief is an in-baseline change: an unversioned record, no release of its own', () => {
    const record = HOST_API_UNVERSIONED_CHANGES.find((c) => c.release === '2.1.151' && c.slot.includes('codebase_chat'));
    expect(record).toBeDefined();
    expect(record!.slot).toContain('brief');
    expect(record!.summary).toMatch(/deliberate exception/);
    expect(record!.uiKitStable).toBeUndefined();
    expect(HOST_API_VERSION).toBe('2.6.0');
    expect(HOST_API_RELEASES.map((r) => r.version)).toEqual(['2.0.0', '2.1.0', '2.2.0', '2.3.0', '2.4.0', '2.5.0', '2.6.0']);
  });
});

/**
 * 2.2.26 (M33 `3wlhpmel` / `b99k5iyl`) — Host API 2.4.0: one item, the optional
 * `layout` prop of the `stable` catalogue component `FieldRow`; the `ContextType`
 * set is unchanged from 2.3.0.
 */
describe('2.4.0 — FieldRow.layout in the UI catalogue', () => {
  it('[section:3wlhpmel] 2.4.0 stays a minor entry of the release registry, directly before 2.5.0', () => {
    const versions = HOST_API_RELEASES.map((r) => r.version);
    expect(versions.indexOf('2.5.0')).toBe(versions.indexOf('2.4.0') + 1);
  });

  it('[section:3wlhpmel] the 2.4.0 minor release has one additive item — FieldRow.layout — and carries the 2.3.0 ContextType set', () => {
    const minor = HOST_API_MINOR_RELEASES.find((r) => r.version === '2.4.0')!;
    expect(minor).toBeDefined();
    expect(minor.changes).toHaveLength(1);
    expect(minor.changes[0]).toMatchObject({ kind: 'slot-added' });
    expect(minor.changes[0]!.slot).toContain('FieldRow');
    expect(minor.changes[0]!.slot).toContain('layout');
    // It follows the 2.3.0 entry.
    const versions = HOST_API_MINOR_RELEASES.map((r) => r.version);
    expect(versions.indexOf('2.4.0')).toBe(versions.indexOf('2.3.0') + 1);
    const release = HOST_API_RELEASES.find((r) => r.version === '2.4.0')!;
    expect(release.kind).toBe('minor');
    expect(release.migrations).toBeUndefined();
    const set = (v: string) => [...HOST_API_RELEASES.find((r) => r.version === v)!.contextTypes];
    expect(set('2.4.0')).toEqual(['chat', 'patch', 'pages_reader', 'code_reader', 'codebase_chat']);
    expect(set('2.4.0')).toEqual(set('2.3.0'));
    // FieldRow was already stable: no promotion, the stable composition does not move.
    expect(release.uiKitStableDelta).toBeUndefined();
    expect(UI_KIT_STABLE_COMPONENTS).toContain('FieldRow');
  });
});

/**
 * 2.2.33 (M33 `zzyzt6zn` / `b99k5iyl`) — Host API 2.5.0: one item, the named
 * validators `kebab-slug` and `pascal-case` in the `kind` registry; the
 * `ContextType` set is unchanged from 2.4.0. The tool-class change made inside
 * the 2.4.0 baseline (M33 `9uq3kui1`) is an unversioned record, not a 2.5.0 item.
 */
describe('2.5.0 — kebab-slug and pascal-case in the kind registry', () => {
  it('[section:zzyzt6zn] 2.5.0 stays a minor entry of the release registry, directly before 2.6.0', () => {
    const versions = HOST_API_RELEASES.map((r) => r.version);
    expect(versions.indexOf('2.6.0')).toBe(versions.indexOf('2.5.0') + 1);
  });

  it('[section:zzyzt6zn] the 2.5.0 minor release has one additive item — the two validators — and inherits the 2.4.0 ContextType set', () => {
    const minor = HOST_API_MINOR_RELEASES.find((r) => r.version === '2.5.0')!;
    expect(minor).toBeDefined();
    expect(minor.changes).toHaveLength(1);
    expect(minor.changes[0]).toMatchObject({ kind: 'slot-added' });
    expect(minor.changes[0]!.slot).toContain('kebab-slug');
    expect(minor.changes[0]!.slot).toContain('pascal-case');
    // It announces no ContextType set of its own.
    expect(minor.contextTypes).toBeUndefined();
    const versions = HOST_API_MINOR_RELEASES.map((r) => r.version);
    expect(versions.indexOf('2.5.0')).toBe(versions.indexOf('2.4.0') + 1);
    const release = HOST_API_RELEASES.find((r) => r.version === '2.5.0')!;
    expect(release.kind).toBe('minor');
    expect(release.migrations).toBeUndefined();
    expect(release.uiKitStableDelta).toBeUndefined();
    const set = (v: string) => [...HOST_API_RELEASES.find((r) => r.version === v)!.contextTypes];
    expect(set('2.5.0')).toEqual(['chat', 'patch', 'pages_reader', 'code_reader', 'codebase_chat']);
    expect(set('2.5.0')).toEqual(set('2.4.0'));
  });

  it('[section:9uq3kui1] the tool-class change is an unversioned behaviour-changed record, not an item of the 2.5.0 release', () => {
    const record = HOST_API_UNVERSIONED_CHANGES.find((c) => c.summary.includes('M33 `9uq3kui1`'));
    expect(record).toBeDefined();
    expect(record!.kind).toBe('behaviour-changed');
    expect(record!.summary).toMatch(/without an `operationClass` declaration/);
    expect(record!.summary).toMatch(/`HOST_API_VERSION` stays `2\.4\.0`/);
    expect(record!.uiKitStable).toBeUndefined();
    const minor = HOST_API_MINOR_RELEASES.find((r) => r.version === '2.5.0')!;
    expect(JSON.stringify(minor)).not.toMatch(/operationClass|9uq3kui1|spec-explore/);
  });
});

/**
 * 2.2.41 (M33 `0fpbj1cl` / `b99k5iyl`, M13 `m18788k3`) — Host API 2.6.0: one
 * item, the optional `planMode` option of `startSeededThread` in
 * `@c4s/plugin-runtime`; the `ContextType` set is unchanged from 2.5.0.
 */
describe('2.6.0 — the optional planMode of startSeededThread', () => {
  it('[section:b99k5iyl] the host reports HOST_API_VERSION equal to 2.6.0, the last entry of the release registry', () => {
    expect(HOST_API_VERSION).toBe('2.6.0');
    expect(HOST_API_RELEASES[HOST_API_RELEASES.length - 1]!.version).toBe('2.6.0');
  });

  it('[section:0fpbj1cl] the 2.6.0 minor release lists only the planMode option of startSeededThread and inherits the 2.5.0 ContextType set', () => {
    const minor = HOST_API_MINOR_RELEASES.find((r) => r.version === '2.6.0')!;
    expect(minor).toBeDefined();
    expect(minor.changes).toHaveLength(1);
    expect(minor.changes[0]).toMatchObject({ kind: 'slot-added' });
    expect(minor.changes[0]!.slot).toContain('@c4s/plugin-runtime');
    expect(minor.changes[0]!.slot).toContain('startSeededThread');
    expect(minor.changes[0]!.slot).toContain('planMode');
    // It announces no ContextType set of its own.
    expect(minor.contextTypes).toBeUndefined();
    const versions = HOST_API_MINOR_RELEASES.map((r) => r.version);
    expect(versions.indexOf('2.6.0')).toBe(versions.indexOf('2.5.0') + 1);
    const release = HOST_API_RELEASES.find((r) => r.version === '2.6.0')!;
    expect(release.kind).toBe('minor');
    expect(release.migrations).toBeUndefined();
    expect(release.uiKitStableDelta).toBeUndefined();
    const set = (v: string) => [...HOST_API_RELEASES.find((r) => r.version === v)!.contextTypes];
    expect(set('2.6.0')).toEqual(['chat', 'patch', 'pages_reader', 'code_reader', 'codebase_chat']);
    expect(set('2.6.0')).toEqual(set('2.5.0'));
  });
});

/**
 * 2.1.20 (M33 `m33load01`) — the specification's Host API changelog has its
 * counterpart in code: every versioned entry in the release registry, every
 * in-baseline entry in the unversioned-changes registry, and the composition of
 * the `stable` UI-kit list is recorded by them.
 */
describe('[section:m33load01] the Host API changelog and its two registries in code', () => {
  const sorted = (xs: Iterable<string>) => [...xs].sort();
  const compare = (a: string, b: string) => {
    const pa = a.split('.').map(Number);
    const pb = b.split('.').map(Number);
    for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i]! - pb[i]!;
    return 0;
  };

  it('[section:m33load01] the release registry holds each versioned changelog entry, oldest first, ending at HOST_API_VERSION', () => {
    expect(HOST_API_RELEASES.map((r) => `${r.version}:${r.kind}`)).toEqual(['2.0.0:major', '2.1.0:minor', '2.2.0:minor', '2.3.0:minor', '2.4.0:minor', '2.5.0:minor', '2.6.0:minor']);
    for (let i = 1; i < HOST_API_RELEASES.length; i++) {
      expect(compare(HOST_API_RELEASES[i - 1]!.version, HOST_API_RELEASES[i]!.version)).toBeLessThan(0);
    }
    expect(HOST_API_RELEASES[HOST_API_RELEASES.length - 1]!.version).toBe(HOST_API_VERSION);
    // The major carries the crossing's descriptors; every minor of the minor list is a release.
    const major = HOST_API_RELEASES.find((r) => r.version === '2.0.0')!;
    expect(major.migrations).toEqual(migrationsBetween(1, 2));
    expect(major.migrations!.length).toBeGreaterThan(0);
    for (const minor of HOST_API_MINOR_RELEASES) {
      expect(HOST_API_RELEASES.find((r) => r.version === minor.version)?.changes).toEqual(minor.changes);
    }
  });

  it('[section:m33load01] every in-baseline changelog entry has its unversioned-change record', () => {
    const slots = HOST_API_UNVERSIONED_CHANGES.map((c) => c.slot);
    const recorded = (re: RegExp) => slots.some((s) => re.test(s));
    // additive: the fifth envelope slot, the field flag, the named validators, the read core in MountContext
    expect(recorded(/^contributes\.skills$/)).toBe(true);
    expect(recorded(/contentBearing/)).toBe(true);
    expect(recorded(/ScalarNode\.kind/)).toBe(true);
    expect(recorded(/MountContext\.\{getEntities,listEntities,searchEntities,describeTypes,resolveIdentity,getFieldContent\}/)).toBe(true);
    // retirements absorbed into the baseline
    expect(recorded(/^injection/)).toBe(true);
    expect(recorded(/SerializationContribution\.diff/)).toBe(true);
    expect(recorded(/CollectionNode\.collection \(object form\)/)).toBe(true);
    expect(recorded(/PluginSkillContribution\.contextTypes/)).toBe(true);
    expect(recorded(/onUnregister/)).toBe(true);
    expect(recorded(/stateSlice/) && recorded(/emptyState/)).toBe(true);
    // 2.1.20 — the withdrawal of the type contribution's frontend slot is recorded
    // in the same retirement entry as the other two frontend fields.
    const retirement = HOST_API_UNVERSIONED_CHANGES.find((c) => /EntityContribution\.frontend/.test(c.slot));
    expect(retirement?.kind).toBe('slot-removed');
    expect(retirement?.slot).toMatch(/stateSlice/);
    expect(retirement?.slot).toMatch(/emptyState/);
    // additive facade/client-host names
    expect(recorded(/^mcpTool\(…, annotations\?\)$/)).toBe(true);
    expect(recorded(/onRegistryChanged/) && recorded(/registryVersion/)).toBe(true);
    // the shell's four window facades on the browser leg (M50 `tbeatf5z`)
    const facades = HOST_API_UNVERSIONED_CHANGES.find((c) =>
      ['openPopover', 'openModal', 'confirmDestructive', 'toast'].every((n) => c.slot.includes(n)),
    );
    expect(facades?.kind).toBe('slot-added');
    expect(facades?.slot).toMatch(/^@c4s\/plugin-runtime:/);
  });

  it('[section:m33load01] the 2.1.21 retirement of contributes.settings is an unversioned slot removal, with no bump and no migrations[] descriptor', () => {
    const retired = HOST_API_UNVERSIONED_CHANGES.find((c) => /^contributes\.settings\b/.test(c.slot));
    expect(retired?.release).toBe('2.1.21');
    expect(retired?.kind).toBe('slot-removed');
    for (const name of ['PluginSettingsModule', 'PluginSettingField', 'ProjectPluginHost.listSettings()']) {
      expect(retired?.slot).toContain(name);
    }
    // No bump: the version is still the 2.1.0 baseline and no release carries the retirement.
    expect(HOST_API_VERSION).toBe('2.6.0');
    expect(HOST_API_RELEASES.map((r) => r.version)).toEqual(['2.0.0', '2.1.0', '2.2.0', '2.3.0', '2.4.0', '2.5.0', '2.6.0']);
    for (const release of HOST_API_RELEASES) {
      expect(JSON.stringify(release)).not.toMatch(/contributes\.settings|PluginSetting/);
    }
  });

  it('[section:m33load01] the 2.1.25 single name of the /ui stable list is recorded as unversioned changes — the new browser name added, the old one removed — with no bump and no stable-list delta', () => {
    const changes = HOST_API_UNVERSIONED_CHANGES.filter((c) => c.release === '2.1.25' && c.slot.startsWith('@c4s/plugin-runtime/ui:'));
    const added = changes.find((c) => c.slot.includes('UI_KIT_STABLE_COMPONENTS'));
    const removed = changes.find((c) => c.slot.includes('STABLE_UI_KIT_COMPONENTS') && !c.slot.includes('UI_KIT_STABLE_COMPONENTS'));
    expect(added?.kind).toBe('slot-added');
    expect(removed?.kind).toBe('slot-removed');
    // The composition of the list is unchanged: neither entry carries a promotion or demotion…
    expect(added?.uiKitStable).toBeUndefined();
    expect(removed?.uiKitStable).toBeUndefined();
    // …so no release records it, and the version stays the baseline.
    expect(HOST_API_VERSION).toBe('2.6.0');
    expect(HOST_API_RELEASES.map((r) => r.version)).toEqual(['2.0.0', '2.1.0', '2.2.0', '2.3.0', '2.4.0', '2.5.0', '2.6.0']);
    for (const release of HOST_API_RELEASES) {
      expect(JSON.stringify(release)).not.toMatch(/STABLE_UI_KIT_COMPONENTS/);
    }
  });

  it('[section:m33load01] the 2.1.26 retirement of displayOrder is an unversioned removal from the type identity, with no bump and no migrations[] descriptor', () => {
    const retired = HOST_API_UNVERSIONED_CHANGES.filter((c) => /displayOrder/.test(c.slot));
    // Exactly one record, in this window's release, as a removal from the identity.
    expect(retired).toHaveLength(1);
    expect(retired[0]!.release).toBe('2.1.26');
    expect(retired[0]!.kind).toBe('slot-removed');
    expect(retired[0]!.slot).toContain('EntityModuleManifest');
    // The ordering that survives is the sidebar tab's, and only it.
    expect(retired[0]!.summary).toContain('sidebarTab.order');
    expect(retired[0]!.uiKitStable).toBeUndefined();
    // No bump: the version is still the 2.1.0 baseline, no release and no
    // major-crossing descriptor carries the retirement.
    expect(HOST_API_VERSION).toBe('2.6.0');
    expect(HOST_API_RELEASES.map((r) => r.version)).toEqual(['2.0.0', '2.1.0', '2.2.0', '2.3.0', '2.4.0', '2.5.0', '2.6.0']);
    for (const release of HOST_API_RELEASES) {
      expect(JSON.stringify(release)).not.toMatch(/displayOrder/);
    }
    expect(JSON.stringify(migrationsBetween(0, Number.MAX_SAFE_INTEGER))).not.toMatch(/displayOrder/);
  });

  it('[section:m33load01] the 2.1.38 UI text sizes of the token bridge are an unversioned addition, with no bump and no stable-list delta', () => {
    const added = HOST_API_UNVERSIONED_CHANGES.filter((c) => c.release === '2.1.38');
    expect(added).toHaveLength(1);
    expect(added[0]!.kind).toBe('slot-added');
    for (const name of ['HOST_TOKEN_NAMES', 'HostTokenName', '--text-sm', '--text-xs', '--text-2xs']) {
      expect(added[0]!.slot).toContain(name);
    }
    expect(added[0]!.uiKitStable).toBeUndefined();
    expect(HOST_API_VERSION).toBe('2.6.0');
    expect(HOST_API_RELEASES.map((r) => r.version)).toEqual(['2.0.0', '2.1.0', '2.2.0', '2.3.0', '2.4.0', '2.5.0', '2.6.0']);
  });

  it('[section:806cm5nd] 2.2.26: the touch text size of the token bridge is an unversioned addition, with no bump and no stable-list delta', () => {
    const added = HOST_API_UNVERSIONED_CHANGES.filter((c) => c.slot.includes('--text-field-touch'));
    expect(added).toHaveLength(1);
    expect(added[0]!.release).toBe('2.2.26');
    expect(added[0]!.kind).toBe('slot-added');
    for (const name of ['HOST_TOKEN_NAMES', 'HostTokenName']) expect(added[0]!.slot).toContain(name);
    expect(added[0]!.uiKitStable).toBeUndefined();
    expect(HOST_API_VERSION).toBe('2.6.0');
    expect(HOST_API_RELEASES.map((r) => r.version)).toEqual(['2.0.0', '2.1.0', '2.2.0', '2.3.0', '2.4.0', '2.5.0', '2.6.0']);
    for (const release of HOST_API_RELEASES) expect(JSON.stringify(release)).not.toMatch(/text-field-touch/);
  });

  it('[section:m33load01] 2.1.40: tagLookup in RowProps and the runtime Tag type are an unversioned addition, with no bump', () => {
    const added = HOST_API_UNVERSIONED_CHANGES.filter((c) => c.release === '2.1.40');
    expect(added).toHaveLength(1);
    expect(added[0]!.kind).toBe('slot-added');
    for (const name of ['EntityRowProps.tagLookup', 'RowProps', '@c4s/plugin-runtime', 'Tag']) {
      expect(added[0]!.slot).toContain(name);
    }
    expect(added[0]!.summary).toMatch(/additive/i);
    expect(added[0]!.uiKitStable).toBeUndefined();
    expect(HOST_API_VERSION).toBe('2.6.0');
    expect(HOST_API_RELEASES.map((r) => r.version)).toEqual(['2.0.0', '2.1.0', '2.2.0', '2.3.0', '2.4.0', '2.5.0', '2.6.0']);
  });

  it('[section:m33load01] 2.1.41: refLookup in RowProps/CardProps, useRefLookup and the ref placement rule are an unversioned addition placed after the tagLookup entry, with no bump and no stable-list delta', () => {
    const added = HOST_API_UNVERSIONED_CHANGES.filter((c) => c.release === '2.1.41');
    expect(added).toHaveLength(1);
    expect(added[0]!.kind).toBe('slot-added');
    for (const name of ['EntityRowProps.refLookup', 'EntityCardProps.refLookup', 'useRefLookup', 'RefLookupEntry']) {
      expect(added[0]!.slot).toContain(name);
    }
    expect(added[0]!.summary).toMatch(/additive/i);
    expect(added[0]!.uiKitStable).toBeUndefined();
    const releases = HOST_API_UNVERSIONED_CHANGES.map((c) => c.release);
    expect(releases.indexOf('2.1.41')).toBe(releases.indexOf('2.1.40') + 1);
    expect(HOST_API_VERSION).toBe('2.6.0');
    expect(UI_KIT_STABLE_COMPONENTS).not.toContain('EntityRefValue');
  });

  it('[section:m33load01] 2.1.57: the slugCollision slot and the PLUGIN_TOOL_CONFLICT refusal are unversioned changes after the refLookup entry, with no bump and no migrations[] descriptor', () => {
    const changes = HOST_API_UNVERSIONED_CHANGES.filter((c) => c.release === '2.1.57');
    expect(changes).toHaveLength(2);
    const slot = changes.find((c) => c.slot.includes('slugCollision'));
    expect(slot?.kind).toBe('slot-added');
    expect(slot?.slot).toContain('EntityModuleManifest');
    expect(slot?.summary).toMatch(/additive/i);
    expect(slot?.summary).toContain('SLUG_CONFLICT');
    const refusal = changes.find((c) => c.slot.includes('PLUGIN_TOOL_CONFLICT'));
    expect(refusal?.kind).toBe('behaviour-changed');
    expect(refusal?.summary).toContain('PLUGIN_TYPE_CONFLICT');
    expect(refusal?.summary).toMatch(/server name already registered/);
    expect(refusal?.summary).toMatch(/tool name declared twice/);
    for (const c of changes) expect(c.uiKitStable).toBeUndefined();
    // Placed after the newest earlier entry (2.1.41).
    const releases = HOST_API_UNVERSIONED_CHANGES.map((c) => c.release);
    expect(releases.indexOf('2.1.57')).toBe(releases.lastIndexOf('2.1.41') + 1);
    // No bump, no release and no major-crossing descriptor carries either.
    expect(HOST_API_VERSION).toBe('2.6.0');
    expect(HOST_API_RELEASES.map((r) => r.version)).toEqual(['2.0.0', '2.1.0', '2.2.0', '2.3.0', '2.4.0', '2.5.0', '2.6.0']);
    for (const release of HOST_API_RELEASES) {
      expect(JSON.stringify(release)).not.toMatch(/slugCollision|PLUGIN_TOOL_CONFLICT/);
    }
    expect(JSON.stringify(migrationsBetween(0, Number.MAX_SAFE_INTEGER))).not.toMatch(/slugCollision|PLUGIN_TOOL_CONFLICT/);
  });

  it('[section:m33load01] 2.1.63: onCaptionChange in EntityCardProps and the EntityOverlayProps name are an unversioned addition after the 2.1.57 entries, with no bump', () => {
    const added = HOST_API_UNVERSIONED_CHANGES.filter((c) => c.release === '2.1.63');
    expect(added).toHaveLength(1);
    expect(added[0]!.kind).toBe('slot-added');
    for (const name of ['EntityCardProps.onCaptionChange', 'EntityOverlayProps', '@c4s/plugin-runtime']) {
      expect(added[0]!.slot).toContain(name);
    }
    expect(added[0]!.summary).toMatch(/additive/i);
    expect(added[0]!.summary).toMatch(/never onto the entity/);
    expect(added[0]!.uiKitStable).toBeUndefined();
    const releases = HOST_API_UNVERSIONED_CHANGES.map((c) => c.release);
    expect(releases.indexOf('2.1.63')).toBe(releases.lastIndexOf('2.1.57') + 1);
    expect(HOST_API_VERSION).toBe('2.6.0');
    expect(HOST_API_RELEASES.map((r) => r.version)).toEqual(['2.0.0', '2.1.0', '2.2.0', '2.3.0', '2.4.0', '2.5.0', '2.6.0']);
    expect(JSON.stringify(migrationsBetween(0, Number.MAX_SAFE_INTEGER))).not.toMatch(/onCaptionChange|EntityOverlayProps/);
  });

  it('[section:m33load01] 2.1.65: the four in-baseline changelog entries moved into the M33 changelog — data services + lineDiffHunks, the MCP facade, getEntityService + generic upsert, maxTurns — each have an unversioned record, and the Host API version does not grow', () => {
    const added = HOST_API_UNVERSIONED_CHANGES.filter((c) => c.release === '2.1.65');
    expect(added.map((c) => c.kind)).toEqual(['slot-added', 'slot-added', 'slot-added', 'behaviour-changed']);
    const [services, facade, writer, turns] = added;
    for (const name of ['versionService', 'tagsService', 'referencesService', 'releasesService', 'useVersions', 'useVersionDiff', 'useReleases', 'lineDiffHunks']) {
      expect(services!.slot).toContain(name);
    }
    for (const name of ['McpServerFactory', 'createMcpServer', 'mcpTool']) expect(facade!.slot).toContain(name);
    expect(facade!.summary).toMatch(/vendor types .* do not enter/);
    expect(writer!.slot).toContain('getEntityService(type)');
    expect(writer!.slot).toContain('upsert(type, slug, input, actor, opts)');
    expect(turns!.slot).toContain('maxTurns');
    for (const c of added) {
      expect(c.summary).toMatch(/no bump/);
      expect(c.uiKitStable).toBeUndefined();
    }
    // Recorded after the 2.1.63 entry; no release was cut and no migration descriptor names them.
    const releases = HOST_API_UNVERSIONED_CHANGES.map((c) => c.release);
    expect(releases.indexOf('2.1.65')).toBe(releases.lastIndexOf('2.1.63') + 1);
    expect(HOST_API_VERSION).toBe('2.6.0');
    expect(HOST_API_RELEASES.map((r) => r.version)).toEqual(['2.0.0', '2.1.0', '2.2.0', '2.3.0', '2.4.0', '2.5.0', '2.6.0']);
    expect(JSON.stringify(migrationsBetween(0, Number.MAX_SAFE_INTEGER))).not.toMatch(/lineDiffHunks|getEntityService|maxTurns/);
  });

  it('[section:m33load01] 2.1.78: the operation class of mcpTool (sxzegart) and the base PLUGIN_TYPE_CONFLICT (qgwtavuv) are unversioned records after the 2.1.65 entries, with no bump', () => {
    const added = HOST_API_UNVERSIONED_CHANGES.filter((c) => c.release === '2.1.78');
    expect(added.map((c) => c.kind)).toEqual(['slot-added', 'behaviour-changed']);
    const [operationClass, typeConflict] = added;
    expect(operationClass!.slot).toContain('operationClass?');
    expect(operationClass!.summary).toContain('sxzegart');
    expect(typeConflict!.slot).toContain('PLUGIN_TYPE_CONFLICT');
    expect(typeConflict!.summary).toContain('qgwtavuv');
    for (const c of added) {
      expect(c.summary).toMatch(/no bump/);
      expect(c.uiKitStable).toBeUndefined();
    }
    const releases = HOST_API_UNVERSIONED_CHANGES.map((c) => c.release);
    expect(releases.indexOf('2.1.78')).toBe(releases.lastIndexOf('2.1.65') + 1);
    expect(HOST_API_VERSION).toBe('2.6.0');
    expect(HOST_API_RELEASES.map((r) => r.version)).toEqual(['2.0.0', '2.1.0', '2.2.0', '2.3.0', '2.4.0', '2.5.0', '2.6.0']);
  });

  it('[section:m33load01] the composition of UI_KIT_STABLE_COMPONENTS is exactly what the registries record', () => {
    expect(sorted(recordedUiKitStableComponents())).toEqual(sorted(UI_KIT_STABLE_COMPONENTS));
  });
});

