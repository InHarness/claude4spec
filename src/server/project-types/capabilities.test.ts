import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveAgentExecutionScope } from '../services/agent-execution-scope.js';
import { registryList, KIND_DECLARATIONS } from '../../shared/root-kinds.js';
import {
  HOST_CAPABILITY_DECLARATIONS,
  PROJECT_TYPE_REGISTRY_INVALID,
  ProjectTypeRegistryError,
  buildCapabilityRegistry,
  hostCapabilityRegistry,
  projectCapabilitySet,
  satisfies,
  type CapabilityDeclaration,
} from './capabilities.js';

/** Runs `fn`, expecting a start-time registry refusal; returns it. */
function refusal(fn: () => unknown): ProjectTypeRegistryError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ProjectTypeRegistryError);
    return err as ProjectTypeRegistryError;
  }
  throw new Error('expected a PROJECT_TYPE_REGISTRY_INVALID refusal, got none');
}

describe('M57 L19 — capability registry (2.1.77)', () => {
  it('the host registry is the sum of the owners’ declarations: pages (M02), entities (M13), briefs (M21), multi-root (M01), skill-exposure (M52), code-root (M62); 2.1.89 — entities…skill-exposure depend on pages, code-root on nothing', () => {
    const reg = hostCapabilityRegistry();
    expect(reg.list().map((d) => [d.name, d.owner, d.dependsOn])).toEqual([
      ['pages', 'M02', []],
      ['entities', 'M13', ['pages']],
      ['briefs', 'M21', []],
      // 2.1.169 (M01 `9t587fj1`): `multi-root` depends on nothing — Codebase carries it.
      ['multi-root', 'M01', []],
      ['skill-exposure', 'M52', ['pages']],
      ['code-root', 'M62', []],
      // 2.1.103 (M65 `x2soqpwu`): `code-write`, depending on `code-root`.
      ['code-write', 'M65', ['code-root', 'briefs']],
      // 2.1.129 (M70 `oo6ingwv`): `workflow`, depending on nothing.
      ['workflow', 'M70', []],
      // 2.1.167 (M31 `z7kiyf02`): `cross-project-read`, depending on nothing.
      ['cross-project-read', 'M31', []],
      // 2.1.176 (M10 `sr593wes`): `plans`, depending on nothing.
      ['plans', 'M10', []],
      // 2.1.193 (M46 `3aj4w178`): `cross-project-transagent`, depending on nothing.
      ['cross-project-transagent', 'M46', []],
      // 2.1.193 (M66 `qys4shys`): `workflow-dispatch`, depending on nothing.
      ['workflow-dispatch', 'M66', []],
    ]);
    expect(HOST_CAPABILITY_DECLARATIONS).toHaveLength(12);
  });

  it('[ac:ac-deklaracje-mozliwosci-tworzace-cykl-z] capability declarations forming a dependency cycle are refused with PROJECT_TYPE_REGISTRY_INVALID naming the declaration', () => {
    const cyclic: CapabilityDeclaration[] = [
      { name: 'alpha', owner: 'MX', dependsOn: ['beta'] },
      { name: 'beta', owner: 'MY', dependsOn: ['gamma'] },
      { name: 'gamma', owner: 'MZ', dependsOn: ['alpha'] },
    ];
    const err = refusal(() => buildCapabilityRegistry(cyclic));
    expect(err.code).toBe(PROJECT_TYPE_REGISTRY_INVALID);
    expect(['alpha', 'beta', 'gamma']).toContain(err.declaration);
    expect(err.message).toContain(PROJECT_TYPE_REGISTRY_INVALID);
    expect(err.message).toMatch(/cycle/);

    // A self-dependency is the shortest cycle.
    const self = refusal(() => buildCapabilityRegistry([{ name: 'solo', owner: 'MX', dependsOn: ['solo'] }]));
    expect(self.code).toBe(PROJECT_TYPE_REGISTRY_INVALID);
    expect(self.declaration).toBe('solo');

    // The same graph without the closing edge is valid.
    expect(() =>
      buildCapabilityRegistry([
        { name: 'alpha', owner: 'MX', dependsOn: ['beta'] },
        { name: 'beta', owner: 'MY', dependsOn: ['gamma'] },
        { name: 'gamma', owner: 'MZ', dependsOn: [] },
      ]),
    ).not.toThrow();
  });

  it('a name declared twice is a registration error, not a precedence rule', () => {
    const err = refusal(() =>
      buildCapabilityRegistry([
        { name: 'briefs', owner: 'M21', dependsOn: [] },
        { name: 'briefs', owner: 'M99', dependsOn: [] },
      ]),
    );
    expect(err.code).toBe(PROJECT_TYPE_REGISTRY_INVALID);
    expect(err.declaration).toBe('briefs');
  });

  it('a dependency on an undeclared capability is refused, naming the declaring row', () => {
    const err = refusal(() => buildCapabilityRegistry([{ name: 'briefs', owner: 'M21', dependsOn: ['ghost'] }]));
    expect(err.code).toBe(PROJECT_TYPE_REGISTRY_INVALID);
    expect(err.declaration).toBe('briefs');
    expect(err.message).toContain('ghost');
  });

  it('a type entry naming an undeclared capability, or a set not closed under dependencies, is refused naming the type', () => {
    const reg = buildCapabilityRegistry([
      { name: 'base', owner: 'MA', dependsOn: [] },
      { name: 'extra', owner: 'MB', dependsOn: ['base'] },
    ]);
    const undeclared = refusal(() => reg.assertTypeCapabilities('demo', ['base', 'nope']));
    expect(undeclared.code).toBe(PROJECT_TYPE_REGISTRY_INVALID);
    expect(undeclared.declaration).toBe('demo');
    const open = refusal(() => reg.assertTypeCapabilities('demo', ['extra']));
    expect(open.declaration).toBe('demo');
    expect(() => reg.assertTypeCapabilities('demo', ['base', 'extra'])).not.toThrow();
    expect(() => reg.assertTypeCapabilities('empty', [])).not.toThrow();
  });

  it('a project capability set answers whether requirements are met', () => {
    const caps = projectCapabilitySet(['entities', 'briefs']);
    expect(satisfies(caps, ['entities'])).toBe(true);
    expect(satisfies(caps, ['entities', 'briefs'])).toBe(true);
    expect(satisfies(caps, ['skill-exposure'])).toBe(false);
    expect(satisfies(caps, undefined)).toBe(true);
  });
});

