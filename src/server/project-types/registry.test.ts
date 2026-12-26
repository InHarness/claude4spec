import { describe, expect, it } from 'vitest';
import {
  buildCapabilityRegistry,
  hostCapabilityRegistry,
  HOST_SWITCH_DECLARATIONS,
  ProjectTypeRegistryError,
} from './capabilities.js';
import {
  buildProjectTypeRegistry,
  hostProjectTypeRegistry,
  typeItemsOf,
  type CellMode,
  type ProjectTypeCapabilities,
  type ProjectTypeEntry,
} from './registry.js';
import { HOST_PROJECT_TYPE_ENTRIES } from './entries.js';
import { FieldRegistry } from '../settings/field-registry.js';
import { buildFieldRegistry } from '../settings/registry.js';
import { DEFAULT_PROJECT_TYPE, effectiveCellMode } from '../config.js';
import { relationAdmits } from '../access/evaluate.js';
import { fillStarterPlaceholders } from '../workspace/bootstrap.js';
import { COMMON_ONBOARDING_STEPS } from '../../shared/onboarding-steps.js';
import { cellModeOf } from '../../shared/project-types.js';

/** The `promptDescription` of each `project-type-entry` record, keyed by type slug, verbatim (2.2.36). */
const PROMPT_DESCRIPTION = {
  spec:
    'You are the agent of this Specification project: you answer for this specification — what it says, and how it changes. A Specification describes a system in markdown pages and structured entities, so that people and agents can build and change that system from one source of truth. Pages carry the prose; entities carry the shapes that pages reference. Changes to the specification are released; codebase projects that declare it read the released changes and write and implement briefs on their side. What comes back here are patches: proposals to change the specification, each tied to the release it was raised against.',
  codebase:
    'You are the agent of this Codebase project: you work with its code and with the specifications it declares. Its content is one or more code roots and the git history of their repository. The specifications it follows live in other projects, and its code is held to their released changes. Code changes here come only from implementing a brief: briefs live in this project, and a brief implementation run a person starts commits step by step on the current branch. Releases of this project carry the code.',
  workflow:
    "You are the agent of this Workflow project: you work on one workflow description, a JSON graph of agent steps kept in a single file. Other projects of this workspace run only the description from this project's latest release, never the working copy, so an edit changes nothing that runs until the next release. A release is created only with a person's consent.",
  skill:
    'You are the agent of this Skill project: you answer for one package of instructions that agents of other projects in this workspace load and follow. The pages of this project, as a whole, are that package. The entry page is what an agent reads first when the skill is loaded; every other page is a subfile the entry page may point to. Every page is written for the agent that will follow it, not for a human reader of a specification.',
  'writing-style':
    "You are the agent of this Writing Style project: you answer for one writing style that other projects of this workspace can select as binding on everything their agent writes. The pages of this project, as a whole, are that style. The entry page is what an agent reads first when the style is active; every other page is a subfile — a workflow, a template, a checklist — that the entry page routes to. Every page is a rule an agent will follow in someone else's specification.",
};

/** The `startTemplate` of the `project-type-entry` record `spec`, verbatim (2.2.36). */
const SPEC_START_TEMPLATE =
  '---\ntitle: "Welcome"\norder: 0\n---\n\n# Welcome to your specification\n\nStart by creating pages in the sidebar, or use the chat to generate content with AI assistance.\n\n## Quick start\n\n1. Create pages in **Pages** sidebar\n2. Define entities (Endpoints, DTOs) in **Entities** sidebar\n3. Reference entities in pages using slash commands (`/mention`, `/element`)\n4. Use **Chat** to get AI help writing your specification\n';

/** The `startTemplate` of the `project-type-entry` records `skill` and `writing-style`, keyed by type slug, verbatim (2.2.36). */
const START_TEMPLATE = {
  skill:
    '---\ntitle: "{skill.name}"\norder: 0\n---\n\n# {skill.name}\n\n{skill.description}\n\nThis page is the entry of the skill: an agent that loads `{skill.name}` reads it first.\n\n## When to use\n\nDescribe the situations in which an agent should load this skill.\n\n## Procedure\n\n1. Write the steps the agent follows.\n2. Point to subpages for longer parts — every other page of this project is a file of the skill package.\n\n## Files\n\nList the subpages the procedure points to.\n',
  'writing-style':
    '---\ntitle: "{skill.name}"\norder: 0\n---\n\n# {skill.name}\n\n{skill.description}\n\nThis page is the entry of the writing style: a project that selects `{skill.name}` binds its agent to it, and the agent reads this page before its first write.\n\n## Conventions\n\nState the rules every page written in this style follows.\n\n## Route\n\n| The task | Workflow |\n| --- | --- |\n| describe the kind of task | point to the subpage that carries its rules |\n\n## Files\n\nList the workflows, templates and checklists the route points to.\n',
};

const deps = () => ({ capabilities: hostCapabilityRegistry(), fields: buildFieldRegistry() });

/** 2.2.8: an entry's capabilities — subjects, switches and modes towards others. */
const caps = (
  subjects: readonly string[] = [],
  switches: readonly string[] = [],
  others: Record<string, CellMode> = {},
): ProjectTypeCapabilities => ({ subjects, switches, others });

/** The modes every host type carries (M58, M59, M60, M61, M69); 2.2.30: + `workflow-run-states:read` open. */
const COMMON_OTHERS: Record<string, CellMode> = {
  'consultations:dispatch': 'open',
  'workflow:dispatch': 'open',
  'workflow-run-states:read': 'open',
  'skills:read': 'pick',
};

const entry = (over: Partial<ProjectTypeEntry> = {}): ProjectTypeEntry => ({
  slug: 'x-type',
  name: 'X',
  description: 'd',
  position: 10,
  icon: 'Circle',
  railLabel: 'X',
  promptDescription: 'p',
  capabilities: caps(),
  onboarding: null,
  starterContent: null,
  ...over,
});

function refusal(fn: () => unknown): ProjectTypeRegistryError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ProjectTypeRegistryError);
    expect((err as ProjectTypeRegistryError).code).toBe('PROJECT_TYPE_REGISTRY_INVALID');
    return err as ProjectTypeRegistryError;
  }
  throw new Error('expected a PROJECT_TYPE_REGISTRY_INVALID refusal, got none');
}

