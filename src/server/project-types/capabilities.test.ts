import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveAgentExecutionScope } from '../services/agent-execution-scope.js';
import { registryList, KIND_DECLARATIONS } from '../../shared/root-kinds.js';
import {
  HOST_SUBJECT_DECLARATIONS,
  HOST_SWITCH_DECLARATIONS,
  PROJECT_TYPE_REGISTRY_INVALID,
  ProjectTypeRegistryError,
  SUBJECT_REGISTRY_INVALID,
  SubjectRegistryError,
  buildCapabilityRegistry,
  buildSubjectRegistry,
  hostCapabilityRegistry,
  hostSubjectRegistry,
  fitsWithin,
  parseRequirement,
  projectCapabilitySet,
  requirementAnd,
  satisfies,
  type SubjectDeclaration,
  type SwitchDeclaration,
} from './capabilities.js';

/** Runs `fn`, expecting a start-time type/switch registry refusal; returns it. */
function refusal(fn: () => unknown): ProjectTypeRegistryError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ProjectTypeRegistryError);
    return err as ProjectTypeRegistryError;
  }
  throw new Error('expected a PROJECT_TYPE_REGISTRY_INVALID refusal, got none');
}

/** Runs `fn`, expecting a start-time subject registry refusal; returns it. */
function subjectRefusal(fn: () => unknown): SubjectRegistryError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(SubjectRegistryError);
    return err as SubjectRegistryError;
  }
  throw new Error('expected a SUBJECT_REGISTRY_INVALID refusal, got none');
}

const subj = (over: Partial<SubjectDeclaration> & { id: string }): SubjectDeclaration => ({
  owner: 'MX',
  scope: 'project',
  root: null,
  artifact: false,
  inEveryType: false,
  requires: [],
  ...over,
});

