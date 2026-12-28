import { describe, expect, it } from 'vitest';
import { buildSystemPrompt, type SystemPromptInput } from '../../chat-context.js';
import type { ProjectPluginHost } from '../../../core/plugin-host/types.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../../../project-types/entries.js';
import { CONTEXT_TYPE_ROWS } from '../../context-types/registry.js';
import { workspacePeers } from '../../../workspace/peer-config.js';
import { projectTypePromptBody } from './m57-project-types.js';

/**
 * 2.1.77 (u06), 2.2.26 — the project type in the agent's prompt:
 *   - M57 `7ngvgv5z`: the BODY of `<project>` (template `szablon-project-tresc-typu`)
 *     is the type entry's prompt description (the `promptDescription` of the
 *     type's `project-type-entry` record), verbatim;
 *     the separate `<project_type>` block is gone;
 *   - M48 `7yqp77g8`: `type="…"` on `<project>`, in every composition;
 *   - M48 `j9sxaiqy`: `<entities>` reads the capability `entities`;
 *   - M31 `qtqqqwfp` / `gofah0an`: `type="…"` on every `<peer>`, from the copy
 *     of the type in the peer's registry record; no `skill` attribute.
 *
 * A turn's input is what the project context hands the turn: the type slug and
 * the capability `entities` of the type's entry (`project-context.ts` →
 * `agent-turn.ts`).
 */

/** `szablon-project-tresc-typu`, verbatim. */
const SZABLON_PROJECT_TRESC_TYPU = '{opis do promptu z wpisu typu projektu — wstawiany dosłownie, bez wstawek z danych projektu}';

/** The `promptDescription` of the `project-type-entry` record `spec`, verbatim. */
const PROMPT_DESCRIPTION_SPEC =
  'You are the agent of this Specification project: you answer for this specification — what it says, and how it changes. A Specification describes a system in markdown pages and structured entities, so that people and agents can build and change that system from one source of truth. Pages carry the prose; entities carry the shapes that pages reference. Changes to the specification are released; codebase projects that declare it read the released changes and write and implement briefs on their side. What comes back here are patches: proposals to change the specification, each tied to the release it was raised against.';
/** The `promptDescription` of the `project-type-entry` record `skill`, verbatim. */
const PROMPT_DESCRIPTION_SKILL =
  'You are the agent of this Skill project: you answer for one package of instructions that agents of other projects in this workspace load and follow. The pages of this project, as a whole, are that package. The entry page is what an agent reads first when the skill is loaded; every other page is a subfile the entry page may point to. Every page is written for the agent that will follow it, not for a human reader of a specification.';
/** The `promptDescription` of the `project-type-entry` record `writing-style`, verbatim. */
const PROMPT_DESCRIPTION_WRITING_STYLE =
  "You are the agent of this Writing Style project: you answer for one writing style that other projects of this workspace can select as binding on everything their agent writes. The pages of this project, as a whole, are that style. The entry page is what an agent reads first when the style is active; every other page is a subfile — a workflow, a template, a checklist — that the entry page routes to. Every page is a rule an agent will follow in someone else's specification.";
/** The `promptDescription` of the `project-type-entry` record `workflow`, verbatim. */
const PROMPT_DESCRIPTION_WORKFLOW =
  "You are the agent of this Workflow project: you work on one workflow description, a JSON graph of agent steps kept in a single file. Other projects of this workspace run only the description from this project's latest release, never the working copy, so an edit changes nothing that runs until the next release. A release is created only with a person's consent.";

const emptyHost = { listEntities: () => [] } as unknown as ProjectPluginHost;
const endpointHost = {
  listEntities: () => [{ type: 'endpoint', systemPrompt: { roleNoun: 'Endpoints' } }],
} as unknown as ProjectPluginHost;

const descriptionOf = (type: string): string => {
  const entry = HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === type);
  if (!entry) throw new Error(`no host type ${type}`);
  return entry.promptDescription;
};

/** The turn's input for a project of `type`, its `entities` taken from the type's entry. */
function promptFor(type: string, overrides: Partial<SystemPromptInput> = {}): string {
  const entry = HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === type);
  if (!entry) throw new Error(`no host type ${type}`);
  return buildSystemPrompt({
    host: emptyHost,
    projectName: 'Alpha',
    cwd: '/tmp/alpha',
    roots: [{ id: 'pages', name: 'pages', dir: 'pages', kind: 'pages', builtin: true }],
    currentPagePath: null,
    currentPageBody: null,
    restoredTools: [],
    contextType: 'chat',
    projectType: type,
    ...(entry.capabilities.subjects.includes('entities') ? {} : { entities: false }),
    ...overrides,
  });
}

function block(out: string, tag: string): string {
  const whole = new RegExp(`^<${tag}(?=[ >])[\\s\\S]*?^</${tag}>$`, 'm').exec(out);
  if (whole) return whole[0];
  return new RegExp(`^<${tag}(?: [^\\n]*)?/>$`, 'm').exec(out)?.[0] ?? '';
}