describe('M57 L20 — the host project-type registry (2.1.77)', () => {
  it('holds the entries of M58, M61, M59, M60, M69, M76 ascending by position with their identity and capability sets (2.1.86, 2.1.89, 2.1.150)', () => {
    const reg = hostProjectTypeRegistry();
    expect(reg.list().map((e) => [e.slug, e.name, e.description, e.icon, e.railLabel, e.capabilities])).toEqual([
      [
        'spec',
        'Specification',
        'Describe a system in pages and structured entities and release changes for codebase projects to implement.',
        'BookOpen',
        'Specs',
        // 2.2.8 (brief §1.4, M58 `5ylk3vu8`): subjects `pages`, `entities`, `plans`, `patches`; switch `multi-root`.
        // `workflow-dispatch` is gone from every type: it is the cell `workflow:dispatch`.
        caps(['pages', 'entities', 'plans', 'patches'], ['multi-root'], COMMON_OTHERS),
      ],
      [
        'codebase',
        'Codebase',
        'Browse one or more code directories, let agents of other projects ask about it, write briefs from released specification changes or from a conversation, and implement them.',
        'Code',
        'Code',
        // 2.2.8 (M61 `ed29txvc`): `code-root` → `sources`, `code-write` gone (brief implementation = `sources` + `commands` + `briefs`).
        caps(['sources', 'briefs', 'commands'], ['multi-root'], {
          ...COMMON_OTHERS,
          'releases:read': 'pick',
          'patches:write': 'pick',
        }),
      ],
      [
        'skill',
        'Skill',
        'Write one package of instructions for agents and expose it to the other projects of this workspace.',
        'Sparkles',
        'Skills',
        caps(['pages', 'plans', 'patches'], ['skill-exposure'], COMMON_OTHERS),
      ],
      [
        'writing-style',
        'Writing Style',
        'Write a writing style that other projects of this workspace can select for their agent.',
        'PenLine',
        'Styles',
        caps(['pages', 'plans', 'patches'], ['skill-exposure'], COMMON_OTHERS),
      ],
      [
        'workflow',
        'Workflow',
        'Author one workflow: a graph of agent steps that other projects in the workspace can run.',
        'Workflow',
        'Workflows',
        caps(['workflow'], [], COMMON_OTHERS),
      ],
      [
        'agent',
        'Agent',
        'Orchestrate the projects you connect to it: its agent reads them and dispatches turns and workflow runs to them.',
        'Bot',
        'Agents',
        // 2.2.18 (M76 `1ktdyl10`): its own modes towards others.
        caps(['pages', 'entities', 'plans'], [], {
          'pages:read': 'pick',
          'entities:read': 'pick',
          'threads:dispatch': 'pick',
          'workflow-runs:dispatch': 'pick',
          'skills:read': 'pick',
          'consultations:dispatch': 'open',
          'workflow:dispatch': 'open',
          'workflow-run-states:read': 'open',
        }),
      ],
    ]);
    expect(reg.list().map((e) => e.position)).toEqual([10, 20, 30, 40, 50, 60]);
    // The config default names a registered type.
    expect(reg.has(DEFAULT_PROJECT_TYPE)).toBe(true);
    expect(reg.get('spec')!.onboarding).toBeNull();
  });

  it('[section:7w38upm7] 2.2.30 — every one of the six types has `workflow-run-states:read` open in `others`; `workflow-runs:read` keeps its modes; a relation deny turns the new cell off toward one target', () => {
    const reg = hostProjectTypeRegistry();
    expect(reg.list().map((e) => e.slug)).toEqual(['spec', 'codebase', 'skill', 'writing-style', 'workflow', 'agent']);
    for (const e of reg.list()) {
      const others = e.capabilities.others;
      expect(others['workflow-run-states:read'], e.slug).toBe('open');
      expect(cellModeOf(others, 'workflow-run-states', 'read'), e.slug).toBe('open');
      // No type opens the run's content (diff, input): `workflow-runs:read` is not listed, so `none`.
      expect(others['workflow-runs:read'], e.slug).toBeUndefined();
      expect(cellModeOf(others, 'workflow-runs', 'read'), e.slug).toBe('none');
      // Like any project-scoped open cell, a deny entry turns it off toward the chosen target only.
      expect(effectiveCellMode(others, 'workflow-run-states', 'read', { deny: ['workflow-run-states:read'] })).toBe('pick');
      const source = {
        id: 'src',
        capabilities: new Set(e.capabilities.subjects),
        others,
        access: { p2: { deny: ['workflow-run-states:read'] } },
      };
      expect(relationAdmits(source, 'p2', 'workflow-run-states', 'read'), e.slug).toBe(false);
      expect(relationAdmits(source, 'p3', 'workflow-run-states', 'read'), e.slug).toBe(true);
    }
    expect(cellModeOf(reg.get('agent')!.capabilities.others, 'workflow-runs', 'read')).toBe('none');
  });

  it('[entity:spec] the Specification entry carries the type record\'s promptDescription verbatim as its prompt description', () => {
    expect(hostProjectTypeRegistry().get('spec')!.promptDescription).toBe(PROMPT_DESCRIPTION.spec);
  });

  it('[entity:codebase] the Codebase entry carries the type record\'s promptDescription verbatim as its prompt description', () => {
    expect(hostProjectTypeRegistry().get('codebase')!.promptDescription).toBe(PROMPT_DESCRIPTION.codebase);
  });

  it('[ac-projekt-zarejestrowany-jako-codebase] the `briefs` subject moved from Specification to Codebase and requires nothing (2.1.121)', () => {
    const reg = hostProjectTypeRegistry();
    expect(reg.get('spec')!.capabilities.subjects).not.toContain('briefs');
    expect(reg.get('codebase')!.capabilities.subjects).toContain('briefs');
    expect(hostCapabilityRegistry().get('briefs')!.requires).toEqual([]);
  });

  it('[ac:ac-typ-workflow-stoi-na-liscie-typow-pro] 2.1.150: `workflow` stands right after `writing-style` on the type list', () => {
    const slugs = hostProjectTypeRegistry().cards().map((c) => c.slug);
    expect(slugs.indexOf('workflow')).toBe(slugs.indexOf('writing-style') + 1);
  });

  it('[ac:ac-typ-skill-stoi-na-liscie-typow-projek] 2.1.150: `skill` stands right after `codebase` on the type list', () => {
    const slugs = hostProjectTypeRegistry().cards().map((c) => c.slug);
    expect(slugs.indexOf('skill')).toBe(slugs.indexOf('codebase') + 1);
  });

  it('[ac:ac-typ-writing-style-stoi-na-liscie-typo] 2.1.150: `writing-style` stands right after `skill` on the type list', () => {
    const slugs = hostProjectTypeRegistry().cards().map((c) => c.slug);
    expect(slugs.indexOf('writing-style')).toBe(slugs.indexOf('skill') + 1);
  });

  it('[entity:workflow] the Workflow entry carries the type record\'s promptDescription verbatim as its prompt description', () => {
    expect(hostProjectTypeRegistry().get('workflow')!.promptDescription).toBe(PROMPT_DESCRIPTION.workflow);
  });

  it('[ac:ac-aktywacja-projektu-typu-workflow-nie] [entity:workflow] the Workflow entry has no starter content (the type record\'s startTemplate is null) and no type onboarding steps', () => {
    const wf = hostProjectTypeRegistry().get('workflow')!;
    expect(wf.starterContent).toBeNull();
    expect(wf.onboarding).toBeNull();
  });

  it('[entity:skill] the Skill entry carries the type record\'s promptDescription verbatim as its prompt description', () => {
    expect(hostProjectTypeRegistry().get('skill')!.promptDescription).toBe(PROMPT_DESCRIPTION.skill);
  });

  it('[entity:writing-style] the Writing Style entry carries the type record\'s promptDescription verbatim as its prompt description', () => {
    expect(hostProjectTypeRegistry().get('writing-style')!.promptDescription).toBe(PROMPT_DESCRIPTION['writing-style']);
  });

  it('[entity:spec] the Specification starter content is the type record\'s startTemplate verbatim, at pages/index.md, with no placeholders and no entry keys; the entry has no type onboarding steps', () => {
    const spec = hostProjectTypeRegistry().get('spec')!;
    expect(spec.onboarding).toBeNull();
    const starter = spec.starterContent!;
    expect(starter.template).toBe(SPEC_START_TEMPLATE);
    expect(starter.path).toBe('index.md');
    expect(starter.entryKeys).toEqual([]);
    expect(starter.template).not.toMatch(/\{[A-Za-z][\w.-]*\}/);
  });

  it('[entity:skill] the Skill starter content is the type record\'s startTemplate verbatim, at pages/index.md, its placeholders filled from skill.name/skill.description, skill.entry pointing at it', () => {
    const starter = hostProjectTypeRegistry().get('skill')!.starterContent!;
    expect(starter.template).toBe(START_TEMPLATE.skill);
    expect(starter.path).toBe('index.md');
    expect(starter.entryKeys).toEqual(['skill.entry']);
    const filled = fillStarterPlaceholders(starter.template, { skill: { name: 'my-skill', description: 'Does X.' } });
    expect(filled).toBe(
      START_TEMPLATE.skill.replaceAll('{skill.name}', 'my-skill').replaceAll('{skill.description}', 'Does X.'),
    );
  });

  it('[entity:writing-style] the Writing Style starter content is the type record\'s startTemplate verbatim, at pages/index.md, its placeholders filled from skill.name/skill.description, skill.entry pointing at it', () => {
    const starter = hostProjectTypeRegistry().get('writing-style')!.starterContent!;
    expect(starter.template).toBe(START_TEMPLATE['writing-style']);
    expect(starter.path).toBe('index.md');
    expect(starter.entryKeys).toEqual(['skill.entry']);
    const filled = fillStarterPlaceholders(starter.template, { skill: { name: 'terse', description: 'Short sentences.' } });
    expect(filled).toBe(
      START_TEMPLATE['writing-style'].replaceAll('{skill.name}', 'terse').replaceAll('{skill.description}', 'Short sentences.'),
    );
  });

  it('the wizard has the four common steps of M16 in order, and the Skill / Writing Style entries carry their detail step after Project name with the skill.* type keys', () => {
    expect(COMMON_ONBOARDING_STEPS.map((s) => s.name)).toEqual(['Project name', 'Writing style', 'Languages', 'Pages directory']);
    const reg = hostProjectTypeRegistry();
    for (const [slug, title] of [
      ['skill', 'Skill details'],
      ['writing-style', 'Style details'],
    ] as const) {
      const onboarding = reg.get(slug)!.onboarding!;
      expect(onboarding.typeKeys).toEqual(['skill.name', 'skill.description']);
      expect(onboarding.steps).toHaveLength(1);
      expect(onboarding.steps[0]).toMatchObject({
        title,
        position: { relation: 'after', commonStep: 'Project name' },
        writes: ['skill.name', 'skill.description'],
        replaces: null,
      });
    }
  });

  it('the order is ascending by position, whatever the registration order (2.1.86)', () => {
    const forward = buildProjectTypeRegistry(HOST_PROJECT_TYPE_ENTRIES, deps());
    const reversed = buildProjectTypeRegistry([...HOST_PROJECT_TYPE_ENTRIES].reverse(), deps());
    expect(reversed.cards()).toEqual(forward.cards());
    expect(forward.cards().map((c) => c.slug)).toEqual(['spec', 'codebase', 'skill', 'writing-style', 'workflow', 'agent']);
    const custom = buildProjectTypeRegistry(
      [entry({ slug: 'c', position: 30 }), entry({ slug: 'a', position: 10 }), entry({ slug: 'b', position: 15 })],
      deps(),
    );
    expect(custom.list().map((e) => e.slug)).toEqual(['a', 'b', 'c']);
  });

  it('cards() carries only slug, name, user description, icon and rail label (2.1.150)', () => {
    for (const card of hostProjectTypeRegistry().cards()) {
      expect(Object.keys(card).sort()).toEqual(['description', 'icon', 'name', 'railLabel', 'slug']);
    }
  });
});