describe('L24 / M77 — subject registry (2.2.8)', () => {
  it('the host registry holds the 18 subjects of the brief §1.2 table (2.2.30: + workflow-run-states), in order, with owner, scope, root, artifact, inEveryType and requires', () => {
    const reg = hostSubjectRegistry();
    expect(reg.list().map((s) => [s.id, s.owner, s.scope, s.root, s.artifact, s.inEveryType, s.requires])).toEqual([
      ['pages', 'M02', 'project', 'pages', false, false, []],
      ['entities', 'M13', 'project', 'entities', false, false, ['pages']],
      ['plans', 'M10', 'project', 'plans', true, false, []],
      ['briefs', 'M21', 'project', 'briefs', true, false, []],
      ['patches', 'M23', 'project', 'patches', true, false, ['pages']],
      ['releases', 'M17', 'project', 'releases', false, true, []],
      ['skills', 'M52', 'project', 'skills', false, true, []],
      ['sources', 'M62', 'project', 'sources', false, false, []],
      ['commands', 'M68', 'project', null, false, false, []],
      ['workflow', 'M70', 'project', 'workflow', false, false, []],
      ['workflow-runs', 'M66', 'project', 'workflow-runs', false, true, []],
      ['workflow-run-states', 'M66', 'project', null, false, true, []],
      ['threads', 'M05', 'project', null, false, true, []],
      ['consultations', 'M11', 'project', null, false, true, []],
      ['projects', 'M31', 'workspace', null, false, true, []],
      ['remote-runs', 'M55', 'workspace', null, false, true, []],
      ['shadows', 'M56', 'workspace', null, false, true, []],
      ['host', 'M77', 'host', null, false, true, []],
    ]);
    expect(HOST_SUBJECT_DECLARATIONS).toHaveLength(18);
    expect(reg.artifacts()).toEqual(['plans', 'briefs', 'patches']);
  });

  it('the removed capabilities are neither subjects nor switches', () => {
    const reg = hostCapabilityRegistry();
    for (const gone of ['code-root', 'code-write', 'cross-project-read', 'cross-project-transagent', 'workflow-dispatch', 'run-commands']) {
      expect(reg.has(gone), gone).toBe(false);
    }
  });

  it('every subject with a root names a declared root kind of the same id', () => {
    for (const s of hostSubjectRegistry().list()) {
      if (s.root === null) continue;
      expect(s.root).toBe(s.id);
      expect(Object.keys(KIND_DECLARATIONS)).toContain(s.root);
    }
  });

  it('an id that is not kebab-case, or a duplicate id, is SUBJECT_REGISTRY_INVALID naming the declaration', () => {
    const bad = subjectRefusal(() => buildSubjectRegistry([subj({ id: 'Bad_Id' })]));
    expect(bad.code).toBe(SUBJECT_REGISTRY_INVALID);
    expect(bad.declaration).toBe('Bad_Id');
    const dup = subjectRefusal(() => buildSubjectRegistry([subj({ id: 'things' }), subj({ id: 'things', owner: 'MY' })]));
    expect(dup.declaration).toBe('things');
    expect(dup.message).toContain(SUBJECT_REGISTRY_INVALID);
  });

  it('`host` is reserved for the host subject', () => {
    expect(subjectRefusal(() => buildSubjectRegistry([subj({ id: 'host' })])).declaration).toBe('host');
    expect(subjectRefusal(() => buildSubjectRegistry([subj({ id: 'machines', scope: 'host', inEveryType: true })])).declaration).toBe(
      'machines',
    );
  });

  it('a broken root back-pointer is refused', () => {
    // a root kind that does not exist
    expect(subjectRefusal(() => buildSubjectRegistry([subj({ id: 'ghosts', root: 'ghosts' as never })])).declaration).toBe('ghosts');
    // a root kind whose id differs from the subject's
    expect(subjectRefusal(() => buildSubjectRegistry([subj({ id: 'docs', root: 'pages' })])).declaration).toBe('docs');
    // a root kind pointing back at another subject
    const kinds = { pages: { subject: 'other' } };
    expect(subjectRefusal(() => buildSubjectRegistry([subj({ id: 'pages', root: 'pages' })], { kinds })).declaration).toBe('pages');
    // a kind pointing at a subject without that root
    const pointing = { pages: { subject: 'pages' }, briefs: { subject: 'pages' } };
    expect(() => buildSubjectRegistry([subj({ id: 'pages', root: 'pages' })], { kinds: pointing })).toThrow(SubjectRegistryError);
  });

  it('artifact without a root, a workspace subject outside every type, and requires on an inEveryType subject are refused', () => {
    expect(subjectRefusal(() => buildSubjectRegistry([subj({ id: 'things', artifact: true })])).declaration).toBe('things');
    const outside = subjectRefusal(() => buildSubjectRegistry([subj({ id: 'things', scope: 'workspace' })]));
    expect(outside.declaration).toBe('things');
    expect(outside.message).toContain('a workspace subject must have inEveryType: yes');
    expect(
      subjectRefusal(() => buildSubjectRegistry([subj({ id: 'base' }), subj({ id: 'things', inEveryType: true, requires: ['base'] })]))
        .declaration,
    ).toBe('things');
  });

  it('an inEveryType subject as a requirement, an unknown requirement and a requirement cycle are refused', () => {
    expect(
      subjectRefusal(() => buildSubjectRegistry([subj({ id: 'always', inEveryType: true }), subj({ id: 'things', requires: ['always'] })]))
        .declaration,
    ).toBe('things');
    const unknown = subjectRefusal(() => buildSubjectRegistry([subj({ id: 'things', requires: ['ghost'] })]));
    expect(unknown.declaration).toBe('things');
    expect(unknown.message).toContain('ghost');
    // a switch name is a valid requirement
    expect(() => buildSubjectRegistry([subj({ id: 'things', requires: ['multi-root'] })])).not.toThrow();
    const cycle = subjectRefusal(() =>
      buildSubjectRegistry([subj({ id: 'alphas', requires: ['betas'] }), subj({ id: 'betas', requires: ['alphas'] })]),
    );
    expect(['alphas', 'betas']).toContain(cycle.declaration);
    expect(cycle.message).toMatch(/cycle/);
  });
});