/**
 * 2.1.115 — M65 `x2soqpwu`: `code-write` no longer brings the `implementations`
 * root kind. No root kind names the capability, so the agent turn's deny-list
 * of a `code-write` project holds no `.claude4spec/implementations` directory.
 */
describe('M65 — code-write brings no root kind (2.1.115)', () => {
  let cwd: string;
  const implDir = () => path.join(cwd, '.claude4spec', 'implementations');
  beforeEach(() => {
    cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-caps-impl-')));
  });
  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('no root kind is gated by code-write: the registry of a code-write project adds no root beyond code-root’s', () => {
    expect(Object.values(KIND_DECLARATIONS).some((d) => d.capability === 'code-write')).toBe(false);
    expect(Object.keys(KIND_DECLARATIONS)).not.toContain('implementations');
    expect(registryList([], projectCapabilitySet(['code-root', 'code-write'])).map((r) => r.id)).toEqual(
      registryList([], projectCapabilitySet(['code-root'])).map((r) => r.id),
    );
  });

  it('with or without code-write the deny-list has no .claude4spec/implementations directory', () => {
    for (const caps of [
      projectCapabilitySet(['code-root', 'code-write']),
      projectCapabilitySet(['code-root']),
      projectCapabilitySet(['pages', 'entities', 'briefs']),
      undefined,
    ]) {
      const scope = resolveAgentExecutionScope({ cwd, roots: [], capabilities: caps });
      expect(scope.disallowedPaths).not.toContain(implDir());
      expect(scope.claudeSandbox.filesystem.denyRead).not.toContain(implDir());
      expect(registryList([], caps).some((r) => r.kind === 'implementations')).toBe(false);
    }
  });
});