describe('M57 L20 — entry validation (2.1.77, `91ci7cqx`)', () => {
  it('accepts the host entries', () => {
    expect(() => buildProjectTypeRegistry(HOST_PROJECT_TYPE_ENTRIES, deps())).not.toThrow();
  });

  it('the host entries, `agent` among them, pass every start rule — no subject in every type, no `open` on a cell covering write', () => {
    expect(HOST_PROJECT_TYPE_ENTRIES.map((e) => e.slug)).toContain('agent');
    const vocabulary = hostCapabilityRegistry();
    for (const e of HOST_PROJECT_TYPE_ENTRIES) {
      expect(() => buildProjectTypeRegistry([e], deps()), e.slug).not.toThrow();
      for (const s of e.capabilities.subjects) expect(vocabulary.subjects.get(s)?.inEveryType, `${e.slug}/${s}`).toBe(false);
      for (const [cell, mode] of Object.entries(e.capabilities.others)) {
        const action = cell.split(':')[1];
        if (action === 'write' || action === '*') expect(mode, `${e.slug}/${cell}`).not.toBe('open');
      }
    }
  });

  it('[ac:ac-wpis-typu-projektu-wymieniajacy-przed] a type entry naming a subject in every type stops the start with PROJECT_TYPE_REGISTRY_INVALID, naming the entry', () => {
    const everyType = hostCapabilityRegistry().subjects.inEveryType();
    expect(everyType).toEqual(expect.arrayContaining(['threads', 'releases', 'projects', 'host']));
    for (const s of everyType) {
      const err = refusal(() => buildProjectTypeRegistry([entry({ capabilities: caps([s]) })], deps()));
      expect(err.declaration, s).toBe('x-type');
      expect(err.message, s).toMatch(/^PROJECT_TYPE_REGISTRY_INVALID: x-type/);
    }
    // Also next to the type's own subjects.
    expect(
      refusal(() => buildProjectTypeRegistry([entry({ capabilities: caps(['pages', 'threads']) })], deps())).message,
    ).toContain('every type has');
  });

  it('[ac:ac-wpis-typu-projektu-z-komorka-capabili] a type entry whose `capabilities.others` cell has the action write and the mode open stops the start with PROJECT_TYPE_REGISTRY_INVALID — also through `*:write`, `subject:*` and `*:*`', () => {
    for (const cell of ['patches:write', 'pages:write', '*:write', 'pages:*', '*:*']) {
      const err = refusal(() =>
        buildProjectTypeRegistry([entry({ capabilities: caps([], [], { [cell]: 'open' }) })], deps()),
      );
      expect(err.declaration, cell).toBe('x-type');
      expect(err.message, cell).toContain('at most pick');
    }
    // `pick` and `none` on write are accepted; `open` on read is accepted.
    expect(() =>
      buildProjectTypeRegistry(
        [entry({ capabilities: caps([], [], { 'patches:write': 'pick', '*:write': 'none', 'pages:read': 'open' }) })],
        deps(),
      ),
    ).not.toThrow();
  });

  it('refuses a non-kebab slug', () => {
    expect(refusal(() => buildProjectTypeRegistry([entry({ slug: 'Not_Kebab' })], deps())).declaration).toBe(
      'Not_Kebab',
    );
  });

  it('refuses a duplicate slug, naming it', () => {
    const err = refusal(() => buildProjectTypeRegistry([entry(), entry({ name: 'Y' })], deps()));
    expect(err.declaration).toBe('x-type');
  });

  it('refuses a missing, zero, negative or non-integer position, naming the entry (2.1.86)', () => {
    const missing = { ...entry() } as Partial<ProjectTypeEntry>;
    delete missing.position;
    expect(refusal(() => buildProjectTypeRegistry([missing as ProjectTypeEntry], deps())).declaration).toBe('x-type');
    for (const position of [0, -10, 1.5, Number.NaN]) {
      expect(refusal(() => buildProjectTypeRegistry([entry({ position })], deps())).declaration).toBe('x-type');
    }
  });

  it('[ac:ac-wpis-typu-projektu-z-pusta-ikona-zatr] a type entry with an empty icon stops the start with PROJECT_TYPE_REGISTRY_INVALID, naming the entry (2.1.150)', () => {
    const err = refusal(() => buildProjectTypeRegistry([entry({ icon: '' })], deps()));
    expect(err.declaration).toBe('x-type');
    expect(err.message).toMatch(/^PROJECT_TYPE_REGISTRY_INVALID: x-type/);
    // The icon name is never checked against lucide.
    expect(() => buildProjectTypeRegistry([entry({ icon: 'NoSuchLucideIcon' })], deps())).not.toThrow();
  });

  it('[ac:ac-wpis-typu-projektu-z-pusta-etykieta-s] a type entry with an empty rail label stops the start with PROJECT_TYPE_REGISTRY_INVALID, naming the entry (2.1.150)', () => {
    const err = refusal(() => buildProjectTypeRegistry([entry({ railLabel: '' })], deps()));
    expect(err.declaration).toBe('x-type');
    expect(err.message).toMatch(/^PROJECT_TYPE_REGISTRY_INVALID: x-type/);
  });

  it('[ac:ac-wpis-typu-projektu-z-etykieta-szyny-d] a type entry with a rail label longer than 10 characters stops the start with PROJECT_TYPE_REGISTRY_INVALID; 10 characters are accepted (2.1.150)', () => {
    const err = refusal(() => buildProjectTypeRegistry([entry({ railLabel: 'Elevenchars' })], deps()));
    expect(err.declaration).toBe('x-type');
    expect(err.message).toMatch(/^PROJECT_TYPE_REGISTRY_INVALID: x-type/);
    expect(() => buildProjectTypeRegistry([entry({ railLabel: 'Tenchars10' })], deps())).not.toThrow();
  });

  it('refuses two entries with the same position, naming the second (2.1.86)', () => {
    const err = refusal(() =>
      buildProjectTypeRegistry([entry({ slug: 'a-type' }), entry({ slug: 'b-type', position: 10 })], deps()),
    );
    expect(err.declaration).toBe('b-type');
    expect(() =>
      buildProjectTypeRegistry([entry({ slug: 'a-type' }), entry({ slug: 'b-type', position: 20 })], deps()),
    ).not.toThrow();
  });

  it('refuses an undeclared subject or switch, a subject in every type, and a set not closed under requirements', () => {
    refusal(() => buildProjectTypeRegistry([entry({ capabilities: caps(['nope']) })], deps()));
    refusal(() => buildProjectTypeRegistry([entry({ capabilities: caps([], ['nope']) })], deps()));
    // 2.2.8: a subject in every type is never listed by a type.
    refusal(() => buildProjectTypeRegistry([entry({ capabilities: caps(['threads']) })], deps()));
    // 2.2.8: a subject is never listed as a switch, nor a switch as a subject.
    expect(refusal(() => buildProjectTypeRegistry([entry({ capabilities: caps([], ['workflow']) })], deps())).message).toMatch(
      /is a subject, not a switch/,
    );
    expect(
      refusal(() => buildProjectTypeRegistry([entry({ capabilities: caps(['multi-root']) })], deps())).message,
    ).toMatch(/is a switch, not a subject/);
    // The host subjects require host switches, so the test vocabulary keeps them.
    const vocabulary = buildCapabilityRegistry([
      ...HOST_SWITCH_DECLARATIONS,
      { name: 'a', owner: 'M1', requires: [] },
      { name: 'b', owner: 'M2', requires: ['a'] },
    ]);
    refusal(() =>
      buildProjectTypeRegistry([entry({ capabilities: caps([], ['b']) })], { capabilities: vocabulary, fields: new FieldRegistry() }),
    );
    expect(() =>
      buildProjectTypeRegistry([entry({ capabilities: caps([], ['a', 'b']) })], { capabilities: vocabulary, fields: new FieldRegistry() }),
    ).not.toThrow();
  });

  it('refuses an undeclared type key and a type key whose requirement does not fit the set', () => {
    refusal(() =>
      buildProjectTypeRegistry([entry({ onboarding: { typeKeys: ['no.such'], steps: [] } })], deps()),
    );
    const fields = new FieldRegistry().register({
      key: 'k',
      owner: 't',
      type: 'string',
      default: '',
      effect: 'none',
      resumeLock: false,
      apiWritable: true,
      requires: ['entities'],
    });
    const vocabulary = hostCapabilityRegistry();
    refusal(() =>
      buildProjectTypeRegistry([entry({ onboarding: { typeKeys: ['k'], steps: [] } })], { capabilities: vocabulary, fields }),
    );
    expect(() =>
      buildProjectTypeRegistry([entry({ capabilities: caps(['pages', 'entities']), starterContent: { path: 'index.md', template: '# x', entryKeys: [] }, onboarding: { typeKeys: ['k'], steps: [] } })], {
        capabilities: vocabulary,
        fields,
      }),
    ).not.toThrow();
  });

  it('refuses a step writing a non-type key and a replacing step missing a key of the replaced common step', () => {
    const decl = (key: string) => ({
      key,
      owner: 't',
      type: 'string' as const,
      default: '',
      effect: 'none' as const,
      resumeLock: false,
      apiWritable: true,
    });
    const fields = new FieldRegistry().register(decl('a'), decl('b'), decl('name'));
    const common = [{ name: 'Project', writes: ['name'] }];
    const d = { capabilities: hostCapabilityRegistry(), fields, commonSteps: common };
    const step = { title: 'S', component: 's', position: { relation: 'after' as const, commonStep: 'Project' }, replaces: null };
    refusal(() =>
      buildProjectTypeRegistry([entry({ onboarding: { typeKeys: ['a'], steps: [{ ...step, writes: ['b'] }] } })], d),
    );
    refusal(() =>
      buildProjectTypeRegistry(
        [entry({ onboarding: { typeKeys: ['a'], steps: [{ ...step, writes: ['a'], replaces: 'Project' }] } })],
        d,
      ),
    );
    expect(() =>
      buildProjectTypeRegistry(
        [
          entry({
            onboarding: { typeKeys: ['a', 'name'], steps: [{ ...step, writes: ['a', 'name'], replaces: 'Project' }] },
          }),
        ],
        d,
      ),
    ).not.toThrow();
  });

  it('refuses a type step placed at, or replacing, a common step whose `requires` the type\'s set lacks (pages-capability rev-0003)', () => {
    const decl = (key: string) => ({
      key,
      owner: 't',
      type: 'string' as const,
      default: '',
      effect: 'none' as const,
      resumeLock: false,
      apiWritable: true,
    });
    const fields = new FieldRegistry().register(decl('a'), decl('writingStyle'));
    const common = [
      { name: 'Project name', writes: [] },
      { name: 'Writing style', writes: ['writingStyle'], requires: ['pages'] },
    ];
    const d = { capabilities: hostCapabilityRegistry(), fields, commonSteps: common };
    const at = (commonStep: string, replaces: string | null = null, writes = ['a']) => ({
      title: 'S',
      component: 's',
      position: { relation: 'after' as const, commonStep },
      writes,
      replaces,
    });
    const typeKeys = ['a', 'writingStyle'];
    expect(refusal(() => buildProjectTypeRegistry([entry({ onboarding: { typeKeys: ['a'], steps: [at('Writing style')] } })], d)).message).toMatch(
      /requires "pages"/,
    );
    refusal(() =>
      buildProjectTypeRegistry(
        [entry({ onboarding: { typeKeys, steps: [at('Project name', 'Writing style', ['a', 'writingStyle'])] } })],
        d,
      ),
    );
    // With `pages` in the set both are accepted; an anchor on an ungated step always is.
    const withPages = { capabilities: caps(['pages']), starterContent: { path: 'index.md', template: '# x', entryKeys: [] } };
    expect(() =>
      buildProjectTypeRegistry([entry({ ...withPages, onboarding: { typeKeys: ['a'], steps: [at('Writing style')] } })], d),
    ).not.toThrow();
    expect(() => buildProjectTypeRegistry([entry({ onboarding: { typeKeys: ['a'], steps: [at('Project name')] } })], d)).not.toThrow();
  });

  it('refuses a starter-content placeholder naming neither a common nor a type key', () => {
    const starter = (template: string) => ({ path: 'index.md', template, entryKeys: [] });
    refusal(() =>
      buildProjectTypeRegistry([entry({ capabilities: caps(['pages']), starterContent: starter('# {skill.name}') })], deps()),
    );
    const fields = new FieldRegistry().register({
      key: 'skill.name',
      owner: 't',
      type: 'string',
      default: '',
      effect: 'none',
      resumeLock: false,
      apiWritable: true,
    });
    expect(() =>
      buildProjectTypeRegistry(
        [
          entry({
            capabilities: caps(['pages']),
            onboarding: { typeKeys: ['skill.name'], steps: [] },
            starterContent: starter('# {skill.name}'),
          }),
        ],
        { capabilities: hostCapabilityRegistry(), fields },
      ),
    ).not.toThrow();
  });

  // 2.2.36 (M01 `qi8w2tmj`, brief §4c): one strict placeholder grammar shared by
  // startup validation and activation; a brace with other content is literal.
  describe('[ac:ac-nawias-klamrowy-w-szablonie-strony-st] a brace whose content is not a key path stays literal', () => {
    const LITERAL = ['{foo_bar}', '{ x }', '{}', '{a..b}', '{a.}', '{.a}'];
    const template = [
      '---',
      'title: {skill.name}',
      'note: {foo_bar}',
      '---',
      '# {skill.name}',
      '',
      `Literal: ${LITERAL.join(' ')}`,
      '',
      '```js',
      'const o = {}; // {skill.name} { x } {a..b}',
      '```',
      '',
    ].join('\n');

    it('fillStarterPlaceholders leaves other braces literal and fills {skill.name} everywhere, frontmatter and fenced code included', () => {
      const filled = fillStarterPlaceholders(template, { skill: { name: 'my-skill' } });
      expect(filled).not.toContain('{skill.name}');
      expect(filled).toContain('title: my-skill');
      expect(filled).toContain('# my-skill');
      expect(filled).toContain('const o = {}; // my-skill { x } {a..b}');
      expect(filled).toContain('note: {foo_bar}');
      expect(filled).toContain(`Literal: ${LITERAL.join(' ')}`);
    });

    it('a valid key without a value stays `{key}`', () => {
      expect(fillStarterPlaceholders('# {skill.name} {foo_bar}', {})).toBe('# {skill.name} {foo_bar}');
    });

    it('startup validation does not refuse a template containing such literal braces', () => {
      const starter = (t: string) => ({ path: 'index.md', template: t, entryKeys: [] });
      expect(() =>
        buildProjectTypeRegistry([entry({ capabilities: caps(['pages']), starterContent: starter(`# Hi ${LITERAL.join(' ')}`) })], deps()),
      ).not.toThrow();
      const fields = new FieldRegistry().register({
        key: 'skill.name',
        owner: 't',
        type: 'string',
        default: '',
        effect: 'none',
        resumeLock: false,
        apiWritable: true,
      });
      expect(() =>
        buildProjectTypeRegistry(
          [entry({ capabilities: caps(['pages']), onboarding: { typeKeys: ['skill.name'], steps: [] }, starterContent: starter(template) })],
          { capabilities: hostCapabilityRegistry(), fields },
        ),
      ).not.toThrow();
    });
  });

  // 2.1.89 (M57 `91ci7cqx`): starter content `— brak` is allowed, but it follows `pages`.
  it('[ac-wpis-typu-bez-mozliwosci-pages-z-szab] a type entry without `pages` but with a starter-content template stops the start with PROJECT_TYPE_REGISTRY_INVALID', () => {
    const err = refusal(() =>
      buildProjectTypeRegistry(
        [entry({ slug: 'no-pages', capabilities: caps(), starterContent: { path: 'index.md', template: '# Hi', entryKeys: [] } })],
        deps(),
      ),
    );
    expect(err.declaration).toBe('no-pages');
    expect(err.message).toMatch(/^PROJECT_TYPE_REGISTRY_INVALID: no-pages/);
    // The same entry with `— brak` starts.
    expect(() =>
      buildProjectTypeRegistry([entry({ slug: 'no-pages', capabilities: caps(), starterContent: null })], deps()),
    ).not.toThrow();
  });

  it('[ac-wpis-typu-z-mozliwoscia-pages-bez-sza] a type entry with `pages` but without a starter-content template stops the start with PROJECT_TYPE_REGISTRY_INVALID', () => {
    const err = refusal(() =>
      buildProjectTypeRegistry([entry({ slug: 'with-pages', capabilities: caps(['pages']), starterContent: null })], deps()),
    );
    expect(err.declaration).toBe('with-pages');
    expect(err.message).toMatch(/^PROJECT_TYPE_REGISTRY_INVALID: with-pages/);
    expect(() =>
      buildProjectTypeRegistry(
        [entry({ slug: 'with-pages', capabilities: caps(['pages']), starterContent: { path: 'index.md', template: '# Hi', entryKeys: [] } })],
        deps(),
      ),
    ).not.toThrow();
  });

  it('the host entries with `pages` carry it first (M58 `5ylk3vu8`, M59 `fewej42u`, M60 `wygqnjx3`) and each has a template; Codebase (M61) and Workflow (M69) have neither (2.1.89)', () => {
    for (const e of hostProjectTypeRegistry().list()) {
      if (e.slug === 'codebase') {
        expect(typeItemsOf(e)).toEqual(['sources', 'briefs', 'commands', 'multi-root']);
        expect(e.starterContent).toBeNull();
        continue;
      }
      if (e.slug === 'workflow') {
        expect(typeItemsOf(e)).toEqual(['workflow']);
        expect(e.starterContent).toBeNull();
        continue;
      }
      expect(e.capabilities.subjects[0]).toBe('pages');
      expect(e.starterContent).not.toBeNull();
    }
  });
});