describe('M57 L19 — switch registry (2.2.8)', () => {
  it('the host switches: multi-root (M01, —) and skill-exposure (M52, requires pages)', () => {
    expect(hostCapabilityRegistry().switches().map((s) => [s.name, s.owner, s.requires])).toEqual([
      ['multi-root', 'M01', []],
      ['skill-exposure', 'M52', ['pages']],
    ]);
    expect(HOST_SWITCH_DECLARATIONS).toHaveLength(2);
  });

  it('[ac:ac-deklaracje-mozliwosci-tworzace-cykl-z] switch requirements forming a cycle are refused with PROJECT_TYPE_REGISTRY_INVALID naming the declaration', () => {
    const cyclic: SwitchDeclaration[] = [
      { name: 'alpha', owner: 'MX', requires: ['beta'] },
      { name: 'beta', owner: 'MY', requires: ['gamma'] },
      { name: 'gamma', owner: 'MZ', requires: ['alpha'] },
    ];
    const err = refusal(() => buildCapabilityRegistry(cyclic));
    expect(err.code).toBe(PROJECT_TYPE_REGISTRY_INVALID);
    expect(['alpha', 'beta', 'gamma']).toContain(err.declaration);
    expect(err.message).toMatch(/cycle/);
    const self = refusal(() => buildCapabilityRegistry([{ name: 'solo', owner: 'MX', requires: ['solo'] }]));
    expect(self.declaration).toBe('solo');
    expect(() =>
      buildCapabilityRegistry([
        { name: 'alpha', owner: 'MX', requires: ['beta'] },
        { name: 'beta', owner: 'MY', requires: ['pages'] },
      ]),
    ).not.toThrow();
  });

  it('a name declared twice, a name equal to a subject id, an undeclared requirement or an inEveryType requirement is refused', () => {
    expect(
      refusal(() =>
        buildCapabilityRegistry([
          { name: 'flag', owner: 'M21', requires: [] },
          { name: 'flag', owner: 'M99', requires: [] },
        ]),
      ).declaration,
    ).toBe('flag');
    expect(refusal(() => buildCapabilityRegistry([{ name: 'pages', owner: 'M99', requires: [] }])).declaration).toBe('pages');
    const ghost = refusal(() => buildCapabilityRegistry([{ name: 'flag', owner: 'M21', requires: ['ghost'] }]));
    expect(ghost.message).toContain('ghost');
    expect(refusal(() => buildCapabilityRegistry([{ name: 'flag', owner: 'M21', requires: ['threads'] }])).declaration).toBe('flag');
  });

  it('a type names only declared, non-inEveryType subjects and switches, closed under requirements', () => {
    const reg = hostCapabilityRegistry();
    expect(refusal(() => reg.assertTypeCapabilities('demo', ['pages', 'nope'])).declaration).toBe('demo');
    expect(refusal(() => reg.assertTypeCapabilities('demo', ['pages', 'skills'])).declaration).toBe('demo');
    expect(refusal(() => reg.assertTypeCapabilities('demo', ['entities'])).declaration).toBe('demo');
    expect(refusal(() => reg.assertTypeCapabilities('demo', ['skill-exposure'])).declaration).toBe('demo');
    expect(() => reg.assertTypeCapabilities('demo', ['pages', 'entities', 'skill-exposure'])).not.toThrow();
    expect(() => reg.assertTypeCapabilities('empty', [])).not.toThrow();
  });

  it('a requirement names only subjects and switches, never an inEveryType subject or a cell', () => {
    const reg = hostCapabilityRegistry();
    expect(() => reg.assertRequirement('M64', ['sources'])).not.toThrow();
    expect(refusal(() => reg.assertRequirement('M99', ['threads'])).declaration).toBe('M99');
    expect(refusal(() => reg.assertRequirement('M99', ['pages:read'])).declaration).toBe('M99');
  });

  it('the Capability Model = the type\'s subjects + every inEveryType subject + the type\'s switches', () => {
    const model = hostCapabilityRegistry().modelOf(['sources', 'briefs', 'commands', 'multi-root']);
    for (const s of ['sources', 'briefs', 'commands', 'multi-root', 'releases', 'skills', 'workflow-runs', 'workflow-run-states', 'threads', 'consultations', 'projects', 'remote-runs', 'shadows', 'host']) {
      expect(model.has(s), s).toBe(true);
    }
    expect(model.has('pages')).toBe(false);
    expect(Object.isFrozen(model)).toBe(true);
  });

  it('a project capability set answers whether requirements are met', () => {
    const caps = projectCapabilitySet(['entities', 'briefs']);
    expect(satisfies(caps, ['entities'])).toBe(true);
    expect(satisfies(caps, ['entities', 'briefs'])).toBe(true);
    expect(satisfies(caps, ['skill-exposure'])).toBe(false);
    expect(satisfies(caps, undefined)).toBe(true);
  });
});