/** The body of `<project>`: what stands between its opening and closing tag lines. */
function projectBody(out: string): string {
  const m = /^<project [^\n]*>\n([\s\S]*?)\n<\/project>$/m.exec(out);
  return m?.[1] ?? '';
}

describe('M57 — the body of <project> (L16 `7ngvgv5z`)', () => {
  it('[entity:szablon-project-tresc-typu] the body is the template verbatim, its placeholder filled with the type entry\'s prompt description', () => {
    expect(projectBody(promptFor('spec'))).toBe(SZABLON_PROJECT_TRESC_TYPU.replace(SZABLON_PROJECT_TRESC_TYPU, descriptionOf('spec')));
    expect(projectTypePromptBody('spec')).toBe(descriptionOf('spec'));
  });

  it('[entity:spec] the Specification entry\'s prompt description is the type record\'s promptDescription, verbatim', () => {
    expect(descriptionOf('spec')).toBe(PROMPT_DESCRIPTION_SPEC);
  });

  it('[entity:skill] the Skill entry\'s prompt description is the type record\'s promptDescription, verbatim', () => {
    expect(descriptionOf('skill')).toBe(PROMPT_DESCRIPTION_SKILL);
  });

  it('[entity:writing-style] the Writing Style entry\'s prompt description is the type record\'s promptDescription, verbatim', () => {
    expect(descriptionOf('writing-style')).toBe(PROMPT_DESCRIPTION_WRITING_STYLE);
  });

  it('[ac:ac-blok-project-type-w-projekcie-typu-sk] in a Skill project the <project> body holds the Skill description verbatim', () => {
    expect(projectBody(promptFor('skill'))).toBe(descriptionOf('skill'));
  });

  it('[ac:ac-blok-project-type-w-projekcie-typu-sp] in a Specification project the <project> body holds the Specification description verbatim', () => {
    expect(projectBody(promptFor('spec'))).toBe(descriptionOf('spec'));
  });

  it('[ac:ac-blok-project-type-w-projekcie-typu-wr] in a Writing Style project the <project> body holds the Writing Style description verbatim', () => {
    expect(projectBody(promptFor('writing-style'))).toBe(descriptionOf('writing-style'));
    expect(projectBody(promptFor('writing-style'))).toBe(PROMPT_DESCRIPTION_WRITING_STYLE);
  });

  it('[ac:ac-blok-project-type-w-prompcie-projektu-workflow] in a Workflow project the <project> body holds the Workflow description verbatim', () => {
    const out = promptFor('workflow', { contextType: 'workflow_editor', brief: null, patch: null });
    expect(projectBody(out)).toBe(descriptionOf('workflow'));
    expect(projectBody(out)).toBe(PROMPT_DESCRIPTION_WORKFLOW);
  });

  it('every type description declares the agent\'s role: it starts with "You are the agent of this … project:"', () => {
    for (const entry of HOST_PROJECT_TYPE_ENTRIES) {
      expect(entry.promptDescription, entry.slug).toMatch(/^You are the agent of this [A-Z][A-Za-z ]+ project: /);
      expect(entry.promptDescription, entry.slug).not.toContain('This project is a');
    }
  });

  it('a type the registry does not know supplies no body and no fallback text', () => {
    expect(projectTypePromptBody('notebook')).toBeNull();
  });

  it('no prompt carries a separate <project_type> block any more', () => {
    for (const entry of HOST_PROJECT_TYPE_ENTRIES) {
      for (const row of CONTEXT_TYPE_ROWS) {
        const out = promptFor(entry.slug, { contextType: row.value, brief: null, patch: null });
        expect(out, `${entry.slug}/${row.value}`).not.toContain('<project_type');
      }
    }
  });

  it('[ac:ac-dwa-projekty-tego-samego-typu-dostaja] two projects of the same type get a <project> block of identical content — whatever their name, directory, roots or language', () => {
    for (const entry of HOST_PROJECT_TYPE_ENTRIES) {
      for (const row of CONTEXT_TYPE_ROWS) {
        const a = projectBody(promptFor(entry.slug, { contextType: row.value, brief: null, patch: null }));
        const b = projectBody(
          promptFor(entry.slug, {
            contextType: row.value,
            brief: null,
            patch: null,
            projectName: 'Beta',
            cwd: '/srv/beta',
            roots: [{ id: 'docs', name: 'docs', dir: 'docs', kind: 'pages', builtin: true }],
            codeRoots: [{ id: 'api', dir: 'api' }],
            specLanguage: 'Polski',
            conversationalLanguage: 'Deutsch',
            host: endpointHost,
          }),
        );
        expect(a, `${entry.slug}/${row.value}`).not.toBe('');
        expect(b, `${entry.slug}/${row.value}`).toBe(a);
        // No insertion from the project's data, and the slug is not repeated.
        expect(b).not.toContain('Beta');
        expect(b).not.toContain('/srv/beta');
        expect(b).not.toContain(`"${entry.slug}"`);
      }
    }
  });

  it('[ac:ac-kazdy-projekt-niezaleznie-od-typu-dos] every project, whatever its type, gets a <project> block with the type description as its body — in every value of the registry', () => {
    for (const entry of HOST_PROJECT_TYPE_ENTRIES) {
      for (const row of CONTEXT_TYPE_ROWS) {
        const out = promptFor(entry.slug, { contextType: row.value, brief: null, patch: null });
        expect(out.match(/^<project /gm), `${entry.slug}/${row.value}`).toHaveLength(1);
        expect(block(out, 'project'), `${entry.slug}/${row.value}`).toBe(
          `<project name="Alpha" cwd="/tmp/alpha" type="${entry.slug}">\n${entry.promptDescription}\n</project>`,
        );
      }
    }
    // A rig with no type is a Specification and still gets the block.
    const untyped = buildSystemPrompt({
      host: emptyHost,
      projectName: 'Alpha',
      cwd: '/tmp/alpha',
      roots: [{ id: 'pages', name: 'pages', dir: 'pages', kind: 'pages', builtin: true }],
      currentPagePath: null,
      currentPageBody: null,
      restoredTools: [],
    });
    expect(block(untyped, 'project')).toBe(`<project name="Alpha" cwd="/tmp/alpha" type="spec">\n${descriptionOf('spec')}\n</project>`);
  });
});