describe('M57 L20 — the modes towards others (2.2.8, `91ci7cqx`, M77 `9ck78djl`)', () => {
  const withOthers = (others: Record<string, string>) =>
    entry({ capabilities: caps([], [], others as Record<string, CellMode>) });

  it('accepts cells with a declared non-host subject or `*`, an action read/write/dispatch or `*`, and a mode open/pick/none', () => {
    expect(() =>
      buildProjectTypeRegistry(
        [
          withOthers({
            'consultations:dispatch': 'open',
            'skills:read': 'pick',
            'patches:write': 'pick',
            'pages:*': 'pick',
            '*:read': 'open',
            '*:*': 'none',
            'projects:read': 'open',
          }),
        ],
        deps(),
      ),
    ).not.toThrow();
  });

  it('refuses an undeclared subject, a subject of scope host, and a cell not of the form subject:action', () => {
    expect(refusal(() => buildProjectTypeRegistry([withOthers({ 'nope:read': 'open' })], deps())).declaration).toBe('x-type');
    expect(refusal(() => buildProjectTypeRegistry([withOthers({ 'host:read': 'pick' })], deps())).message).toMatch(/scope host/);
    refusal(() => buildProjectTypeRegistry([withOthers({ pages: 'pick' })], deps()));
    refusal(() => buildProjectTypeRegistry([withOthers({ 'pages:read:x': 'pick' })], deps()));
  });

  it('refuses an action outside read/write/dispatch/* and a mode outside open/pick/none', () => {
    refusal(() => buildProjectTypeRegistry([withOthers({ 'pages:delete': 'pick' })], deps()));
    refusal(() => buildProjectTypeRegistry([withOthers({ 'pages:read': 'always' })], deps()));
  });

  it('refuses `open` on a cell covering write — `write` has at most `pick`', () => {
    expect(refusal(() => buildProjectTypeRegistry([withOthers({ 'patches:write': 'open' })], deps())).message).toMatch(
      /at most pick/,
    );
    refusal(() => buildProjectTypeRegistry([withOthers({ '*:write': 'open' })], deps()));
    refusal(() => buildProjectTypeRegistry([withOthers({ 'pages:*': 'open' })], deps()));
    refusal(() => buildProjectTypeRegistry([withOthers({ '*:*': 'open' })], deps()));
    expect(() => buildProjectTypeRegistry([withOthers({ '*:write': 'pick' })], deps())).not.toThrow();
  });

  it('[ac:ac-wpis-typu-projektu-z-w-trybie-open-i] a type entry with `*:*` open and `*:write` pick passes the start validation — every write cell is effectively pick', () => {
    expect(() => buildProjectTypeRegistry([withOthers({ '*:*': 'open', '*:write': 'pick' })], deps())).not.toThrow();
  });

  it('[ac:ac-wpis-typu-projektu-z-wildcardem-w-try] a type entry with an `open` wildcard covering a write cell without a more specific pick/none entry stops the start with PROJECT_TYPE_REGISTRY_INVALID', () => {
    // `pages:*` is more specific than `*:write`, so `pages:write` is effectively open.
    const err = refusal(() => buildProjectTypeRegistry([withOthers({ 'pages:*': 'open', '*:write': 'pick' })], deps()));
    expect(err.declaration).toBe('x-type');
    expect(err.message).toMatch(/^PROJECT_TYPE_REGISTRY_INVALID: x-type/);
    expect(err.message).toContain('"pages:*"');
    expect(err.message).toContain('at most pick');
    // A lone `*:*` open names the covering wildcard too.
    expect(refusal(() => buildProjectTypeRegistry([withOthers({ '*:*': 'open' })], deps())).message).toContain('"*:*"');
    // A more specific `none` on the covered write cell makes the wildcard valid.
    expect(() => buildProjectTypeRegistry([withOthers({ 'pages:*': 'open', 'pages:write': 'none' })], deps())).not.toThrow();
  });

  it('the read of a type from the record copy hands out subjects, switches and modes, without opening the project (M57 `y7od19e7`)', () => {
    const reg = hostProjectTypeRegistry();
    const codebase = reg.typeOfCopy('codebase')!;
    expect(codebase.subjects).toEqual(['sources', 'briefs', 'commands']);
    expect(codebase.switches).toEqual(['multi-root']);
    expect(codebase.others['patches:write']).toBe('pick');
    expect(codebase.capabilities.has('threads')).toBe(true);
    // Absent copy = `spec`; an unknown slug = `null`.
    expect(reg.typeOfCopy(undefined)!.subjects).toEqual(['pages', 'entities', 'plans', 'patches']);
    expect(reg.typeOfCopy('future-type')).toBeNull();
  });

  it('a cell takes the mode of its most specific key: subject:action > subject:* > *:action > *:* > none', () => {
    const others: Record<string, CellMode> = {
      'pages:read': 'open',
      'pages:*': 'pick',
      '*:dispatch': 'open',
      '*:*': 'pick',
    };
    expect(cellModeOf(others, 'pages', 'read')).toBe('open'); // subject:action
    expect(cellModeOf(others, 'pages', 'dispatch')).toBe('pick'); // subject:* before *:action
    expect(cellModeOf(others, 'patches', 'dispatch')).toBe('open'); // *:action
    expect(cellModeOf(others, 'patches', 'write')).toBe('pick'); // *:*
    expect(cellModeOf({ 'pages:read': 'open' }, 'pages', 'write')).toBe('none'); // not covered
    expect(cellModeOf({}, 'pages', 'read')).toBe('none');
    expect(cellModeOf({ 'pages:*': 'pick', 'pages:read': 'none' }, 'pages', 'read')).toBe('none');
  });
});