describe('L19 `5r0h4h6i` — the requirement grammar (2.2.26)', () => {
  it('parses `+` groups joined by `|`, `+` binding tighter; `—` and empty are no requirement', () => {
    expect(parseRequirement('pages')).toEqual([['pages']]);
    expect(parseRequirement('pages | sources')).toEqual([['pages'], ['sources']]);
    expect(parseRequirement('sources + briefs | pages')).toEqual([['sources', 'briefs'], ['pages']]);
    expect(parseRequirement(' sources+commands+briefs ')).toEqual([['sources', 'commands', 'briefs']]);
    expect(parseRequirement('—')).toEqual([]);
    expect(parseRequirement('')).toEqual([]);
  });

  it('[ac:ac-wymaganie-ktore-nie-parsuje-sie-w-gra] refuses an empty alternative or item, parentheses and items without an operator', () => {
    for (const bad of ['pages ||', '+ sources', '| pages', 'pages +', 'pages + + sources', '(pages | sources)', 'pages sources', 'pages | —']) {
      expect(() => parseRequirement(bad), bad).toThrow(/does not parse/);
    }
  });

  it('satisfies: a set meets a requirement when it contains some group in full; the array form is one group', () => {
    const caps = projectCapabilitySet(['sources', 'briefs']);
    expect(satisfies(caps, 'pages | sources')).toBe(true);
    expect(satisfies(caps, 'sources + briefs | pages')).toBe(true);
    expect(satisfies(caps, 'sources + commands | pages')).toBe(false);
    expect(satisfies(caps, [['sources', 'commands'], ['briefs']])).toBe(true);
    expect(satisfies(caps, ['sources', 'commands'])).toBe(false);
    expect(satisfies(caps, '—')).toBe(true);
    expect(satisfies(caps, [])).toBe(true);
    expect(satisfies(projectCapabilitySet([]), 'pages | sources')).toBe(false);
  });

  it('fitsWithin: A fits within B when every set meeting B meets A', () => {
    expect(fitsWithin('pages', 'pages + sources')).toBe(true);
    expect(fitsWithin('pages | sources', 'pages')).toBe(true);
    expect(fitsWithin('pages', 'pages | sources')).toBe(false);
    expect(fitsWithin('pages | sources', 'sources + briefs | pages')).toBe(true);
    expect(fitsWithin('sources + briefs', 'sources + briefs | pages')).toBe(false);
    expect(fitsWithin('—', 'pages')).toBe(true);
    expect(fitsWithin('—', '—')).toBe(true);
    expect(fitsWithin('pages', '—')).toBe(false);
    expect(fitsWithin(['pages'], ['pages', 'sources'])).toBe(true);
  });

  it('requirementAnd: the conjunction of two requirements', () => {
    expect(requirementAnd(['sources'], 'briefs | pages')).toEqual([['sources', 'briefs'], ['sources', 'pages']]);
    expect(requirementAnd([], '—')).toEqual([]);
    expect(requirementAnd(['pages'], [])).toEqual([['pages']]);
  });

  it('[section:rgkqgr2b] a cycle running through one alternative only is refused with PROJECT_TYPE_REGISTRY_INVALID', () => {
    const err = refusal(() =>
      buildCapabilityRegistry([
        ...HOST_SWITCH_DECLARATIONS,
        { name: 'alpha', owner: 'MX', requires: 'pages | beta' },
        { name: 'beta', owner: 'MY', requires: 'sources + alpha' },
      ]),
    );
    expect(err.code).toBe(PROJECT_TYPE_REGISTRY_INVALID);
    expect(['alpha', 'beta']).toContain(err.declaration);
    expect(err.message).toMatch(/cycle/);
    expect(() =>
      buildCapabilityRegistry([
        ...HOST_SWITCH_DECLARATIONS,
        { name: 'alpha', owner: 'MX', requires: 'pages | beta' },
        { name: 'beta', owner: 'MY', requires: 'sources' },
      ]),
    ).not.toThrow();
  });

  it('a switch requirement that does not parse, or names an undeclared item in any group, is refused naming the switch', () => {
    const unparsable = refusal(() => buildCapabilityRegistry([{ name: 'flag', owner: 'MX', requires: 'pages ||' }]));
    expect(unparsable.declaration).toBe('flag');
    expect(unparsable.message).toContain('does not parse');
    const ghost = refusal(() => buildCapabilityRegistry([{ name: 'flag', owner: 'MX', requires: 'pages | ghost' }]));
    expect(ghost.declaration).toBe('flag');
    expect(ghost.message).toContain('ghost');
  });

  it('a type\'s set meets an alternative requirement of its switch when it holds any group', () => {
    const reg = buildCapabilityRegistry([...HOST_SWITCH_DECLARATIONS, { name: 'flag', owner: 'MX', requires: 'pages | sources + briefs' }]);
    expect(() => reg.assertTypeCapabilities('a', ['pages', 'flag'])).not.toThrow();
    expect(() => reg.assertTypeCapabilities('b', ['sources', 'briefs', 'flag'])).not.toThrow();
    const unmet = refusal(() => reg.assertTypeCapabilities('c', ['sources', 'flag']));
    expect(unmet.declaration).toBe('c');
    expect(unmet.message).toContain('pages | sources + briefs');
  });
});