describe('M48 — the type on <project> (`7yqp77g8`)', () => {
  it('[ac:m48-project-carries-type-attribute] <project> in the default composition carries `type` with the current project\'s type slug', () => {
    for (const type of ['spec', 'skill', 'writing-style']) {
      const tag = block(promptFor(type), 'project');
      expect(tag.split('\n')[0]).toBe(`<project name="Alpha" cwd="/tmp/alpha" type="${type}">`);
    }
  });

  it('[ac:m48-brief-project-carries-type-attribute] <project> in the brief composition carries `type` with the current project\'s type slug', () => {
    for (const type of ['spec', 'skill', 'writing-style']) {
      const out = promptFor(type, { contextType: 'codebase_chat', brief: null });
      expect(out).toContain('<interaction_context type="codebase_chat"');
      expect(block(out, 'project').split('\n')[0]).toBe(`<project name="Alpha" cwd="/tmp/alpha" type="${type}">`);
    }
  });
});

describe('M48 — what reads the capability `entities` (`j9sxaiqy`)', () => {
  it('[ac:m48-no-entities-block-without-capability] in a `skill` project the `chat` prompt has no <entities> block', () => {
    const out = promptFor('skill', { contextType: 'chat', host: endpointHost });
    expect(out).not.toContain('<entities>');
    expect(out).not.toMatch(/^<entities\b/m);
    // Control: a `spec` project on the same host has it.
    expect(promptFor('spec', { contextType: 'chat', host: endpointHost })).toContain('<entities>');
  });

  it('[ac:m48-entities-block-empty-whitelist] in a `spec` project with an empty `config.entities` the `chat` prompt has <entities> with no rows of types, only the closing sentences', () => {
    // `config.entities = []` ⇒ no active type ⇒ the host lists no entity.
    const b = block(promptFor('spec', { contextType: 'chat', host: emptyHost }), 'entities');
    expect(b.startsWith('<entities>\n  Entities are structured records, reached only through operations.\n')).toBe(true);
    expect(b.endsWith('\n</entities>')).toBe(true);
    expect(b).not.toMatch(/<entity\s/);
    expect(b).toContain('Call describe_entity_type(type)');
    expect(b).toContain('Record counts are not in this prompt');
  });
});

describe('M31 — the peers come with the type of their record (`gofah0an`)', () => {
  it('[section:gofah0an] the peer list takes `type` from the copy in each peer\'s registry record (absent copy = spec, unknown slug verbatim), skips the current project and reads no type from config', () => {
    const peers = workspacePeers(
      [
        { id: 'alpha', cwd: '/w/alpha', projectType: 'spec' },
        { id: 'notes', cwd: '/w/notes', projectType: 'skill' },
        { id: 'style', cwd: '/w/style', projectType: 'writing-style' },
        { id: 'legacy', cwd: '/w/legacy' },
        { id: 'future', cwd: '/w/future', projectType: 'notebook' },
      ],
      'alpha',
      (cwd) => (cwd === '/w/notes' ? { name: 'Notes', description: 'How we take notes.' } : {}),
    );
    expect(peers).toEqual([
      { id: 'notes', name: 'Notes', description: 'How we take notes.', type: 'skill' },
      { id: 'style', type: 'writing-style' },
      { id: 'legacy', type: 'spec' },
      { id: 'future', type: 'notebook' },
    ]);
  });
});