/*
 * 2.2.36 (brief §4a, For implementers 12–13): each type is described by a
 * `project-type-entry` record of app-spec. The values below are the record
 * fields, verbatim; the host entry (`HOST_PROJECT_TYPE_ENTRIES`) must carry
 * them (mapping: typeSlug→slug, userDescription→description,
 * capabilities_*→capabilities.*, filterKeys→pluginActivationFilter.keys,
 * onboardingKeys/Steps→onboarding, startTemplate/startPageKeys→starterContent).
 * Prompt descriptions are checked by their own tests.
 */
type RecordCell = { subject: string; action: string; mode: CellMode };
type RecordStep = {
  title: string;
  placement: 'before' | 'after';
  commonStep: string;
  writesKeys: string[];
  replacesCommonStep: string | null;
};
interface TypeRecord {
  typeSlug: string;
  name: string;
  userDescription: string;
  position: number;
  icon: string;
  railLabel: string;
  capabilities_subjects: string[];
  capabilities_switches: string[];
  capabilities_others: RecordCell[];
  filterKeys: string[];
  onboardingKeys: string[];
  onboardingSteps: RecordStep[];
  startTemplate: string | null;
  startPageKeys: string[];
}

const RECORD_BASE_CELLS: RecordCell[] = [
  { subject: 'consultations', action: 'dispatch', mode: 'open' },
  { subject: 'workflow', action: 'dispatch', mode: 'open' },
  { subject: 'workflow-run-states', action: 'read', mode: 'open' },
  { subject: 'skills', action: 'read', mode: 'pick' },
];