/**
 * 2.1.115 — M65 `x2soqpwu`: brief implementation brings no root kind. 2.2.8:
 * the capability `code-write` is gone; the subjects `sources` + `commands` +
 * `briefs` admit it, and `commands` has no root — so the deny-list holds no
 * `.claude4spec/implementations` directory either way.
 */
describe('M65 — brief implementation brings no root kind', () => {
  let cwd: string;
  const implDir = () => path.join(cwd, '.claude4spec', 'implementations');
  beforeEach(() => {
    cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-caps-impl-')));
  });
  afterEach(() => {
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('no root kind is gated by `commands`: the registry of a project with it adds no root beyond `sources`’', () => {
    expect(Object.values(KIND_DECLARATIONS).some((d) => d.subject === 'commands')).toBe(false);
    expect(Object.keys(KIND_DECLARATIONS)).not.toContain('implementations');
    expect(registryList([], projectCapabilitySet(['sources', 'commands', 'briefs'])).map((r) => r.id)).toEqual(
      registryList([], projectCapabilitySet(['sources', 'briefs'])).map((r) => r.id),
    );
  });

  it('with or without brief implementation the deny-list has no .claude4spec/implementations directory', () => {
    for (const caps of [
      projectCapabilitySet(['sources', 'commands', 'briefs']),
      projectCapabilitySet(['sources']),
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