const RECORD_SKILL_TEMPLATE =
  '---\ntitle: "{skill.name}"\norder: 0\n---\n\n# {skill.name}\n\n{skill.description}\n\nThis page is the entry of the skill: an agent that loads `{skill.name}` reads it first.\n\n## When to use\n\nDescribe the situations in which an agent should load this skill.\n\n## Procedure\n\n1. Write the steps the agent follows.\n2. Point to subpages for longer parts — every other page of this project is a file of the skill package.\n\n## Files\n\nList the subpages the procedure points to.\n';

const RECORD_WRITING_STYLE_TEMPLATE =
  '---\ntitle: "{skill.name}"\norder: 0\n---\n\n# {skill.name}\n\n{skill.description}\n\nThis page is the entry of the writing style: a project that selects `{skill.name}` binds its agent to it, and the agent reads this page before its first write.\n\n## Conventions\n\nState the rules every page written in this style follows.\n\n## Route\n\n| The task | Workflow |\n| --- | --- |\n| describe the kind of task | point to the subpage that carries its rules |\n\n## Files\n\nList the workflows, templates and checklists the route points to.\n';

const RECORD_SPEC_TEMPLATE =
  '---\ntitle: "Welcome"\norder: 0\n---\n\n# Welcome to your specification\n\nStart by creating pages in the sidebar, or use the chat to generate content with AI assistance.\n\n## Quick start\n\n1. Create pages in **Pages** sidebar\n2. Define entities (Endpoints, DTOs) in **Entities** sidebar\n3. Reference entities in pages using slash commands (`/mention`, `/element`)\n4. Use **Chat** to get AI help writing your specification\n';

const RECORD_AGENT_TEMPLATE = `---
title: Agent
order: 0
---

# Agent

This page holds the instructions of this Agent. Rewrite it: say which projects it works with and what it should do for them.

## Working with connected projects

- **Read** the pages and entities of a connected project with the reading tools and its id as \`project\`.
- **Plans of a connected project** are known here only as addresses from \`list_plans\`. To read or correct one, dispatch a turn in that project.
- **Change another project** only by dispatching a turn there with \`runTransagent\` and \`project\`:
  - ask for a plan with \`planMode: true\`;
  - have a plan executed with \`planPath\`;
  - correct a plan by continuing the same dispatched thread with its \`threadId\`.
- **Run a workflow** of a connected project with \`run_workflow\`: the description comes from a Workflow project (\`workflowProject\`), and the run happens in the connected project (\`project\`). Answer each \`waiting\` it sends back.

## Code

- Ask a code project first, with \`ask\`.
- When the answer says \`code-fix\`, dispatch a turn in the code project without \`contextType\` and ask for the brief directly — or, after it proposes one, continue that thread with its \`threadId\` and confirm.
- When the answer says \`spec-fix\`, dispatch a turn in the specification project and ask for a plan.

## When something is refused or fails

- \`ACCESS_DENIED\`: tell the user in one sentence which project and which cell is missing, and at which level; point to where projects are connected, as the hint says. Never try to change the connection yourself.
- A failed dispatch: when the error carries a \`threadId\`, continue that thread, or tell the user what is waiting in the other project.

## Releases

- **A release is the person's decision.** Never release on your own initiative; at most end a reply by asking. The consent rules are in the description of \`release_create\`.
- **Own project:** release after the person consents; when the consent does not give a name and a description, choose them yourself, covering everything unreleased (\`release_diff\`).
- **Connected project:** dispatch one turn there with \`runTransagent\` and \`project\`, without \`planMode\` and without \`contextType\`, quoting the consent: the project, the operation, and "choose the name and the description yourself, covering the whole unreleased change". That project's agent releases in that turn.
- You may add hints for the name and the description, such as a semver class or a code version the person mentioned; label them as hints, not as the accepted name or description.
- **Report back** to the person what the dispatched turn returns: the name, the description and the scope of the release; or "nothing to release"; or that the code roots have uncommitted changes, so it did not release. When the release commit failed, the person repairs it in that project.
- **In plan mode** do not dispatch a release.
- **\`RELEASE_WORKFLOW_RUNNING\`:** tell the person which run blocks it. Dispatch the release again after that run ends only when you started the run yourself and read its state, or when the person asks. Do not retry in a loop.

## What this Agent does not do

- It does not accept or reject shadows, and it does not change which projects it is connected to; a person does both.
`;

const SKILL_DETAILS_KEYS = ['skill.name', 'skill.description'];

/** The six `project-type-entry` records of app-spec 2.2.36, in `position` order. */
const TYPE_RECORDS: TypeRecord[] = [
  {
    typeSlug: 'spec',
    name: 'Specification',
    userDescription:
      'Describe a system in pages and structured entities and release changes for codebase projects to implement.',
    position: 10,
    icon: 'BookOpen',
    railLabel: 'Specs',
    capabilities_subjects: ['pages', 'entities', 'plans', 'patches'],
    capabilities_switches: ['multi-root'],
    capabilities_others: RECORD_BASE_CELLS,
    filterKeys: ['writingStyle'],
    onboardingKeys: [],
    onboardingSteps: [],
    startTemplate: RECORD_SPEC_TEMPLATE,
    startPageKeys: [],
  },
  {
    typeSlug: 'codebase',
    name: 'Codebase',
    userDescription:
      'Browse one or more code directories, let agents of other projects ask about it, write briefs from released specification changes or from a conversation, and implement them.',
    position: 20,
    icon: 'Code',
    railLabel: 'Code',
    capabilities_subjects: ['sources', 'briefs', 'commands'],
    capabilities_switches: ['multi-root'],
    capabilities_others: [
      ...RECORD_BASE_CELLS,
      { subject: 'releases', action: 'read', mode: 'pick' },
      { subject: 'patches', action: 'write', mode: 'pick' },
    ],
    filterKeys: [],
    onboardingKeys: [],
    onboardingSteps: [],
    startTemplate: null,
    startPageKeys: [],
  },
  {
    typeSlug: 'skill',
    name: 'Skill',
    userDescription: 'Write one package of instructions for agents and expose it to the other projects of this workspace.',
    position: 30,
    icon: 'Sparkles',
    railLabel: 'Skills',
    capabilities_subjects: ['pages', 'plans', 'patches'],
    capabilities_switches: ['skill-exposure'],
    capabilities_others: RECORD_BASE_CELLS,
    filterKeys: [],
    onboardingKeys: SKILL_DETAILS_KEYS,
    onboardingSteps: [
      {
        title: 'Skill details',
        placement: 'after',
        commonStep: 'Project name',
        writesKeys: SKILL_DETAILS_KEYS,
        replacesCommonStep: null,
      },
    ],
    startTemplate: RECORD_SKILL_TEMPLATE,
    startPageKeys: ['skill.entry'],
  },
  {
    typeSlug: 'writing-style',
    name: 'Writing Style',
    userDescription: 'Write a writing style that other projects of this workspace can select for their agent.',
    position: 40,
    icon: 'PenLine',
    railLabel: 'Styles',
    capabilities_subjects: ['pages', 'plans', 'patches'],
    capabilities_switches: ['skill-exposure'],
    capabilities_others: RECORD_BASE_CELLS,
    filterKeys: [],
    onboardingKeys: SKILL_DETAILS_KEYS,
    onboardingSteps: [
      {
        title: 'Style details',
        placement: 'after',
        commonStep: 'Project name',
        writesKeys: SKILL_DETAILS_KEYS,
        replacesCommonStep: null,
      },
    ],
    startTemplate: RECORD_WRITING_STYLE_TEMPLATE,
    startPageKeys: ['skill.entry'],
  },
  {
    typeSlug: 'workflow',
    name: 'Workflow',
    userDescription: 'Author one workflow: a graph of agent steps that other projects in the workspace can run.',
    position: 50,
    icon: 'Workflow',
    railLabel: 'Workflows',
    capabilities_subjects: ['workflow'],
    capabilities_switches: [],
    capabilities_others: RECORD_BASE_CELLS,
    filterKeys: [],
    onboardingKeys: [],
    onboardingSteps: [],
    startTemplate: null,
    startPageKeys: [],
  },
  {
    typeSlug: 'agent',
    name: 'Agent',
    userDescription:
      'Orchestrate the projects you connect to it: its agent reads them and dispatches turns and workflow runs to them.',
    position: 60,
    icon: 'Bot',
    railLabel: 'Agents',
    capabilities_subjects: ['pages', 'entities', 'plans'],
    capabilities_switches: [],
    capabilities_others: [
      { subject: 'pages', action: 'read', mode: 'pick' },
      { subject: 'entities', action: 'read', mode: 'pick' },
      { subject: 'threads', action: 'dispatch', mode: 'pick' },
      { subject: 'workflow-runs', action: 'dispatch', mode: 'pick' },
      ...RECORD_BASE_CELLS,
    ],
    filterKeys: [],
    onboardingKeys: [],
    onboardingSteps: [],
    startTemplate: RECORD_AGENT_TEMPLATE,
    startPageKeys: [],
  },
];

describe('L20 / M57 — host type entries equal their `project-type-entry` records (app-spec 2.2.36)', () => {
  it('the registry lists exactly the six recorded types, ascending by the recorded position', () => {
    const reg = hostProjectTypeRegistry();
    expect(reg.list().map((e) => [e.slug, e.position])).toEqual(TYPE_RECORDS.map((r) => [r.typeSlug, r.position]));
    expect(reg.cards().map((c) => c.slug)).toEqual(['spec', 'codebase', 'skill', 'writing-style', 'workflow', 'agent']);
    expect(HOST_PROJECT_TYPE_ENTRIES.map((e) => e.slug).sort()).toEqual(TYPE_RECORDS.map((r) => r.typeSlug).sort());
  });

  for (const record of TYPE_RECORDS) {
    it(`[entity:${record.typeSlug}] the \`${record.typeSlug}\` entry carries the record's identity, position, cells, switches, filter, onboarding and start content`, () => {
      const e = hostProjectTypeRegistry().get(record.typeSlug)!;
      expect(e).toBeDefined();
      // Identity.
      expect({
        slug: e.slug,
        name: e.name,
        description: e.description,
        position: e.position,
        icon: e.icon,
        railLabel: e.railLabel,
      }).toEqual({
        slug: record.typeSlug,
        name: record.name,
        description: record.userDescription,
        position: record.position,
        icon: record.icon,
        railLabel: record.railLabel,
      });
      // Capabilities: subjects, switches and the modes towards others (a listed cell keyed `subject:action`).
      expect(e.capabilities.subjects).toEqual(record.capabilities_subjects);
      expect(e.capabilities.switches).toEqual(record.capabilities_switches);
      expect(e.capabilities.others).toEqual(
        Object.fromEntries(record.capabilities_others.map((c) => [`${c.subject}:${c.action}`, c.mode])),
      );
      for (const base of RECORD_BASE_CELLS) {
        expect(e.capabilities.others[`${base.subject}:${base.action}`], `${record.typeSlug} base cell`).toBe(base.mode);
      }
      // Plugin activation filter: keys only on `spec`; empty keys = no filter.
      if (record.filterKeys.length === 0) {
        expect(e.pluginActivationFilter ?? null).toBeNull();
      } else {
        const filter = e.pluginActivationFilter!;
        expect(filter.keys).toEqual(record.filterKeys);
        const styles = (...slugs: string[]) =>
          ({ contributes: { writingStyles: slugs.map((slug) => ({ slug })) } }) as never;
        expect(filter.predicate(styles('a', 'b'), { writingStyle: 'c' } as never)).toEqual({
          pass: false,
          reason: 'Writing style not selected',
        });
        expect(filter.predicate(styles('a', 'b'), { writingStyle: 'b' } as never)).toEqual({ pass: true });
        expect(filter.predicate({ contributes: {} } as never, { writingStyle: 'c' } as never)).toEqual({ pass: true });
      }
      // Onboarding: type keys and steps; no steps = common steps only (`null`).
      if (record.onboardingSteps.length === 0) {
        expect(e.onboarding).toBeNull();
      } else {
        expect(e.onboarding!.typeKeys).toEqual(record.onboardingKeys);
        expect(
          e.onboarding!.steps.map((s) => ({
            title: s.title,
            placement: s.position.relation,
            commonStep: s.position.commonStep,
            writesKeys: s.writes,
            replacesCommonStep: s.replaces,
          })),
        ).toEqual(record.onboardingSteps);
      }
      // Start content: `startTemplate: null` = no starter content; otherwise byte-equal template and entry keys.
      if (record.startTemplate === null) {
        expect(e.starterContent).toBeNull();
        expect(record.startPageKeys).toEqual([]);
      } else {
        expect(e.starterContent!.template).toBe(record.startTemplate);
        expect(e.starterContent!.entryKeys).toEqual(record.startPageKeys);
      }
    });
  }
});
