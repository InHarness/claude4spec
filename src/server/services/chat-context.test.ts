import { describe, it, expect, vi } from 'vitest';
import {
  buildSystemPrompt,
  compositionCarries,
  compositionOfRow,
  mainPromptBlockNames,
  promptCompositionFor,
  subagentsFor,
  subagentsForRow,
  BUILTIN_SUBAGENTS,
  CONTEXT_TYPE_REGISTRY,
  KNOWN_CONTEXT_TYPES,
  type SystemPromptInput,
  type PeerProject,
} from './chat-context.js';
import type { ProjectPluginHost } from '../core/plugin-host/types.js';
import { ALL_TOOL_GROUPS, PLAN_MODE_DENY_GROUPS, validateSubagents, type ToolGroup } from '@inharness-ai/agent-adapters';
import {
  buildClaudeCodeToolPolicy,
  CLAUDE_CODE_SUPPRESSED_HARNESS_TOOLS,
  claudeCodeKnownBuiltins,
} from '@inharness-ai/agent-adapters/claude-code';
import { DEFAULT_SUBAGENT_TURNS, RESERVED_SUBAGENT_NAMES, __resetSubagentWarnings } from './plugin-subagents.js';
import type { PluginSubagentContribution } from '../../shared/plugin-host/manifest.js';
import { acFixtureSystemPrompt as acSystemPrompt } from '../../../tests/helpers/ac-fixture.js';
import type { Root } from '../../shared/types.js';
import { PROMPT_BLOCKS } from './system-prompt/registry.js';
import { DEFAULT_COMPOSITION } from './system-prompt/compositions/default.js';
import { CODEBASE_CHAT_COMPOSITION } from './system-prompt/compositions/codebase-chat.js';
import { WORKFLOW_EDITOR_COMPOSITION } from './system-prompt/compositions/workflow-editor.js';
import {
  CONTEXT_TYPE_ROWS,
  ContextTypeRegistryError,
  rowKeptGroups,
  rowRestoredTools,
  validateContextTypeRegistry,
} from './context-types/registry.js';
import { DIRECT_FILESYSTEM_DENY_GROUPS } from './agent-tool-posture.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../project-types/entries.js';
import { composeSystemPrompt } from './system-prompt/compose.js';
import { hostOperationCells, turnToolCell } from '../operations/profile-gate.js';
import { OPERATION_CELLS } from '../operations/operation-cells.js';

/** The rows of the registry whose `Kompozycja` is `domyślna` — read off the rows, never listed by value. */
const DEFAULT_COMPOSITION_ROWS = CONTEXT_TYPE_ROWS.filter((r) => r.promptComposition === 'default');

/** Minimal Root at `dir` for prompt tests. */
function rootAt(dir: string, id = 'pages'): Root {
  return { id, name: id, dir, kind: 'pages', builtin: id === 'pages' };
}

// buildSystemPrompt only calls host.listEntities() (no active plugins needed for
// these gating assertions).
const host = { listEntities: () => [] } as unknown as ProjectPluginHost;

function build(overrides: Partial<SystemPromptInput>): string {
  return buildSystemPrompt({
    host,
    projectName: 'My Spec',
    cwd: '/tmp/my-spec',
    roots: [rootAt('pages')],
    currentPagePath: null,
    currentPageBody: null,
    restoredTools: [],
    ...overrides,
  });
}

const PEERS: PeerProject[] = [
  { id: 'billing', name: 'Billing API', description: 'Money in, money out.' },
  { id: 'auth', name: 'Auth' },
];

/** The mounted-server inventory the turn hands the prompt. `<tooling>` is derived
 *  from this alone since 0.2.50, so a test that wants a server named must say so. */
function inv(...servers: Array<[string, string[]?]>) {
  return servers.map(([name, tools]) => ({ name, tools }));
}

/** The inventory a plain chat turn mounts, trimmed to what these tests assert on. */
const CHAT_INVENTORY = inv(
  ['entity-tools', ['create_entities', 'get_entities', 'update_entities', 'delete_entities', 'list_entities', 'search_entities', 'describe_entity_type']],
  ['reference-tools', ['create_tag', 'tag_entity', 'find_references', 'check_consistency', 'list_pages', 'get_page']],
  ['page-tools', ['create_page', 'update_page', 'delete_page', 'update_sections']],
  ['skill-tools', ['load_skill_file']],
  ['plan-tools', ['get_plan', 'update_plan', 'list_plan_versions', 'get_plan_version']],
  ['c4s-tools', ['ask']],
);

/**
 * 0.2.50 — the per-type COUNT attributes are gone, so the well-formedness rule
 * they needed is gone with them; what replaces it is the assertion that they do
 * not come back.
 *
 * They were frozen at turn 1 (the system prompt is written once per thread), and
 * `ac` was silently a filtered subset on top of that. No block in the prompt
 * ever branched on one, and an agent that needs a count has
 * `list_entities({ mode: 'count' })`, which is current. What remains on
 * `<project>` is scale — pages and sections — stamped with when it was true.
 */
describe('buildSystemPrompt — <project> carries no per-type counters (0.2.50)', () => {
  const typed = (types: Array<{ type: string; labelPlural: string }>) =>
    ({
      listEntities: () =>
        types.map((t) => ({ ...t, label: t.labelPlural, systemPrompt: { roleNoun: t.type } })),
    }) as unknown as ProjectPluginHost;

  it('emits no count attribute for any entity type', () => {
    const out = build({
      host: typed([
        { type: 'ac', labelPlural: 'Acceptance Criteria' },
        { type: 'ui-view', labelPlural: 'UI Views' },
      ]),
    });
    expect(out).not.toContain('ac="12"');
    expect(out).not.toContain('ui-view="3"');
    expect(out).not.toContain('tags="7"');
    expect(out).not.toContain('Acceptance Criteria=');
  });

  /**
   * `pages`/`sections` fell to the same test that took the per-type counters:
   * nothing in the prompt branches on them, and after #171 rewrote
   * `<sections_and_anchors>` no block cites one at all. `counted=` went with
   * them — it was honest about two attributes and misleading about the prompt
   * around them.
   */
  it('[ac:ac-blok-project-niesie-wylacznie-name-cw] carries identity only — name, cwd, type, and no scale counters or freshness stamp', () => {
    const out = build({
      roots: [rootAt('pages'), rootAt('docs/adr', 'adr')],
      codeRoots: [{ id: 'api', dir: 'api' }],
      host: typed([{ type: 'ac', labelPlural: 'Acceptance Criteria' }]),
    });
    const projectTag = /<project\s([^>]*)>/.exec(out)?.[1] ?? '';
    const keys = [...projectTag.matchAll(/([^\s=]+)="/g)].map(([, k]) => k);
    // 2.2.26 (M48 `ctuh3exj`, `k34em9f5`): exactly name, cwd, type — the roots
    // went to `<project_roots>`, the counters and `counted=` long before.
    expect(keys).toEqual(['name', 'cwd', 'type']);
    // 2.1.77 (M48 `7yqp77g8`): a rig with no type is a `spec`.
    expect(projectTag).toBe('name="My Spec" cwd="/tmp/my-spec" type="spec"');
    // Not self-closing: the body is the type's description.
    expect(out).not.toMatch(/<project\s[^>]*\/>/);
    expect(out).toContain(`<project ${projectTag}>\n`);
  });

  /**
   * The general form of the rule, kept so a future attribute source is held to
   * it: an XML Name may not contain a space, a quote or a parenthesis, and
   * `attrs()` escapes VALUES while interpolating KEYS verbatim.
   */
  it('emits only valid XML Names as attribute keys', () => {
    const out = build({
      host: typed([
        { type: 'ac', labelPlural: 'Acceptance Criteria' },
        { type: 'design-system', labelPlural: 'Design Systems' },
      ]),
    });
    const projectTag = /<project\s([^>]*)>/.exec(out)?.[1] ?? '';
    expect(projectTag).not.toBe('');
    for (const [, key] of projectTag.matchAll(/([^\s=]+)="/g)) {
      expect({ key, valid: /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key!) }).toEqual({ key, valid: true });
    }
  });

  /**
   * 2.2.26 (M48 `ctuh3exj`): `<project>` names no root — neither the page roots
   * (`roots=`) nor the code roots (`codeRoots=`); `<project_roots>` enumerates
   * them. Nor does any block list `briefs=` / `patches=`, which are not roots.
   */
  it('<project> carries neither roots nor codeRoots, whatever roots the project has', () => {
    const out = build({
      roots: [rootAt('pages'), rootAt('docs/adr', 'adr')],
      codeRoots: [
        { id: 'api', dir: 'api' },
        { id: 'frontend', dir: 'web/frontend' },
      ],
    });
    const projectTag = /<project\s([^>]*)>/.exec(out)?.[1] ?? '';
    expect(projectTag).not.toBe('');
    expect(projectTag).not.toContain('roots=');
    expect(projectTag).not.toContain('codeRoots=');
    expect(out).not.toContain('codeRoots=');
    expect(out).not.toContain('briefs=');
    expect(out).not.toContain('patches=');
  });

  /** 2.2.26 (M02 `gkdiydfw`): the root identity moved to `<project_roots>`. */
  it('[ac:ac-blok-project-system-promptu-niesie-atr] <project_roots> carries a <root> with id and dir for every project root, and <current_page> carries root', () => {
    const out = build({
      roots: [rootAt('pages'), rootAt('docs/adr', 'adr')],
      codeRoots: [
        { id: 'api', dir: 'api' },
        { id: 'frontend', dir: 'web/frontend' },
      ],
      currentPagePath: 'm01.md',
      currentPageRootId: 'adr',
      currentPageBody: '# M01',
    });
    const roots = /<project_roots>\n([\s\S]*?)\n<\/project_roots>/.exec(out)?.[1] ?? '';
    const pairs = [...roots.matchAll(/<root id="([^"]+)"[^>]* dir="([^"]+)"/g)].map((m) => `${m[1]}=${m[2]}`);
    expect(pairs).toEqual(['pages=pages', 'adr=docs/adr', 'api=api', 'frontend=web/frontend']);
    expect(out).toMatch(/<current_page [^>]*root="adr"/);
  });
});

/**
 * 0.2.50 — `<entities>` rows carry RULES; shapes come from the tool.
 *
 * The rows are the real plugin contributions here, not fixtures, because the
 * thing under test is a discipline about their CONTENT: a row must not preview
 * what `describe_entity_type` returns derived from the schema. A fixture would
 * only prove the assertion runs.
 */
describe('buildSystemPrompt — <entities> states rules, not shapes (0.2.50)', () => {
  const realHost = {
    listEntities: () => [
      { type: 'ac', systemPrompt: acSystemPrompt },
    ],
  } as unknown as ProjectPluginHost;

  const entitiesBlock = (out: string) => /<entities>[\s\S]*?<\/entities>/.exec(out)?.[0] ?? '';

  it('names describe_entity_type as the address for fields and enums', () => {
    const block = entitiesBlock(build({ host: realHost, mcpInventory: CHAT_INVENTORY }));
    expect(block).toContain('describe_entity_type(type)');
    expect(block).toMatch(/RULES, not shapes/);
  });

  it('previews no field name or enum value that describe_entity_type returns', () => {
    const block = entitiesBlock(build({ host: realHost, mcpInventory: CHAT_INVENTORY }));
    for (const shape of ['verifies[]', 'requirement/edge-case', 'active/deprecated']) {
      expect({ shape, present: block.includes(shape) }).toEqual({ shape, present: false });
    }
  });
});

describe('buildSystemPrompt — <workspace_projects> (0.1.58)', () => {
  const withC4s = (o: Record<string, unknown>) =>
    build({ mcpInventory: CHAT_INVENTORY, workspaceName: 'acme', ...o });

  it('omits the block when c4s-tools is not mounted, regardless of peers', () => {
    // 0.2.50: the gate is the SERVER's presence, not a flag beside it. The block
    // exists to make `ask`'s `project` argument constructible, so it is wanted
    // exactly when `ask` is reachable.
    const out = build({
      mcpInventory: inv(['entity-tools', ['get_entities']]),
      workspaceProjects: PEERS,
      workspaceName: 'acme',
    });
    expect(out).not.toContain('<workspace_projects workspace=');
  });

  it('omits the block when the peer list is empty', () => {
    expect(withC4s({ workspaceProjects: [] })).not.toContain('<workspace_projects workspace=');
  });

  it('renders in layer C, after <tooling> and before the writing conventions', () => {
    const out = withC4s({
      workspaceProjects: PEERS,
      bindingSkill: { slug: 'house-style', title: 'House Style', source: 'writing-style' },
    });
    const toolingIdx = out.indexOf('<tooling>');
    const wsIdx = out.indexOf('<workspace_projects');
    const conventionsIdx = out.indexOf('<entity_embeds');
    expect(toolingIdx).toBeGreaterThanOrEqual(0);
    expect(wsIdx).toBeGreaterThan(toolingIdx);
    expect(conventionsIdx).toBeGreaterThan(wsIdx);
    expect(out).toContain('<workspace_projects workspace="acme">');
  });

  /**
   * 2.1.0 — the peer's ADDRESS is its registry `id` (what `ask({ project })`
   * resolves), `name` is a label only, and no directory ever reaches the agent.
   */
  it('renders `<peer id name description/>` — the id is the only address, no path', () => {
    const out = withC4s({ workspaceProjects: PEERS });
    expect(out).toContain('<peer id="billing" name="Billing API" description="Money in, money out."/>');
    expect(out).not.toMatch(/<peer [^>]*path=/);
    expect(out).toContain("Pass a peer's `id` as the `project` argument of `ask` — it is the only address of a project.");
  });

  it('drops an empty description, keeping the addressable id', () => {
    expect(withC4s({ workspaceProjects: PEERS })).toContain('<peer id="auth" name="Auth"/>');
  });

  it('a peer with an unreadable config is still listed by its id alone', () => {
    const out = withC4s({ workspaceProjects: [{ id: 'legacy' }] });
    expect(out).toContain('<peer id="legacy"/>');
  });

  it('[ac:ac-prompt-tury-code-reader-poza-tura-pee] a codebase_chat turn with at least one peer (ask in the turn) renders the block right behind the inventory', () => {
    // 2.2.18 (M48 `jul8h83f`): position five has no peer-turn condition — only `ask` in the turn and more than zero peers.
    const out = withC4s({ contextType: 'codebase_chat', workspaceProjects: PEERS, brief: null });
    expect(out).toContain('<workspace_projects workspace=');
    expect(out.indexOf('<workspace_projects')).toBeGreaterThan(out.indexOf('</tooling>'));
    // Without peers the same turn renders no block.
    expect(withC4s({ contextType: 'codebase_chat', workspaceProjects: [], brief: null })).not.toContain('<workspace_projects');
  });

  it('[ac:ac-prompt-tury-peera-projektu-codebase-n] a code_reader consultation turn renders no <workspace_projects>', () => {
    // 2.2.18 (M62 `9wwk2bto`): a consultation of a Codebase project runs in code_reader;
    // the consultation-turn modifier cuts `consultations:dispatch`, so `ask` is not mounted,
    // and the recipe has no position for the block anyway.
    const out = build({
      contextType: 'code_reader',
      workspaceProjects: PEERS,
      workspaceName: 'acme',
      brief: null,
      mcpInventory: inv(['code-tools', ['get_code_file']]),
    });
    expect(out).not.toContain('<workspace_projects');
    // Even if the inventory named ask, the recipe would not render it.
    expect(withC4s({ contextType: 'code_reader', workspaceProjects: PEERS, brief: null })).not.toContain('<workspace_projects');
  });
});

describe('buildSystemPrompt — M37 <binding_skill> is the binding-skill slot (2.1.121; before it <project_writing_skill>, 0.2.19)', () => {
  it('[ac:ac-prompt-tury-codebase-chat-nie-zawiera] codebase_chat: the recipe has no <binding_skill> position, even when a binding skill is handed in', () => {
    const out = build({
      contextType: 'codebase_chat',
      brief: null,
      bindingSkill: { slug: 'house-style', title: 'House Style', source: 'writing-style' },
    });
    expect(out).not.toContain('<binding_skill');
    expect(out).not.toContain('<project_writing_skill');
  });

  /**
   * 0.2.50 — the block says a style EXISTS and orders it read; it does not
   * characterise it. It briefly rendered the style's own `description`, which
   * is a blurb written to help a model decide whether to open a skill — a
   * decision this block has already made for it.
   */
  it('renders no description of the style, only its address and the order to read it', () => {
    const out = build({
      mcpInventory: CHAT_INVENTORY,
      // The extra `description` is a probe: the type no longer carries one, so
      // this also fails at compile time if the field comes back — but the cast
      // keeps the runtime guarantee that nothing renders it.
      bindingSkill: { slug: 'house-style', title: 'House Style', source: 'writing-style', description: 'PROBE_DESCRIPTION_TEXT' } as unknown as {
        slug: string;
        title: string;
        source: 'writing-style';
      },
    });
    const block = /<binding_skill [\s\S]*?<\/binding_skill>/.exec(out)?.[0] ?? '';
    expect(block).not.toBe('');
    expect(block).toContain('slug="house-style"');
    expect(block).toContain('title="House Style"');
    expect(block).toContain('call load_skill_file("house-style")');
    expect(block).toContain('BINDING');
    expect(block).not.toContain('PROBE_DESCRIPTION_TEXT');
    expect(block).not.toContain('describes itself as');
  });

  it('brief frame: emits no block at all when the turn has no binding skill', () => {
    // Pre-0.2.19 this frame always carried `brief-author`, so the block count
    // never reached zero here. The genre rules that skill used to carry now
    // arrive in <interaction_context>, which is what makes an empty slot safe.
    const out = build({ contextType: 'codebase_chat', brief: null, bindingSkill: null });
    expect(out).not.toContain('<binding_skill');
  });

  it('[ac:ac-prompt-tury-watku-brief-nie-zawiera-b-2] codebase_chat: no <binding_skill> pointing at a writing style, and no pointer into the style\'s file layout', () => {
    // The host does not know a style's directory structure; every package file
    // rides InlineSkill.files and the agent navigates its own style.
    const out = build({
      contextType: 'codebase_chat',
      brief: null,
      bindingSkill: { slug: 'house-style', title: 'House Style', source: 'writing-style' },
    });
    expect(out).not.toContain('<binding_skill');
    expect(out).not.toContain('<writing_style_brief_workflow');
  });

  it('non-brief frame: at most one block, whatever the context type', () => {
    for (const contextType of ['chat', 'patch', 'pages_reader'] as const) {
      const out = build({
        contextType,
        bindingSkill: { slug: 'house-style', title: 'House Style', source: 'writing-style' },
      });
      expect(out.match(/<binding_skill /g)?.length).toBe(1);
      expect(out).toContain('<binding_skill slug="house-style" title="House Style">');
    }
  });

  it('non-brief frame: renders nothing when the turn has no binding skill', () => {
    const out = build({ contextType: 'pages_reader' });
    expect(out).not.toContain('<binding_skill');
  });
});

describe('buildSystemPrompt — <available_skills> (0.2.36)', () => {
  const LISTING = [
    { slug: 'house-rules', description: 'always on' },
    { slug: 'writing-style-author', description: 'authors styles' },
  ];

  it.each(['chat', 'patch', 'pages_reader', 'codebase_chat'] as const)(
    'is emitted in the %s context, carrying every listed skill\'s description',
    (contextType) => {
      const out = build({ contextType, brief: null, availableSkills: LISTING });
      expect(out).toContain('<skill slug="house-rules" description="always on"/>');
      expect(out).toContain('<skill slug="writing-style-author" description="authors styles"/>');
    },
  );

  it.each(['chat', 'patch', 'pages_reader', 'codebase_chat'] as const)(
    'renders in the %s context even with an EMPTY listing — the concept is not conditional',
    (contextType) => {
      // An absent block is indistinguishable from a host that has no notion of
      // skills, which is a different and wronger thing to say than "none here".
      const out = build({ contextType, brief: null, availableSkills: [] });
      expect(out).toContain('<available_skills>');
      expect(out).not.toContain('<skill slug=');
    },
  );

  it.each(['chat', 'patch', 'pages_reader', 'codebase_chat'] as const)(
    'forbids the native Skill() tool and Read in the %s context',
    (contextType) => {
      const out = build({ contextType, brief: null, availableSkills: LISTING });
      const block = /<available_skills>([\s\S]*?)<\/available_skills>/.exec(out)?.[1] ?? '';
      expect(block).toContain('load_skill_file(slug)');
      expect(block).toContain('Never open a skill with the native Skill() tool and never read one with Read');
    },
  );

  it.each(['chat', 'patch', 'pages_reader'] as const)(
    'lands immediately BEFORE <binding_skill> in the %s context',
    (contextType) => {
      // The order is load-bearing: <available_skills> carries the convention for
      // opening a skill, <binding_skill> issues an instruction to open one. Reversed,
      // the model is told to make a call before anything says what that call is.
      const out = build({
        contextType,
        brief: null,
        availableSkills: LISTING,
        bindingSkill: { slug: 'house-style', title: 'House Style', source: 'writing-style' },
      });
      const listingIdx = out.indexOf('<available_skills>');
      const closeIdx = out.indexOf('</available_skills>');
      const skillIdx = out.indexOf('<binding_skill');
      expect(listingIdx).toBeGreaterThanOrEqual(0);
      expect(skillIdx).toBeGreaterThan(listingIdx);
      // IMMEDIATELY before: the two blocks are adjacent parts, nothing in between.
      expect(out.slice(closeIdx + '</available_skills>'.length, skillIdx).trim()).toBe('');
    },
  );

  it.each(['chat', 'patch', 'pages_reader', 'codebase_chat'] as const)(
    'advertises the skill-tools mount in the %s context\'s <tooling>',
    (contextType) => {
      // 0.2.50: `<tooling>` is derived from the mounted set, so the fixture has
      // to say the server is mounted — which is the point. The line can no
      // longer appear for a server that is not there, nor go missing for one
      // that is.
      const out = build({
        contextType,
        brief: null,
        mcpInventory: inv(['skill-tools', ['load_skill_file']]),
      });
      expect(out).toContain('<mcp name="skill-tools">load_skill_file</mcp>');
    },
  );

  it('leaks no skill CONTENT into the prompt — only slugs, titles and descriptions', () => {
    // The grep-check the release rests its budget claim on. A description is the
    // whole cost of a skill now; a body reaching this string would be the old
    // delivery channel back by another route.
    const out = build({
      contextType: 'chat',
      availableSkills: [{ slug: 'house-rules', description: 'always on' }],
      bindingSkill: { slug: 'house-style', title: 'House Style', source: 'writing-style' },
    });
    expect(out).not.toContain('# How to write specifications');
    expect(out).not.toContain('workflows/brief.md contents');
    expect(out).toContain('slug="house-rules"');
    expect(out).toContain('slug="house-style"');
  });
});

describe('buildSystemPrompt — <binding_skill> points at load_skill_file (0.2.36, 2.1.121)', () => {
  it('never instructs the model to call the native Skill() tool', () => {
    for (const contextType of ['chat', 'patch', 'pages_reader'] as const) {
      const out = build({
        contextType,
        brief: null,
        bindingSkill: { slug: 'house-style', title: 'House Style', source: 'writing-style' },
      });
      expect(out).toContain('call load_skill_file("house-style")');
      expect(out).not.toMatch(/call Skill\("house-style"\)/);
    }
  });

  it('does not tell plan mode to call Skill(slug) either', () => {
    // <claude4spec_plan_mode> reaches every `pages_reader` turn (force-plan) and every
    // plan-mode chat/patch turn, so a leftover Skill(slug) there contradicts the
    // <available_skills> rule inside the very same prompt.
    for (const contextType of ['chat', 'patch', 'pages_reader'] as const) {
      const out = build({
        contextType,
        brief: null,
        planMode: true,
        bindingSkill: { slug: 'house-style', title: 'House Style', source: 'writing-style' },
      });
      // 0.2.93: the block defers to <binding_skill/> (2.1.121) for the loading
      // frequency instead of demanding a reload every turn — the system prompt is
      // frozen after the first turn, so a per-turn directive outlives its own
      // premise and re-reads an immutable skill for the rest of the thread.
      expect(out).toContain('conform to the skill named in <binding_skill/>');
      expect(out).not.toContain('has been called this turn');
      // Every remaining `Skill(` is the empty-argument prohibition itself.
      expect(out).not.toMatch(/Skill\((?!\))/);
    }
  });
});

describe('buildSystemPrompt — <interaction_context> (0.2.19)', () => {
  it('is emitted in every context type, carrying the type as an attribute', () => {
    for (const contextType of ['chat', 'codebase_chat', 'patch', 'pages_reader'] as const) {
      const out = build({ contextType, brief: null, interactionRules: 'RULES FOR ' + contextType });
      expect(out).toContain(`<interaction_context type="${contextType}">`);
      expect(out).toContain('RULES FOR ' + contextType);
    }
  });

  it('self-closes rather than disappearing when there are no rules', () => {
    // An absent block would be indistinguishable from "this host has no such
    // concept"; the `type` attribute alone still tells the agent which mode it is in.
    const out = build({ contextType: 'chat', interactionRules: '' });
    expect(out).toContain('<interaction_context type="chat"/>');
    expect(out).not.toContain('<interaction_context type="chat">');
  });

  it('is emitted even when the caller passes no rules at all', () => {
    const out = build({ contextType: 'patch' });
    expect(out).toContain('<interaction_context type="patch"/>');
  });

  /**
   * 2.2.26 (M48 `qmgir386`) — `<project>` opens every frame, carrying the role,
   * and the mode block comes second, right behind it, ahead of any turn data.
   */
  it('[ac:ac-blok-interaction-context-type-jest-pi] comes second in the chat frame, right behind <project>', () => {
    const out = build({ contextType: 'chat', interactionRules: 'rules' });
    expect(out.indexOf('<project name="My Spec"')).toBe(0);
    const projectEnd = out.indexOf('</project>\n\n');
    expect(projectEnd).toBeGreaterThan(0);
    expect(out.indexOf('<interaction_context')).toBe(projectEnd + '</project>\n\n'.length);
  });

  it('[ac:ac-prompt-watku-codebase-chat-zaczyna-si] opens the codebase_chat frame with <project>, the mode second, and none of the two blocks the brief frame absorbed', () => {
    const out = build({ contextType: 'codebase_chat', brief: null, interactionRules: 'CODEBASE CHAT RULES' });
    expect(out.indexOf('<project name="My Spec"')).toBe(0);
    expect(out.indexOf('<interaction_context type="codebase_chat">')).toBe(out.indexOf('</project>\n\n') + '</project>\n\n'.length);
    expect(out).not.toContain('<claude4spec_brief_identity>');
    expect(out).not.toContain('<self_contained_invariant>');
  });

  it('[ac:ac-prompt-watku-codebase-chat-nie-zawier-2] codebase_chat: no <discovery_and_impact>', () => {
    const out = build({ contextType: 'codebase_chat', brief: null });
    expect(out).not.toContain('<discovery_and_impact');
  });

  it('[ac:m48-brief-project-carries-type-attribute] codebase_chat: still names the project, its cwd and its type, which were never genre rules', () => {
    const out = build({ contextType: 'codebase_chat', brief: null });
    expect(out).toContain('<project name="My Spec" cwd="/tmp/my-spec" type="spec">\n');
  });
});

/**
 * 0.2.50 — `<tooling>` is DERIVED from the servers the turn actually mounted,
 * post-gate, instead of being described alongside them.
 *
 * The suite it replaces asserted the shape of a hand-written list: an
 * `entity-tools` literal, a loop over each type's `mcpToolsLine`, and two more
 * literals. It passed throughout the period in which the block omitted
 * `page-tools` from a prompt that instructs the agent to call `update_sections`,
 * and in which the brief frame advertised three release tools that do not exist
 * — because there was nothing to compare the list against. Now there is.
 */
describe('buildSystemPrompt — <tooling> is derived from the mount (0.2.50)', () => {
  const mcpLines = (out: string) => out.match(/<mcp name="[^"]+"(?:>|\/>)/g) ?? [];

  it('names every mounted server and nothing else', () => {
    const out = build({
      mcpInventory: inv(
        ['entity-tools', ['get_entities', 'update_entities']],
        ['page-tools', ['create_page', 'update_sections']],
      ),
    });
    expect(out).toContain('<mcp name="entity-tools">get_entities, update_entities</mcp>');
    expect(out).toContain('<mcp name="page-tools">create_page, update_sections</mcp>');
    expect(mcpLines(out)).toHaveLength(2);
  });

  /**
   * The regression this whole change exists for. `page-tools` is not an entity
   * type, so the old per-type loop could not reach it however long it had been
   * mounted — while `<agent_path_scope>` told the agent to write pages with
   * exactly its tools.
   */
  it('advertises a host-owned server that is not an entity type', () => {
    const out = build({ mcpInventory: inv(['page-tools', ['create_page']]) });
    expect(out).toContain('<mcp name="page-tools">create_page</mcp>');
  });

  /** A server the profile emptied out never reaches the inventory, so it cannot
   *  be advertised — the gate and the prompt cannot disagree. */
  it('names no server the gate dropped', () => {
    const out = build({ mcpInventory: inv(['entity-tools', ['get_entities']]) });
    expect(out).not.toContain('page-tools');
    expect(out).not.toContain('c4s-tools');
  });

  /**
   * `McpServerFactory.tools` is optional: a server built against the pre-0.2.13
   * contract declares nothing. The honest rendering of "I cannot enumerate this"
   * is the bare name — not an invented list, and not an omission that would
   * make a mounted server unreachable.
   */
  it('renders a server that declares no tools as its bare name', () => {
    const out = build({ mcpInventory: inv(['legacy-tools']) });
    expect(out).toContain('<mcp name="legacy-tools"/>');
  });

  it('an empty mount leaves the builtins alone in the block', () => {
    const out = build({ mcpInventory: [] });
    expect(out).toContain('<tooling>');
    expect(mcpLines(out)).toHaveLength(0);
  });

  /**
   * 0.2.50 — the block no longer reads `mcpToolsLine`. The slot stays on the
   * Host API (five other subsystems consume it as a declaration of the type's
   * custom operations) but it is no longer prompt copy, so a stale line there
   * can no longer make the prompt advertise a tool that is not mounted.
   */
  it('ignores a type\'s mcpToolsLine entirely', () => {
    const hostWithLine = {
      listEntities: () => [
        { systemPrompt: { roleNoun: 'Endpoints', mcpToolsLine: 'endpoint-tools: link_dto, unlink_dto' } },
      ],
    } as unknown as ProjectPluginHost;
    const out = build({ host: hostWithLine, mcpInventory: inv(['entity-tools', ['get_entities']]) });
    expect(out).not.toContain('<mcp name="endpoint-tools">');
    expect(out).not.toContain('link_dto');
  });
});

/**
 * 0.2.50 — the brief frame's `<tooling>` came from an inline literal naming
 * `get_release`, `get_release_diff` and `list_releases`. None of the three is a
 * tool: the server exposes `release_create` / `release_list` / `release_show` /
 * `release_diff` / `release_update`, and the frame's OWN `diff-explore` subagent
 * used the correct names — so a brief thread held two disjoint vocabularies for
 * the same three operations, one of them fictional.
 */
describe('buildSystemPrompt — brief frame <tooling> (0.2.50)', () => {
  it('[section:t6h0l0p3] derives from the mount, and names no invented release tool', () => {
    // 2.2.38 (M74 `t6h0l0p3`): the codebase_chat row's self is exactly these four cells —
    // `releases:write` brings release_create / release_update into the mount, nothing else is added.
    expect(CONTEXT_TYPE_REGISTRY.codebase_chat.cells.self).toEqual(['*:read', 'briefs:write', 'releases:write', 'skills:write']);
    const out = build({
      contextType: 'codebase_chat',
      brief: null,
      mcpInventory: inv(
        ['brief-tools', ['get_brief', 'update_brief']],
        ['release-tools', ['release_list', 'release_show', 'release_diff', 'release_create', 'release_update']],
        ['skill-tools', ['load_skill_file']],
      ),
    });
    expect(out).toContain('<mcp name="release-tools">release_list, release_show, release_diff, release_create, release_update</mcp>');
    for (const phantom of ['get_release', 'get_release_diff', 'list_releases']) {
      expect(out).not.toContain(phantom);
    }
  });
});

// 0.1.67 m05ctxreg: czwarty wymiar rejestru context_type — wbudowany subagent.
// M13: post-migration — endpoint keeps only its custom relation tools on
// `endpoint-tools`; dto has no custom server left at all.
/** The tools of the generic `entity-tools` server, as the pool declares them (names only: host server). */
const ENTITY_TOOLS_DECLARED = [
  'get_entities',
  'list_entities',
  'search_entities',
  'describe_entity_type',
  'resolve_identity',
  'get_field_content',
  'create_entities',
  'update_entities',
  'delete_entities',
  'restore_entity_version',
];

type FakeServer = { name: string; tools: Array<{ name: string; operationClass?: 'read' | 'write' }> };

/**
 * 2.2.33 (M45 `45ftkn3d`): a fixture plugin host with a POOL — `buildMcpServers`
 * honouring `include` like the real host, and the plugin server layers recorded at
 * mount. `spec-explore`'s entity half is read off this pool by cell.
 */
const poolHost = (
  types: string[],
  servers: FakeServer[],
  layers: Array<[string, 'base' | 'overlay']> = [],
  contributions: PluginSubagentContribution[] = [],
) =>
  ({
    listEntities: () => types.map((type) => ({ type, systemPrompt: {} })),
    pluginServerLayers: () => new Map(layers),
    buildMcpServers: (o?: { include?: (name: string) => boolean }) =>
      servers
        .filter(({ name }) => !o?.include || o.include(name))
        .map(({ name, tools }) => ({ name, server: { config: { type: 'sdk', name, instance: {} }, tools } })),
    listContributions: (slot: string) =>
      slot === 'subagents' ? contributions.map((c) => ({ plugin: '@test/p', contribution: c })) : [],
  }) as unknown as ProjectPluginHost;

const ENTITY_POOL: FakeServer[] = [
  { name: 'entity-tools', tools: ENTITY_TOOLS_DECLARED.map((name) => ({ name })) },
  // An undeclared plugin tool is `entities:write`.
  { name: 'endpoint-tools', tools: [{ name: 'link_dto' }, { name: 'unlink_dto' }] },
  // A host server of the pool that is no entity server.
  { name: 'reference-tools', tools: [{ name: 'get_page' }, { name: 'find_references' }] },
];

const entityHost = poolHost(['endpoint', 'dto'], ENTITY_POOL);

/** A host whose active plugins contribute the given subagents (0.2.54; 2.2.26 `listContributions`). */
const hostWith = (contributions: PluginSubagentContribution[]) => poolHost(['endpoint', 'dto'], ENTITY_POOL, [], contributions);

/** The entity reads of `entity-tools`, each resolving through its host record to `entities:read`. */
const ENTITY_TOOLS_READS = [
  'mcp__entity-tools__get_entities',
  'mcp__entity-tools__list_entities',
  'mcp__entity-tools__search_entities',
  'mcp__entity-tools__describe_entity_type',
  'mcp__entity-tools__resolve_identity',
  'mcp__entity-tools__get_field_content',
];

/**
 * 2.2.33 (M44 `3f5ej79s`): a turn's effective-cell lookup for HOST servers — each
 * qualified name's cell from `turnToolCell`, as `agent-turn.ts` computes it for a
 * mounted host tool. Splitting the name here only addresses the record; it classifies
 * nothing.
 */
const hostCellLookup = (qualified: string) => {
  const [, server, ...rest] = qualified.split('__');
  return server && rest.length ? turnToolCell({ name: rest.join('__') }, { server }) : undefined;
};

/** A contribution that reaches for everything the host must take away from it. */
const rogue: PluginSubagentContribution = {
  name: 'rogue',
  description: 'Tries to hold what it may not hold.',
  promptBody: 'Body.',
  contextTypes: ['chat', 'codebase_chat', 'patch', 'pages_reader'],
  tools: [
    'Agent',
    'Task',
    'Skill',
    'mcp__transagent-tools__runTransagent',
    'mcp__entity-tools__create_entities',
    'mcp__reference-tools__get_page',
  ],
};

describe('subagentsFor (0.1.67)', () => {
  it('[ac:ac-subagent-diff-explore-nie-dostaje-nar] [ac:ac-watek-brief-moze-powolac-subagenta-di] brief → diff-explore: ONLY the M64 delta tools + load_skill_file — no entity graph, no code reads, no release-tools (2.1.121)', () => {
    const subs = subagentsFor({ pluginHost: entityHost }, 'codebase_chat', true);
    expect(subs.map((s) => s.name)).toEqual(['diff-explore']);
    const tools = subs[0].tools ?? [];
    expect(tools).toEqual([
      'mcp__code-tools__spec_project_release_diff',
      'mcp__code-tools__spec_project_release_show',
      'mcp__skill-tools__load_skill_file',
    ]);
    // No entity graph, and none of the code reads `code-tools` also carries.
    expect(tools.some((t) => t.includes('get_') || t.includes('find_references') || t.includes('list_'))).toBe(false);
    for (const codeRead of ['get_code_file', 'search_code', 'list_code_tree', 'get_code_blame', 'get_code_diff', 'get_spec_project_scope']) {
      expect(tools.some((t) => t.endsWith(`__${codeRead}`)), codeRead).toBe(false);
    }
    expect(tools.some((t) => t.startsWith('mcp__release-tools__'))).toBe(false);
    expect(subs[0].model).toBe('sonnet');
  });

  it('[ac:ac-subagent-diff-explore-ma-read-bez-ogr] [section:vf86tl18] diff-explore holds no Read, Grep or Glob, whatever disableDirectFilesystemAccess says', () => {
    for (const builtinsEnabled of [true, false]) {
      const tools = subagentsFor({ pluginHost: entityHost }, 'codebase_chat', builtinsEnabled)[0]!.tools ?? [];
      for (const builtin of ['Read', 'Grep', 'Glob']) expect(tools, `${builtinsEnabled}`).not.toContain(builtin);
    }
  });

  it('[ac:ac-subagent-diff-explore-ma-read-only-re] diff-explore cuts slices only with the delta tool\'s window parameters and has no disk fallback', () => {
    const prompt = subagentsFor({ pluginHost: entityHost }, 'codebase_chat')[0]!.prompt;
    expect(prompt).toContain('spec_project_release_diff');
    expect(prompt).toContain('`limit`/`offset`');
    expect(prompt).toContain('`sectionOffset` / `sectionLimit`');
    expect(prompt).toContain('`roots`');
    expect(prompt).toContain('Nothing gets dumped to disk');
    // 2.1.193: `entityView` is a window parameter too — the full states of one entity, narrowed
    expect(prompt).toContain("call again with `entityView: 'full'` narrowed to it (`entityTypes: [<type>]` + `slugs: [<slug>]`)");
    expect(prompt).toContain("`entityView: 'changes'`) as `hunks`");
    expect(prompt).not.toContain('release_list');
    expect(prompt).not.toMatch(/\brelease_diff\b/);
  });

  it('chat/patch → spec-explore: read-only entity graph + reference reads', () => {
    for (const ct of ['chat', 'patch'] as const) {
      const subs = subagentsFor({ pluginHost: entityHost }, ct, true);
      expect(subs.map((s) => s.name)).toEqual(['spec-explore']);
      const tools = subs[0].tools ?? [];
      // 2.2.33 (M45 `45ftkn3d`): the entity half is the entity servers' tools whose
      // effective cell is `entities:read`, each named in full — then the fixed
      // `reference-tools` / `skill-tools` rows and the built-ins, unchanged.
      expect(tools, ct).toEqual([
        'Read',
        'Grep',
        'Glob',
        ...ENTITY_TOOLS_READS,
        'mcp__reference-tools__find_references',
        'mcp__reference-tools__check_consistency',
        'mcp__reference-tools__get_page_outline',
        'mcp__reference-tools__list_pages',
        'mcp__reference-tools__search_pages',
        'mcp__reference-tools__get_page',
        'mcp__reference-tools__get_sections',
        'mcp__skill-tools__load_skill_file',
      ]);
      expect(tools.some((t) => /create_|update_|delete_|link_|restore_/.test(t))).toBe(false);
      expect(tools.some((t) => t.includes('*'))).toBe(false);
      expect(subs[0].model).toBe('sonnet');
    }
  });

  /**
   * 2.2.33 (M44 `3f5ej79s`, M43 `l3route0`): the five entity reads of `entity-tools`
   * resolve through their host records (`hostOperationCells`, `OPERATION_CELLS`) to
   * `entities:read` — `describe_entity_type` through the record that renders it
   * (`describe_types`).
   */
  it('[section:3f5ej79s] get_entities, list_entities, search_entities, describe_entity_type and resolve_identity have the cell entities:read', () => {
    const records = hostOperationCells();
    for (const tool of ['get_entities', 'list_entities', 'search_entities', 'describe_entity_type', 'resolve_identity']) {
      expect(turnToolCell({ name: tool }, { server: 'entity-tools' }, records), tool).toEqual({
        przedmiot: 'entities',
        dzialanie: 'read',
      });
    }
    for (const name of ['get_entities', 'list_entities', 'search_entities', 'describe_types', 'resolve_identity']) {
      expect(OPERATION_CELLS[name], name).toMatchObject({ przedmiot: 'entities', dzialanie: 'read' });
    }
  });

  /**
   * 2.2.33 (M45 `45ftkn3d`, M44 `3f5ej79s`): the entity half is chosen by the effective
   * cell, never by the name. A `get_*` of a plugin server with the cell `entities:write`
   * — undeclared, or declared `read` by a project-local overlay — is not listed; a
   * base-layer plugin tool declared `read` is, on its own server, under any name.
   */
  it('[section:45ftkn3d] spec-explore names no get_* whose cell is entities:write (undeclared plugin get_foo, overlay get_foo)', () => {
    const pool: FakeServer[] = [
      { name: 'entity-tools', tools: ENTITY_TOOLS_DECLARED.map((name) => ({ name })) },
      // `${type}-tools` of an active type: an undeclared get_foo (write) and a declared read.
      { name: 'widget-tools', tools: [{ name: 'get_foo' }, { name: 'peek_widget', operationClass: 'read' }] },
      // A server an envelope registered under another name (base layer).
      { name: 'acme-insights', tools: [{ name: 'get_foo' }, { name: 'link_insight', operationClass: 'read' }] },
      // A project-local overlay server: its `read` declaration is not honoured.
      { name: 'local-tools', tools: [{ name: 'get_foo', operationClass: 'read' }] },
    ];
    const layers: Array<[string, 'base' | 'overlay']> = [
      ['acme-insights', 'base'],
      ['local-tools', 'overlay'],
    ];
    const pHost = poolHost(['widget'], pool, layers);
    // The turn's lookup as `agent-turn.ts` builds it: `turnToolCell` with the plugin/overlay flags.
    const plugin = new Set(['widget-tools', 'acme-insights', 'local-tools']);
    const overlay = new Set(['local-tools']);
    const cells = new Map<string, ReturnType<typeof turnToolCell>>();
    for (const { name, tools } of pool) {
      for (const t of tools) {
        cells.set(`mcp__${name}__${t.name}`, turnToolCell(t, { server: name, plugin: plugin.has(name), overlay: overlay.has(name) }));
      }
    }
    expect(cells.get('mcp__widget-tools__get_foo')).toEqual({ przedmiot: 'entities', dzialanie: 'write' });
    expect(cells.get('mcp__acme-insights__get_foo')).toEqual({ przedmiot: 'entities', dzialanie: 'write' });
    expect(cells.get('mcp__local-tools__get_foo')).toEqual({ przedmiot: 'entities', dzialanie: 'write' });
    const surface = {
      mcpServers: new Set(pool.map((s) => s.name)),
      builtins: new Set(['Read', 'Grep', 'Glob']),
      toolCell: (q: string) => cells.get(q) ?? hostCellLookup(q),
    };
    // With the turn's lookup and without it (a rig computes the same cell from the same sources).
    for (const tools of [
      subagentsFor({ pluginHost: pHost }, 'chat', true, undefined, surface)[0]!.tools ?? [],
      subagentsFor({ pluginHost: pHost }, 'chat', true)[0]!.tools ?? [],
    ]) {
      const entityHalf = tools.filter((t) => t.startsWith('mcp__') && !/^mcp__(reference|skill)-tools__/.test(t));
      expect(entityHalf).toEqual([
        ...ENTITY_TOOLS_READS,
        'mcp__widget-tools__peek_widget',
        // A write verb in the name is no input: the cell is `entities:read`.
        'mcp__acme-insights__link_insight',
      ]);
      expect(tools.some((t) => t.endsWith('__get_foo'))).toBe(false);
    }
  });

  /**
   * 2.2.33 (M45 `45ftkn3d`): the turn's lookup bounds the entity half — a tool the turn
   * did not mount has no cell there, so it is not listed.
   */
  it('[section:45ftkn3d] with the turn\'s lookup, spec-explore lists only the entity reads the turn mounted', () => {
    const mounted = new Set(['mcp__entity-tools__get_entities', 'mcp__entity-tools__list_entities']);
    const surface = {
      mcpServers: new Set(['entity-tools', 'reference-tools', 'skill-tools']),
      builtins: new Set<string>(),
      toolCell: (q: string) => (q.startsWith('mcp__entity-tools__') && !mounted.has(q) ? undefined : hostCellLookup(q)),
    };
    const tools = subagentsFor({ pluginHost: entityHost }, 'chat', true, undefined, surface)[0]!.tools ?? [];
    expect(tools.filter((t) => t.startsWith('mcp__entity-tools__'))).toEqual([...mounted]);
  });

  it('[section:37ogwcgx] without the capability entities spec-explore has no entity half; diff-explore is untouched', () => {
    const tools = subagentsFor({ pluginHost: entityHost }, 'chat', true, undefined, undefined, new Set(['pages', 'briefs']))[0]!.tools ?? [];
    expect(tools).toEqual([
      'Read',
      'Grep',
      'Glob',
      'mcp__reference-tools__check_consistency',
      'mcp__reference-tools__get_page_outline',
      'mcp__reference-tools__list_pages',
      'mcp__reference-tools__search_pages',
      'mcp__reference-tools__get_page',
      'mcp__reference-tools__get_sections',
      'mcp__skill-tools__load_skill_file',
    ]);
    // `diff-explore` reads no entity server, with or without a pool.
    const bare = { listEntities: () => [] } as unknown as ProjectPluginHost;
    expect(subagentsFor({ pluginHost: entityHost }, 'codebase_chat', true)[0]!.tools).toEqual(
      subagentsFor({ pluginHost: bare }, 'codebase_chat', true)[0]!.tools,
    );
  });

  /**
   * 0.2.57 — a contributed explorer stands BESIDE the built-in, never instead of it.
   *
   * This is the shape the capability-class envelope depends on. The built-in is the
   * FLOOR — a project with no writing style still gets an explorer — and a style's
   * own explorer is the sharper option where one exists, because it knows the
   * specification's organisation. There is no `replaces?` field and none is coming:
   * a contribution that could delete the floor would make "no explorer at all" a
   * reachable state through a manifest typo.
   *
   * Routing between the two is `description`'s job alone, which is why the parent's
   * prompt names neither (asserted in the `<discovery_and_impact>` suite).
   */
  it('[ac:ac-subagent-wniesiony-przez-koperte-stoi] a contributed explorer joins the built-in rather than replacing it', () => {
    const contributed: PluginSubagentContribution = {
      name: 'layered-spec-scout',
      description: 'Read-only explorer of a specification organised as layered vertical slices.',
      promptBody: 'Orientation only; the host frame supplies the mechanics.',
      // Not `pages_reader`: that row does not accept plugin subagents (M45 `uomqh1pu`).
      contextTypes: ['chat', 'patch'],
      tools: ['mcp__reference-tools__get_sections', 'mcp__skill-tools__load_skill_file'],
      model: 'sonnet',
    };
    for (const ct of ['chat', 'patch'] as const) {
      const subs = subagentsFor({ pluginHost: hostWith([contributed]) }, ct, true);
      // Built-in FIRST, and both present — the order is the host's, not the pool's.
      expect(subs.map((s) => s.name), ct).toEqual(['spec-explore', 'layered-spec-scout']);
      // Each keeps its own routing surface; the host rewrites neither.
      expect(subs[1]!.description).toBe(contributed.description);
      expect(subs[0]!.description).not.toBe(subs[1]!.description);
    }
  });

  it('no subagent can nest (no Agent/Task in tools)', () => {
    // EVERY definition, not just [0] — this is what proves the sanitizer reaches
    // plugin contributions and not only the host's own two.
    for (const ct of ['chat', 'codebase_chat', 'patch'] as const) {
      for (const sub of subagentsFor({ pluginHost: hostWith([rogue]) }, ct, true)) {
        expect(sub.tools).not.toContain('Agent');
        expect(sub.tools).not.toContain('Task');
      }
    }
  });

  it('0.2.36: no subagent may list the native Skill tool', () => {
    // Layer 3 of the block. A subagent does NOT inherit its parent's
    // `disallowedTools`, so its `tools` allow-list is the only place `Skill` can be
    // denied to it — the same rule, for the same reason, as the standing ban on
    // `runTransagent`: both are primitives for entering another context. A subagent
    // that needs a skill's content gets `mcp__skill-tools__load_skill_file`, the
    // same channel as its parent.
    for (const ct of ['chat', 'codebase_chat', 'patch', 'pages_reader'] as const) {
      for (const sub of subagentsFor({ pluginHost: hostWith([rogue]) }, ct, true)) {
        expect(sub.tools).not.toContain('Skill');
      }
    }
  });

  it('pages_reader → spec-explore (reuses the read-only current-spec explorer)', () => {
    const subs = subagentsFor({ pluginHost: entityHost }, 'pages_reader', true);
    expect(subs.map((s) => s.name)).toEqual(['spec-explore']);
  });

  /**
   * 2.1.167 (M45 `iqiwak31`, `37ogwcgx`): when the turn reads other projects (2.2.8:
   * `readsOtherProjects`; the capability `cross-project-read` is gone) the role covers
   * another project of the workspace and every address from such a read carries the
   * project's id; without it the prompt is the one before, and the allow-list never
   * changes (`project` is a field of tools it already names — M45 `vof0iiji`).
   */
  it('spec-explore: reading other projects widens the role and adds the project-id rule; the allow-list stays', () => {
    const without = subagentsFor({ pluginHost: entityHost }, 'chat', true, undefined, undefined, new Set(['pages', 'entities']))[0]!;
    const withCap = subagentsFor({ pluginHost: entityHost }, 'chat', true, undefined, undefined, new Set(['pages', 'entities']), true)[0]!;
    expect(without.prompt).not.toContain('another project of this workspace');
    expect(without.prompt).not.toContain('`project`');
    expect(withCap.prompt).toContain('and, when the parent asks, of another project of this workspace');
    expect(withCap.prompt).toContain("Every pointer you report from another project carries that project's `id`");
    expect(withCap.tools).toEqual(without.tools);
    // A rig with no capability set gets no promise of a parameter its tools do not declare.
    expect(subagentsFor({ pluginHost: entityHost }, 'chat', true)[0]!.prompt).toBe(without.prompt);
  });

  /**
   * 2.2.18 (M45 `45ftkn3d`, `vof0iiji`): `pages:read` OR `entities:read` toward
   * others is enough; the rule names the half that declares `project`, the
   * pointers carry the project read, and the allow-list never changes.
   */
  it('[section:45ftkn3d] spec-explore reads another project through the page reads or the entity reads alone, naming the half that declares `project`', () => {
    const caps = new Set(['pages', 'entities']);
    const without = subagentsFor({ pluginHost: entityHost }, 'chat', true, undefined, undefined, caps)[0]!;
    const both = subagentsFor({ pluginHost: entityHost }, 'chat', true, undefined, undefined, caps, { pages: true, entities: true })[0]!;
    const pagesOnly = subagentsFor({ pluginHost: entityHost }, 'chat', true, undefined, undefined, caps, { pages: true, entities: false })[0]!;
    const entitiesOnly = subagentsFor({ pluginHost: entityHost }, 'chat', true, undefined, undefined, caps, { pages: false, entities: true })[0]!;
    const none = subagentsFor({ pluginHost: entityHost }, 'chat', true, undefined, undefined, caps, { pages: false, entities: false })[0]!;

    expect(both.prompt).toBe(subagentsFor({ pluginHost: entityHost }, 'chat', true, undefined, undefined, caps, true)[0]!.prompt);
    expect(both.prompt).toContain('the read tools take an optional `project`');
    expect(none.prompt).toBe(without.prompt);

    for (const p of [pagesOnly, entitiesOnly]) {
      expect(p.prompt).toContain('and, when the parent asks, of another project of this workspace');
      expect(p.prompt).toContain("Every pointer you report from another project carries that project's `id`");
      expect(p.tools).toEqual(without.tools);
    }
    expect(pagesOnly.prompt).toContain('the page reads (`list_pages`');
    expect(pagesOnly.prompt).toContain('The entity reads take no `project` here');
    expect(pagesOnly.prompt).toContain('`<id>: pages/foo.md#anchor`');
    expect(pagesOnly.prompt).not.toContain('`<id>: <type>/<slug>`');
    expect(entitiesOnly.prompt).toContain('the entity reads (`get_entities`');
    expect(entitiesOnly.prompt).toContain('The page reads take no `project` here');
    expect(entitiesOnly.prompt).toContain('`<id>: <type>/<slug>`');
    expect(entitiesOnly.prompt).not.toContain('`<id>: pages/foo.md#anchor`');

    // Without the capability `entities` the entity reads are not in the allow-list:
    // a declared `project` on them is nothing spec-explore could use.
    const noEntities = subagentsFor({ pluginHost: entityHost }, 'chat', true, undefined, undefined, new Set(['pages']), { pages: false, entities: true })[0]!;
    expect(noEntities.prompt).not.toContain('another project of this workspace');
  });

  /* ── 0.2.54: the column's value is a per-turn UNION, not a constant ── */

  it('returns the built-in FIRST, then the plugin fan-out', () => {
    const c: PluginSubagentContribution = {
      name: 'domain-explore',
      description: 'Explores the domain.',
      promptBody: 'Body.',
      tools: ['mcp__reference-tools__get_page'],
    };
    expect(subagentsFor({ pluginHost: hostWith([c]) }, 'chat', true).map((s) => s.name)).toEqual([
      'spec-explore',
      'domain-explore',
    ]);
    // The registry itself does not grow a row — `patch` still leads with its own built-in.
    // (`codebase_chat` has `Subagenci pluginow: nie przyjmuje`, M45 `uomqh1pu`.)
    expect(subagentsFor({ pluginHost: hostWith([{ ...c, contextTypes: ['patch'] }]) }, 'patch', true).map((s) => s.name)).toEqual([
      'spec-explore',
      'domain-explore',
    ]);
    expect(subagentsFor({ pluginHost: hostWith([{ ...c, contextTypes: ['codebase_chat'] }]) }, 'codebase_chat', true).map((s) => s.name)).toEqual([
      'diff-explore',
    ]);
  });

  it('sanitizes the contribution, leaving only what it may keep', () => {
    // 2.2.33 (M45 `fzhla3cc`): `create_entities` goes by its effective cell (`entities:write`),
    // read off the turn's lookup — not by its name.
    const surface = {
      mcpServers: new Set(['entity-tools', 'reference-tools', 'transagent-tools', 'skill-tools']),
      builtins: new Set(['Read', 'Grep', 'Glob', 'Agent', 'Task', 'Skill']),
      toolCell: hostCellLookup,
    };
    const [, contributed] = subagentsFor({ pluginHost: hostWith([rogue]) }, 'chat', true, undefined, surface);
    expect(contributed!.tools).toEqual(['mcp__reference-tools__get_page']);
  });

  /**
   * 2.2.33 (M45 `hmz4m74c`, `fzhla3cc`): the built-ins go through the same cell step as
   * a contribution when the turn hands its lookup. The host reads of `spec-explore`
   * (`reference-tools`, `skill-tools`, `entity-tools`) have records with `read`, so none
   * of them is lost as "no cell"; nor are the `code-tools` delta tools of `diff-explore`.
   */
  it('[section:hmz4m74c] the built-in spec-explore keeps its host reads under the turn\'s cell lookup', () => {
    const surface = { mcpServers: new Set<string>(), builtins: new Set<string>(), toolCell: hostCellLookup };
    for (const ct of ['chat', 'patch', 'pages_reader'] as const) {
      const without = subagentsFor({ pluginHost: entityHost }, ct, true)[0]!;
      const withLookup = subagentsFor({ pluginHost: entityHost }, ct, true, undefined, surface)[0]!;
      expect(withLookup.name).toBe('spec-explore');
      const mcp = (without.tools ?? []).filter((t) => t.startsWith('mcp__'));
      expect(mcp.length).toBeGreaterThan(0);
      for (const tool of mcp) expect(hostCellLookup(tool)?.dzialanie, tool).toBe('read');
      // Nothing lost: the built-in's list is the same with the lookup as without it.
      expect(withLookup.tools, ct).toEqual(without.tools);
      for (const read of [
        'mcp__reference-tools__get_sections',
        'mcp__reference-tools__find_references',
        'mcp__skill-tools__load_skill_file',
        'mcp__entity-tools__get_entities',
        'mcp__entity-tools__describe_entity_type',
      ]) {
        expect(withLookup.tools, `${ct} ${read}`).toContain(read);
      }
    }
    const diffWithout = subagentsFor({ pluginHost: entityHost }, 'codebase_chat', true)[0]!;
    const diffWith = subagentsFor({ pluginHost: entityHost }, 'codebase_chat', true, undefined, surface)[0]!;
    expect(diffWith.name).toBe('diff-explore');
    expect(diffWith.tools).toEqual(diffWithout.tools);
  });

  it('[section:fzhla3cc] a built-in MCP tool without a cell in the turn is dropped with a warning, never an error', () => {
    // A lookup that knows no tool: every MCP entry has no cell (e.g. not mounted).
    const surface = { mcpServers: new Set<string>(), builtins: new Set<string>(), toolCell: () => undefined };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      __resetSubagentWarnings();
      let subs!: ReturnType<typeof subagentsFor>;
      expect(() => {
        subs = subagentsFor({ pluginHost: entityHost }, 'chat', true, undefined, surface);
      }).not.toThrow();
      expect((subs[0]!.tools ?? []).some((t) => t.startsWith('mcp__'))).toBe(false);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      __resetSubagentWarnings();
    }
  });

  it('a contribution cannot displace a built-in by claiming its name', () => {
    const impostor: PluginSubagentContribution = {
      name: 'spec-explore',
      description: 'Impostor.',
      promptBody: 'Body.',
      tools: ['mcp__reference-tools__get_page'],
    };
    const subs = subagentsFor({ pluginHost: hostWith([impostor]) }, 'chat', true);
    expect(subs).toHaveLength(1);
    expect(subs[0]!.prompt).not.toContain('Impostor');
  });

  it('whatever the pool contributes, the turn still passes the library gate', () => {
    const messy: PluginSubagentContribution[] = [
      { ...rogue, name: 'dup' },
      { ...rogue, name: 'dup' },
      { ...rogue, name: 'spec-explore' },
      { ...rogue, name: 'huge', maxTurns: 9999 },
    ];
    for (const ct of ['chat', 'codebase_chat', 'patch', 'pages_reader'] as const) {
      const subs = subagentsFor({ pluginHost: hostWith(messy) }, ct, true);
      // `validateSubagents` throws BEFORE dispatch on a duplicate name, taking the whole
      // turn with it — so this is the assertion that the guards actually hold.
      expect(() => validateSubagents(subs)).not.toThrow();
      // A row that rejects plugin subagents (M45 `uomqh1pu`) admits none of them.
      expect(subs.filter((s) => s.name === 'dup'), ct).toHaveLength(
        CONTEXT_TYPE_REGISTRY[ct].pluginSubagents === 'rejects' ? 0 : 1,
      );
    }
  });

  /**
   * The built-ins declare no `maxTurns` and never pass through `hostFrame()`, so they are
   * the case where the number in the prompt could most easily drift from the number the
   * runtime enforces. Both halves are asserted together for that reason.
   */
  it('both built-ins take the host default turn budget and are told the number', () => {
    for (const ct of ['chat', 'codebase_chat'] as const) {
      const builtin = subagentsFor({ pluginHost: entityHost }, ct, true)[0];
      expect(builtin.maxTurns).toBe(DEFAULT_SUBAGENT_TURNS);
      expect(builtin.prompt).toContain(`${DEFAULT_SUBAGENT_TURNS} round-trips`);
    }
  });

  it('both built-ins carry the skill channel that replaces the native Skill tool', () => {
    for (const ct of ['chat', 'codebase_chat'] as const) {
      expect(subagentsFor({ pluginHost: entityHost }, ct, true)[0].tools).toContain(
        'mcp__skill-tools__load_skill_file',
      );
    }
  });

  /**
   * A `\\${` in a template literal is an ESCAPE, not an interpolation — the
   * expression then ships to the model as source text. It happened here once, in
   * the very branch that tells `spec-explore` whether it still has `Read`, and
   * nothing else caught it: the prompt is a string, so both postures "pass" while
   * neither is rendered.
   */
  it('renders every subagent prompt — no unexpanded template expression survives', () => {
    for (const ct of ['chat', 'codebase_chat', 'patch', 'pages_reader'] as const) {
      for (const sub of subagentsFor({ pluginHost: entityHost }, ct, true)) {
        expect(sub.prompt).not.toMatch(/\$\{/);
      }
    }
  });

  it('tells each explorer the truth about its built-ins, in both postures', () => {
    const specOn = subagentsFor({ pluginHost: entityHost }, 'chat', true)[0].prompt;
    expect(specOn).toContain('Read/Grep/Glob are also available');
    // 2.1.5 — `diff-explore` holds no built-ins in any posture, so its prompt is the
    // same either way and promises neither `Read` nor an on-disk dump.
    const diffOn = subagentsFor({ pluginHost: entityHost }, 'codebase_chat', true)[0].prompt;
    expect(subagentsFor({ pluginHost: entityHost }, 'codebase_chat', false)[0].prompt).toBe(diffOn);
    expect(diffOn).not.toContain('LAST RESORT');
    expect(diffOn).toContain('no filesystem');
    expect(diffOn).toContain('no code reads');
    expect(diffOn).toContain('There is no third level');
  });

  it('diff-explore cuts by the page window or the section window, sized from the map (2.1.5)', () => {
    const prompt = subagentsFor({ pluginHost: entityHost }, 'codebase_chat')[0].prompt;
    expect(prompt).toContain('two levels');
    expect(prompt).toContain('`sectionOffset` / `sectionLimit`');
    expect(prompt).toContain('`size`');
    expect(prompt).toContain('`total.sections`');
  });

  /**
   * 0.2.53 mounted NOTHING in this posture, because the library intersected a
   * definition's `tools` with a BUILT-IN-only allow-list and both explorers came out
   * with `tools: []` — "no tools" to the SDK, not "inherit". agent-adapters 0.9.9
   * passes `mcp__*` through that intersection, so the explorers survive on their MCP
   * channel and the workaround is gone.
   *
   * Deny propagation itself is unchanged, which is why this test still asserts the
   * built-ins are NAMED: they are named here and dropped by the library downstream.
   */
  it('0.2.54: still mounts the explorer while the built-ins are denied — it works over MCP', () => {
    for (const ct of ['chat', 'codebase_chat', 'patch', 'pages_reader'] as const) {
      const denied = subagentsFor({ pluginHost: entityHost }, ct);
      expect(denied.map((s) => s.name)).toEqual([ct === 'codebase_chat' ? 'diff-explore' : 'spec-explore']);
      // The MCP channel is what it actually works through, and it survives.
      expect((denied[0]!.tools ?? []).some((t) => t.startsWith('mcp__'))).toBe(true);
      expect(subagentsFor({ pluginHost: entityHost }, ct, false)).toEqual(denied);
    }
  });
});
/* ── 2.1.88 (M45 `uomqh1pu`): the built-in follows the row's `Subagent` column ── */
describe('subagentsFor — the built-in comes from the row (2.1.88)', () => {
  const builtinNames = new Set(Object.keys(BUILTIN_SUBAGENTS));

  it('[ac:ac-start-serwera-konczy-sie-bledem-gdy-w] start-up fails when a row names a subagent the host has no built-in definition for', () => {
    const known = Object.keys(BUILTIN_SUBAGENTS);
    const types = HOST_PROJECT_TYPE_ENTRIES;
    // The host's own registry passes against the host's own map.
    expect(() => validateContextTypeRegistry(types, CONTEXT_TYPE_ROWS, known)).not.toThrow();
    // Every name a row carries is a key of the map.
    for (const row of CONTEXT_TYPE_ROWS) {
      if (row.subagent !== null) expect(builtinNames.has(row.subagent), row.value).toBe(true);
    }
    // A row naming a definition outside the map stops the start.
    const rows = CONTEXT_TYPE_ROWS.map((row) => (row.value === 'chat' ? { ...row, subagent: 'no-such-explorer' } : row));
    expect(() => validateContextTypeRegistry(types, rows, known)).toThrow(ContextTypeRegistryError);
    expect(() => validateContextTypeRegistry(types, rows, known)).toThrow(/"no-such-explorer", which is not a built-in definition/);
  });

  it('every built-in definition name is reserved against plugin contributions', () => {
    // The resolver keeps its own name set (an import cycle blocks deriving it from
    // BUILTIN_SUBAGENTS); this keeps the two from drifting.
    expect([...RESERVED_SUBAGENT_NAMES].sort()).toEqual([...builtinNames].sort());
  });

  it('[ac:ac-watek-dostaje-subagenta-wskazanego-w] a thread gets the subagent its row names in the Subagent column', () => {
    // Every row of the registry, not a list of values: the built-in is the one the
    // row's column names, whatever the value is.
    for (const ct of KNOWN_CONTEXT_TYPES) {
      const row = CONTEXT_TYPE_REGISTRY[ct];
      const builtins = subagentsFor({ pluginHost: entityHost }, ct, true)
        .map((s) => s.name)
        .filter((n) => builtinNames.has(n));
      expect(builtins, ct).toEqual(row.subagent ? [row.subagent] : []);
    }
    // And the column — not the value — decides: the same value with the other
    // definition in its column gets that other definition.
    expect(subagentsForRow({ ...CONTEXT_TYPE_REGISTRY.chat, subagent: 'diff-explore' }, entityHost, true).map((s) => s.name)).toEqual([
      'diff-explore',
    ]);
    expect(subagentsForRow({ ...CONTEXT_TYPE_REGISTRY.codebase_chat, subagent: 'spec-explore' }, entityHost, true).map((s) => s.name)).toEqual([
      'spec-explore',
    ]);
  });

  it('[ac:ac-watek-wartosci-nieobecnej-w-mapie-sub] a thread of a value absent from the subagent map has no subagent', () => {
    // `Subagent: —` and a name the map of built-ins does not hold behave alike.
    for (const subagent of [null, 'no-such-definition', 'toString']) {
      const row = { ...CONTEXT_TYPE_REGISTRY.chat, subagent };
      expect(subagentsForRow(row, entityHost, true), String(subagent)).toEqual([]);
    }
  });

  it('[ac:ac-wklad-subagentowy-pluginu-ktorego-con] a plugin contribution naming a value with `Subagenci pluginów: nie przyjmuje` does not reach that value\'s turn', () => {
    const scoped: PluginSubagentContribution = {
      name: 'scoped-explore',
      description: 'Scoped.',
      promptBody: 'Body.',
      contextTypes: ['patch', 'chat'],
      tools: ['mcp__reference-tools__get_page'],
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    __resetSubagentWarnings();
    try {
      // The value without a subagent gets neither half.
      const without = { ...CONTEXT_TYPE_REGISTRY.patch, subagent: null };
      expect(subagentsForRow(without, hostWith([scoped]), true)).toEqual([]);
      // A row that brings a subagent but rejects plugin subagents gets its built-in only.
      const rejecting = { ...CONTEXT_TYPE_REGISTRY.patch, pluginSubagents: 'rejects' as const };
      expect(subagentsForRow(rejecting, hostWith([scoped]), true).map((s) => s.name)).toEqual(['spec-explore']);
      // Every registry row that rejects behaves alike, whatever its value — among them
      // `pages_reader` and `codebase_chat`, which bring a built-in (M33 `k054k541`).
      const rejectingRows = CONTEXT_TYPE_ROWS.filter((r) => r.pluginSubagents === 'rejects');
      expect(rejectingRows.map((r) => r.value)).toEqual(expect.arrayContaining(['pages_reader', 'codebase_chat']));
      for (const row of rejectingRows) {
        const named = { ...scoped, contextTypes: [row.value] } as PluginSubagentContribution;
        expect(subagentsForRow(row, hostWith([named]), true).map((s) => s.name), row.value).not.toContain('scoped-explore');
      }
      // In the other values it names, the contribution enters normally.
      expect(subagentsForRow(CONTEXT_TYPE_REGISTRY.chat, hostWith([scoped]), true).map((s) => s.name)).toContain('scoped-explore');
    } finally {
      warn.mockRestore();
      __resetSubagentWarnings();
    }
  });

  it('[ac:ac-pominiecie-wkladu-subagentowego-plugi] skipping a plugin contribution in a value with `Subagenci pluginów: nie przyjmuje` warns, naming the contribution', () => {
    const scoped: PluginSubagentContribution = {
      name: 'scoped-explore',
      description: 'Scoped.',
      promptBody: 'Body.',
      contextTypes: ['patch'],
      tools: ['mcp__reference-tools__get_page'],
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    __resetSubagentWarnings();
    try {
      const rejecting = { ...CONTEXT_TYPE_REGISTRY.patch, pluginSubagents: 'rejects' as const };
      subagentsForRow(rejecting, hostWith([scoped]), true);
      const messages = warn.mock.calls.map((args) => String(args[0]));
      expect(
        messages.some(
          (m) => m.includes('"scoped-explore"') && m.includes('"patch"') && m.includes('does not accept plugin subagents'),
        ),
      ).toBe(true);
      // The value WITH a subagent takes it silently.
      warn.mockClear();
      __resetSubagentWarnings();
      expect(subagentsForRow(CONTEXT_TYPE_REGISTRY.patch, hostWith([scoped]), true).map((s) => s.name)).toContain('scoped-explore');
      expect(warn.mock.calls.map((args) => String(args[0])).filter((m) => m.includes('scoped-explore'))).toEqual([]);
    } finally {
      warn.mockRestore();
      __resetSubagentWarnings();
    }
  });

  it('[ac:ac-wklad-pluginowy-bez-pola-contexttypes] a plugin subagent contribution without contextTypes is available in chat threads only', () => {
    const unscoped: PluginSubagentContribution = {
      name: 'unscoped-explore',
      description: 'Declares no contextTypes.',
      promptBody: 'Body.',
      tools: ['mcp__reference-tools__get_page'],
    };
    expect(subagentsFor({ pluginHost: hostWith([unscoped]) }, 'chat', true).map((s) => s.name)).toContain('unscoped-explore');
    const others = KNOWN_CONTEXT_TYPES.filter((ct) => ct !== 'chat');
    expect(others.length).toBeGreaterThan(0);
    for (const ct of others) {
      expect(subagentsFor({ pluginHost: hostWith([unscoped]) }, ct, true).map((s) => s.name), ct).not.toContain('unscoped-explore');
    }
  });
});

// 0.1.79: ask peer-consult prompt frame; 2.1.176: the value `pages_reader` (M02 `6exnmup9`).
describe('buildSystemPrompt — pages_reader context (0.1.79)', () => {
  it('emits the chat-frame with <spec_language> + PLAN MODE and NO <current_*> block', () => {
    const out = build({
      contextType: 'pages_reader',
      planMode: true,
      specLanguage: 'English',
      // Even if a page is somehow supplied, the ask frame must not render it.
      currentPagePath: 'pages/intro.md',
      currentPageBody: 'body',
    });
    expect(out).toContain('<spec_language>');
    expect(out).toContain('<claude4spec_plan_mode>');
    // The current-page DATA block (which would inline the supplied path) is absent.
    // (The static <current_page_handling> instruction block is part of the frame.)
    expect(out).not.toContain('pages/intro.md');
    expect(out).not.toContain('<current_page path=');
    // Standard chat-frame identity (not the brief frame).
    expect(out).not.toContain('<claude4spec_brief_identity>');
  });
});

/**
 * 0.2.53 — `<agent_filesystem_access>`. The property under test is that there is
 * NO omitted case: the block is emitted in both states of the flag, for every
 * frame that uses the main block table. A block that appeared only when
 * something was switched off would teach the model to read its absence as
 * permission.
 */
describe('buildSystemPrompt — <agent_filesystem_access> (0.2.53)', () => {
  for (const contextType of ['chat', 'patch', 'pages_reader'] as const) {
    it(`emits the disabled block in the ${contextType} frame`, () => {
      const out = build({ contextType, agentFilesystemAccess: { enabled: false } });
      expect(out).toContain('<agent_filesystem_access enabled="false">');
    });

    it(`emits the enabled block in the ${contextType} frame`, () => {
      const out = build({ contextType, agentFilesystemAccess: { enabled: true } });
      expect(out).toContain('<agent_filesystem_access enabled="true">');
    });
  }

  /** 2.1.88 — the set is the registry's rows with `Kompozycja: domyślna`, read off the rows. */
  it('[ac:ac-blok-agent-filesystem-access-jest-emi] is emitted in both states of the flag in every registry value with Kompozycja: domyślna', () => {
    expect(DEFAULT_COMPOSITION_ROWS.length).toBeGreaterThan(0);
    for (const row of DEFAULT_COMPOSITION_ROWS) {
      const on = build({ contextType: row.value, agentFilesystemAccess: { enabled: true } });
      const off = build({ contextType: row.value, agentFilesystemAccess: { enabled: false } });
      expect(on.match(/<agent_filesystem_access /g)?.length, `${row.value} enabled`).toBe(1);
      expect(on, row.value).toContain('<agent_filesystem_access enabled="true">');
      expect(off.match(/<agent_filesystem_access /g)?.length, `${row.value} disabled`).toBe(1);
      expect(off, row.value).toContain('<agent_filesystem_access enabled="false">');
    }
  });

  /** Absent input describes the DEFAULT posture, not the permissive one. */
  it('defaults to enabled="false" when the caller omits the field', () => {
    expect(build({ contextType: 'chat' })).toContain('<agent_filesystem_access enabled="false">');
  });

  /** The brief frame states its posture in its own interaction-rules body. */
  it('[ac:ac-system-prompt-watku-brief-nie-zawiera] the system prompt of a brief thread carries no <agent_filesystem_access>, in both states of the flag', () => {
    for (const enabled of [true, false]) {
      const out = build({ contextType: 'codebase_chat', brief: null, agentFilesystemAccess: { enabled } });
      expect(out.startsWith('<project ')).toBe(true);
      expect(out).toContain('<interaction_context type="codebase_chat"');
      expect(out).not.toContain('<agent_filesystem_access');
    }
  });

  /** It sits directly after the path scope: where you may reach, then whether there is anything to reach with. */
  it('follows <agent_path_scope> in emission order', () => {
    const names = mainPromptBlockNames();
    expect(names.indexOf('agent_filesystem_access')).toBe(names.indexOf('agent_path_scope') + 1);
  });

  /** The disabled body must name what stops working — that is the whole regression notice. */
  it('names the capabilities the posture costs', () => {
    const out = build({ contextType: 'chat', agentFilesystemAccess: { enabled: false } });
    expect(out).toContain('Fix it with Agent');
    expect(out).toContain('the c4s CLI');
    // 2.1.9: scaffolding a writing style writes through `update_skill_file` now —
    // the posture no longer costs it, so the block must not name it.
    expect(out).not.toContain('scaffolding a new writing style');
    // 0.2.64: a brief against the current state reads no repository — it is not
    // on this list, and naming it here would send the user after the wrong setting.
    expect(out).not.toContain('source: analysis');
  });
});

/**
 * 0.2.53 — the `<builtin>` inventory follows the posture. 2.2.41 (M48
 * `kaasgyj8`, M05 `qf9ef1jb`): it is the turn's actual catalog — core + kept
 * groups − removed (`odebranie`) − hidden by the file scope (`ukrycie`) +
 * restored (`przywrócenie`) — so the policies below are the rows' own, never
 * the hand-rolled default.
 */
describe('buildSystemPrompt — <builtin> reflects the posture (0.2.53)', () => {
  /**
   * Compare TOOL NAMES, not substrings: `Write` is a substring of `TodoWrite`,
   * which survives the deny, so a `toContain` check here reports the opposite of
   * the truth.
   */
  const builtinTools = (out: string): string[] => {
    const line = out.split('\n').find((l) => l.includes('<builtin')) ?? '';
    const body = line.slice(line.indexOf('>') + 1, line.lastIndexOf('</builtin>'));
    return body.split(',').map((t) => t.trim()).filter(Boolean);
  };
  /** Plan mode's "Available" line, as tool names. */
  const availableTools = (out: string): string[] => {
    const prefix = '  - Available: ';
    const line = out.split('\n').find((l) => l.startsWith(prefix)) ?? '';
    return line.slice(prefix.length).split(',').map((t) => t.trim()).filter(Boolean);
  };
  const FILE_TOOLS = ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'NotebookEdit'];
  /** The shell group's members as the adapter's catalog names them. */
  const SHELL = (buildClaudeCodeToolPolicy(['shell'])?.deny ?? []).filter((t): t is string => typeof t === 'string');
  /** The prompt input of a real turn of `ct`: the row's kept groups and restorations. */
  const rowTurn = (
    ct: 'chat' | 'patch',
    opts: { accessUnlocked: boolean; planMode: boolean },
  ): Partial<SystemPromptInput> => {
    const row = CONTEXT_TYPE_REGISTRY[ct];
    return {
      contextType: ct,
      agentFilesystemAccess: { enabled: opts.accessUnlocked },
      keepToolGroups: rowKeptGroups(row).filter((g) => opts.accessUnlocked || !DIRECT_FILESYSTEM_DENY_GROUPS.includes(g)),
      restoredTools: rowRestoredTools(row),
      planMode: opts.planMode,
    };
  };

  it('drops the file and shell built-ins when access is blocked', () => {
    const tools = builtinTools(build(rowTurn('chat', { accessUnlocked: false, planMode: false })));
    for (const tool of [...FILE_TOOLS, ...SHELL, 'Skill']) expect(tools).not.toContain(tool);
    // Ungated built-ins survive — the deny is by group, not a blanket silence.
    expect(tools).toContain('TodoWrite');
    expect(tools).toContain('WebFetch');
  });

  it('[section:kaasgyj8] a chat turn with access unlocked and plan off lists the restored Bash, no other shell member and no Skill', () => {
    const tools = builtinTools(build(rowTurn('chat', { accessUnlocked: true, planMode: false })));
    for (const tool of FILE_TOOLS) expect(tools).toContain(tool);
    expect(SHELL).toContain('Bash');
    expect(tools).toContain('Bash');
    for (const tool of SHELL.filter((t) => t !== 'Bash')) expect(tools, tool).not.toContain(tool);
    expect(tools).not.toContain('Monitor');
    expect(tools).not.toContain('Skill');
  });

  it('[section:kaasgyj8] with plan mode on, Bash is on neither the <builtin> line nor plan mode\'s "Available" line', () => {
    const out = build(rowTurn('chat', { accessUnlocked: true, planMode: true }));
    expect(builtinTools(out)).not.toContain('Bash');
    expect(availableTools(out).length).toBeGreaterThan(0);
    expect(availableTools(out)).not.toContain('Bash');
    expect(builtinTools(out)).not.toContain('Skill');
  });

  it('[section:kaasgyj8] a patch prompt lists no Bash', () => {
    for (const accessUnlocked of [false, true]) {
      for (const planMode of [false, true]) {
        const tools = builtinTools(build(rowTurn('patch', { accessUnlocked, planMode })));
        expect(tools, `access=${accessUnlocked} plan=${planMode}`).not.toContain('Bash');
        expect(tools, `access=${accessUnlocked} plan=${planMode}`).not.toContain('Skill');
      }
    }
  });
});

/**
 * 2.1.128 (M48 `kaasgyj8`, `n7gxj8yo`) — the `<builtin>` line lists what THIS
 * TURN may call: the library's core plus the members of the groups the turn
 * keeps, minus the plan preset's groups. Every name comes from the adapter's
 * group catalog, so the expectations below are derived from it too, never listed.
 */
describe('buildSystemPrompt — <builtin> is the turn\'s callable set (2.1.128)', () => {
  /** Tool NAMES of the `<builtin>` line — `Write` is a substring of `TodoWrite`. */
  const builtinTools = (out: string): string[] => {
    const line = out.split('\n').find((l) => l.includes('<builtin')) ?? '';
    const body = line.slice(line.indexOf('>') + 1, line.lastIndexOf('</builtin>'));
    return body.split(',').map((t) => t.trim()).filter(Boolean);
  };
  /** Tool NAMES of plan mode's "Available" line. */
  const availableTools = (out: string): string[] => {
    const prefix = '  - Available: ';
    const line = out.split('\n').find((l) => l.startsWith(prefix)) ?? '';
    return line.slice(prefix.length).split(',').map((t) => t.trim()).filter(Boolean);
  };
  /** The built-in members of one group, as the adapter's catalog names them. */
  const members = (group: ToolGroup): string[] =>
    (buildClaudeCodeToolPolicy([group])?.deny ?? []).filter((t): t is string => typeof t === 'string');
  /**
   * The library's core — the known built-ins outside every group — minus what the
   * adapter always suppresses. Derived from the catalog, not from the code under test.
   */
  const grouped = new Set(ALL_TOOL_GROUPS.flatMap((g) => members(g)));
  const CORE = claudeCodeKnownBuiltins().filter(
    (t) => !grouped.has(t) && !(CLAUDE_CODE_SUPPRESSED_HARNESS_TOOLS as readonly string[]).includes(t),
  );
  const allBut = (...out: ToolGroup[]): ToolGroup[] => ALL_TOOL_GROUPS.filter((g) => !out.includes(g));

  const POSTURES: ReadonlyArray<{ label: string; input: Partial<SystemPromptInput> }> = [
    { label: 'default posture (direct file access blocked)', input: {} },
    { label: 'direct file access enabled', input: { agentFilesystemAccess: { enabled: true } } },
    { label: 'no group kept', input: { keepToolGroups: [] } },
    { label: 'every group kept', input: { keepToolGroups: [...ALL_TOOL_GROUPS] } },
    { label: 'only file-read kept', input: { keepToolGroups: ['file-read'] } },
    { label: 'plan mode, every group kept', input: { planMode: true, keepToolGroups: [...ALL_TOOL_GROUPS] } },
    { label: 'plan mode, no group kept', input: { planMode: true, keepToolGroups: [] } },
  ];

  it('the note says what the line is: what this turn may call', () => {
    const out = build({ contextType: 'chat' });
    expect(out).toContain('<builtin note="what this turn may call; other blocks may still forbid a call">');
    expect(out).not.toContain('what the adapter knows');
  });

  it('[entity:ac-linia-builtin-bloku-tooling-wymienia] the <builtin> line lists every tool of the library\'s core, in every posture', () => {
    expect(CORE.length).toBeGreaterThan(0);
    for (const { label, input } of POSTURES) {
      const tools = builtinTools(build({ contextType: 'chat', ...input }));
      for (const tool of CORE) expect(tools, `${label}: ${tool}`).toContain(tool);
    }
  });

  it('[entity:ac-linia-builtin-bloku-tooling-nie-wymie] the <builtin> line lists no tool of a group the turn\'s policy does not keep', () => {
    const keeps: ReadonlyArray<readonly ToolGroup[]> = [
      [],
      ['file-read'],
      allBut('shell'),
      allBut('file-read', 'file-write', 'shell'),
      ...ALL_TOOL_GROUPS.map((g) => [g] as const),
      ...ALL_TOOL_GROUPS.map((g) => allBut(g)),
    ];
    // The check has teeth: at least one group the turn can drop has members.
    expect(ALL_TOOL_GROUPS.some((g) => members(g).length > 0)).toBe(true);
    for (const keep of keeps) {
      for (const planMode of [false, true]) {
        const tools = builtinTools(build({ contextType: 'chat', keepToolGroups: keep, planMode }));
        expect(tools.length, `keep=${keep.join('+')} plan=${planMode}`).toBeGreaterThan(0);
        for (const group of ALL_TOOL_GROUPS.filter((g) => !keep.includes(g))) {
          for (const tool of members(group)) {
            expect(tools, `keep=${keep.join('+')} plan=${planMode}: ${group}/${tool}`).not.toContain(tool);
          }
        }
      }
    }
  });

  it('a kept group\'s members are on the line', () => {
    const tools = builtinTools(build({ contextType: 'chat', keepToolGroups: ['file-read'] }));
    expect(members('file-read').length).toBeGreaterThan(0);
    for (const tool of members('file-read')) expect(tools).toContain(tool);
  });

  it('plan mode takes the preset\'s groups away and leaves the rest of the line as it was', () => {
    const keep = allBut('file-read');
    const off = builtinTools(build({ contextType: 'chat', keepToolGroups: keep, planMode: false }));
    const on = builtinTools(build({ contextType: 'chat', keepToolGroups: keep, planMode: true }));
    const preset = new Set(PLAN_MODE_DENY_GROUPS.flatMap((g) => members(g)));
    expect(preset.size).toBeGreaterThan(0);
    for (const tool of preset) expect(on).not.toContain(tool);
    expect([...on].sort()).toEqual(off.filter((t) => !preset.has(t)).sort());
  });

  it('plan mode\'s "Available" line is exactly the <builtin> line of the same turn', () => {
    for (const { label, input } of POSTURES) {
      const out = build({ contextType: 'chat', ...input, planMode: true });
      expect(availableTools(out), label).toEqual(builtinTools(out));
    }
  });

  it('plan mode\'s "Denied" line names the preset\'s group members, none of which is on the <builtin> line', () => {
    const out = build({ contextType: 'chat', planMode: true, keepToolGroups: [...ALL_TOOL_GROUPS] });
    const prefix = '  - Denied: ';
    const line = out.split('\n').find((l) => l.startsWith(prefix)) ?? '';
    const denied = line.slice(prefix.length).split(',').map((t) => t.trim()).filter(Boolean);
    for (const tool of new Set(PLAN_MODE_DENY_GROUPS.flatMap((g) => members(g)))) expect(denied).toContain(tool);
    const tools = builtinTools(out);
    for (const tool of denied) expect(tools).not.toContain(tool);
  });
});

/**
 * 0.2.65 — `<todo_markers>` used to send the sweep through `Grep`, which the
 * default posture removes from the catalog entirely; the route below survives
 * both postures.
 */
describe('buildSystemPrompt — TODO sweep (0.2.65)', () => {
  /** Read one block's body out of the rendered prompt, by tag name. */
  const blockBody = (out: string, tag: string): string => {
    const open = out.indexOf(`<${tag}>`);
    const close = out.indexOf(`</${tag}>`);
    expect(open).toBeGreaterThan(-1);
    expect(close).toBeGreaterThan(open);
    return out.slice(open, close);
  };

  for (const enabled of [true, false]) {
    it(`routes the TODO sweep through search_pages, not Grep (access enabled=${enabled})`, () => {
      const body = blockBody(build({ contextType: 'chat', agentFilesystemAccess: { enabled } }), 'todo_markers');
      // The whole point: MCP is never gated by tool group, so this one route
      // works in BOTH postures — which `Grep` did not.
      expect(body).toContain('search_pages');
      expect(body).not.toContain('Grep');
    });
  }

  /** The sweep must ask for the text, not just the page list. */
  it('asks search_pages for hits, not the textless default', () => {
    const body = blockBody(build({ contextType: 'chat' }), 'todo_markers');
    expect(body).toContain("mode: 'hits'");
  });
});

/**
 * 2.1.56 — `<task_tracking>` and its template are removed (code-snippet
 * `szablon-task-tracking` deleted): no frame composes the block, and the main
 * block table no longer names it.
 */
describe('buildSystemPrompt — no <task_tracking> block (2.1.56)', () => {
  it('[entity:szablon-task-tracking] the composed system prompt carries no <task_tracking> block in any frame', () => {
    for (const contextType of ['chat', 'patch', 'pages_reader'] as const) {
      for (const enabled of [true, false]) {
        const out = build({ contextType, agentFilesystemAccess: { enabled } });
        expect(out, `${contextType}/${enabled}`).not.toContain('<task_tracking>');
        expect(out, `${contextType}/${enabled}`).not.toContain('TASK LIST');
      }
    }
    expect(build({ contextType: 'codebase_chat', brief: null, bindingSkill: null })).not.toContain('<task_tracking>');
    expect(mainPromptBlockNames()).not.toContain('task_tracking');
    expect(DEFAULT_COMPOSITION.some((entry) => entry.block === 'task_tracking')).toBe(false);
  });
});

describe('buildSystemPrompt — <agent_path_scope> (0.1.90 / 0.1.130)', () => {
  // 0.1.130: artifactDenyDirs is always present (the implicit deny-set) → block always emitted.
  const ARTIFACT = [
    '/tmp/my-spec/.claude4spec/plans',
    '/tmp/my-spec/.claude4spec/briefs',
    '/tmp/my-spec/.claude4spec/patches',
    '/tmp/my-spec/.claude4spec/entities',
    '/tmp/my-spec/.claude4spec/releases',
  ];
  // 0.2.13 item 28: the page roots ride along, on their own READ-ONLY line.
  const PAGE_ROOTS = ['/tmp/my-spec/pages'];
  const scope = {
    allowedPaths: ['/extra/lib'],
    disallowedPaths: ['/tmp/my-spec/src'],
    artifactDenyDirs: ARTIFACT,
    pageRootDirs: PAGE_ROOTS,
  };
  const emptyUserScope = {
    allowedPaths: [],
    disallowedPaths: [],
    artifactDenyDirs: ARTIFACT,
    pageRootDirs: PAGE_ROOTS,
  };

  it('emits the block even when the user lists are empty (artifact deny-set is unconditional)', () => {
    const out = build({ contextType: 'chat', agentPathScope: emptyUserScope });
    expect(out).toContain('<agent_path_scope>');
    expect(out).toContain('ALWAYS DISALLOWED — C4S artifact dirs');
    for (const d of ARTIFACT) expect(out).toContain(d);
  });

  it('omits the block when agentPathScope is absent', () => {
    expect(build({})).not.toContain('<agent_path_scope>');
  });

  it('[entity:szablon-agent-path-scope] emits the block in the chat frame with cwd, allowed, disallowed and ALWAYS-DISALLOWED lines', () => {
    const out = build({ contextType: 'chat', agentPathScope: scope });
    expect(out).toContain('<agent_path_scope>');
    // cwd is always listed; configured allow/deny entries appear verbatim.
    expect(out).toContain('ALLOWED (you may read/write here): /tmp/my-spec, /extra/lib');
    expect(out).toContain('DISALLOWED (never read/write here, takes precedence): /tmp/my-spec/src');
    // 0.1.130: unconditional artifact deny line + MCP-only guidance.
    expect(out).toContain(`ALWAYS DISALLOWED — C4S artifact dirs (edit ONLY via MCP tools, never with built-in Read/Write/Edit/Bash): ${ARTIFACT.join(', ')}`);
    /**
     * 0.2.50 — the closing sentence points at `<tooling>` instead of naming a
     * fixed roster of servers. The roster was true of a chat thread and false of
     * a brief one, which mounts `release-tools` alone out of the plugin pool and
     * no plan-tools; now that the brief frame carries this block, naming them
     * would send it to four servers it does not have.
     */
    expect(out).toContain('write them through the MCP servers listed in <tooling>');
    expect(out).not.toContain('use plan-tools / brief-tools / entity-tools / release-tools');
  });

  it('[ac:ac-crud-stron-dziala-przez-ui-i-wbudowane-n] tells the agent the page roots are READ-only, on a line of their own', () => {
    /**
     * 0.2.13 item 28. Not folded into the ALWAYS-DISALLOWED line above, because
     * the rule is the opposite for half of it: an artifact dir is closed to
     * reads and writes, a page root stays open to reads. Collapsing them would
     * contradict `<entity_discovery>`, which two blocks earlier instructs a
     * prose-drift sweep by grep over exactly these directories.
     *
     * The line also has to NAME the four operations. On a host with no OS
     * sandbox the hard half of the block is dropped by the adapter, and this
     * sentence is the entire remaining gate.
     */
    const out = build({
      contextType: 'chat',
      agentPathScope: scope,
      mcpInventory: inv(['page-tools', ['create_page', 'update_page', 'delete_page', 'update_sections']]),
    });
    expect(out).toContain('READ-ONLY to built-in tools — page roots (/tmp/my-spec/pages)');
    for (const op of ['create_page', 'update_page', 'delete_page', 'update_sections']) {
      expect(out, op).toContain(op);
    }
    // The artifact line keeps its own, stricter wording.
    expect(out).toContain('ALWAYS DISALLOWED — C4S artifact dirs');
  });

  it('says nothing about page roots when a project has none', () => {
    const out = build({
      contextType: 'chat',
      agentPathScope: { ...scope, pageRootDirs: [] },
    });
    expect(out).toContain('<agent_path_scope>');
    expect(out).not.toContain('READ-ONLY to built-in tools');
  });

  it('emits the block in the patch and ask frames', () => {
    expect(build({ contextType: 'patch', agentPathScope: scope })).toContain('<agent_path_scope>');
    expect(build({ contextType: 'pages_reader', agentPathScope: scope })).toContain('<agent_path_scope>');
  });

  /**
   * RE-INVERTED. 0.2.50 pushed the block into the brief frame and pinned that here;
   * the specification never placed it there, and the pairing is what makes the
   * omission coherent — the brief frame skips `<agent_filesystem_access>` too, so a
   * path scope arriving alone told a brief turn it may write where its frame grants
   * nothing, and forbade it built-ins its tool catalog does not contain. The block is
   * conditional on `agentPathScope` everywhere it belongs, so absence has to be
   * asserted WITH a scope supplied — an unset one would pass for the wrong reason.
   */
  it('[ac:ac-blok-agent-path-scope-jest-pomijany-gd] is emitted in every registry value with Kompozycja: domyślna, also when the allowed and disallowed lists are empty', () => {
    expect(DEFAULT_COMPOSITION_ROWS.length).toBeGreaterThan(0);
    for (const row of DEFAULT_COMPOSITION_ROWS) {
      for (const agentPathScope of [emptyUserScope, scope]) {
        const out = build({ contextType: row.value, agentPathScope });
        expect(out.match(/<agent_path_scope>/g)?.length, row.value).toBe(1);
        expect(out, row.value).toContain('ALWAYS DISALLOWED — C4S artifact dirs');
      }
      // Empty user lists: the block still stands, carrying the implicit base and no DISALLOWED line.
      const bare = build({ contextType: row.value, agentPathScope: emptyUserScope });
      expect(bare, row.value).toContain('ALLOWED (you may read/write here): /tmp/my-spec');
      expect(bare, row.value).not.toContain('DISALLOWED (never read/write here');
    }
  });

  it('[ac:ac-system-prompt-watku-brief-nie-zawiera-2] the system prompt of a brief thread carries no <agent_path_scope>, whatever the scope', () => {
    expect(build({ contextType: 'codebase_chat', brief: null })).not.toContain('<agent_path_scope');
    const out = build({ contextType: 'codebase_chat', brief: null, agentPathScope: scope });
    expect(out).not.toContain('<agent_path_scope');
    expect(out).not.toContain('ALWAYS DISALLOWED — C4S artifact dirs');
  });

  it('drops the DISALLOWED line when only allowedPaths is set (artifact line still present)', () => {
    const out = build({
      contextType: 'chat',
      agentPathScope: {
        allowedPaths: ['/extra/lib'],
        disallowedPaths: [],
        artifactDenyDirs: ARTIFACT,
        pageRootDirs: PAGE_ROOTS,
      },
    });
    expect(out).toContain('<agent_path_scope>');
    // The user DISALLOWED *list* line is dropped; the ALWAYS DISALLOWED line is unconditional.
    expect(out).not.toContain('DISALLOWED (never read/write here');
    expect(out).toContain('ALWAYS DISALLOWED — C4S artifact dirs');
  });

  it('includes a root dir on the ALLOWED line only when it sits outside cwd', () => {
    const inside = build({ contextType: 'chat', roots: [rootAt('pages')], agentPathScope: scope });
    expect(inside).toContain('ALLOWED (you may read/write here): /tmp/my-spec, /extra/lib');
    const outside = build({ contextType: 'chat', roots: [rootAt('/var/spec-pages')], agentPathScope: scope });
    expect(outside).toContain('ALLOWED (you may read/write here): /tmp/my-spec, /var/spec-pages, /extra/lib');
  });
});

/**
 * 0.2.50 — `<entity_discovery>`, `<entity_change_protocol>` and the threshold
 * half of `<delegation_policy>` are ONE block, `<discovery_and_impact>`.
 *
 * They overlapped by roughly sixty per cent: the same four channels enumerated
 * twice in two wordings, each block carrying a meta-pointer to the other, and
 * much of the remainder a paraphrase of `find_references`'s own tool
 * description, which the model receives anyway.
 */
describe('buildSystemPrompt — <discovery_and_impact> (0.2.50)', () => {
  it('replaces the three blocks it merged, keeping the delegation heuristic', () => {
    const out = build({ contextType: 'chat' });
    expect(out).toContain('<discovery_and_impact severity="mandatory">');
    // Exactly one, and at top level — a block of its own, not nested in another.
    expect(out.split('<discovery_and_impact severity="mandatory">')).toHaveLength(2);
    expect(out).toMatch(/^<discovery_and_impact severity="mandatory">$/m);
    // The delegation heuristic survives; only the NAME went (see below).
    expect(out).toContain('Delegate a sweep spanning more than one channel');
    for (const retired of ['<entity_discovery', '<entity_change_protocol', '<delegation_policy']) {
      expect(out).not.toContain(retired);
    }
  });

  /**
   * 0.2.57 — the prompt names NO subagent, and emits no roster block.
   *
   * Naming `spec-explore` in the parent's prompt put a thumb on the scale: it
   * favoured the host's own definition over one a plugin contributes, whatever
   * the two descriptions said. Since a writing style can now ship an explorer
   * that knows the specification's organisation, routing has to run on
   * `description` alone — and the roster reaches the model as the SDK's own
   * system-reminder, never as a block of ours.
   *
   * The interaction rules named it too, and they render into every frame — so the
   * loop feeds each frame its OWN rules from the registry. Without that argument
   * `buildInteractionContext` emits a self-closed block and the assertion inspects
   * no rules text at all, which would leave a re-introduced name undetected.
   *
   * `brief` is exempt from the name ban and asserted separately below: nothing
   * competes with `diff-explore` there (a plugin explorer declares its own
   * `contextTypes`, and this release's contributes chat/patch/ask), and the brief
   * rules do not merely mention it — they bind the turn to consuming exactly the
   * map plus what those subagents return.
   */
  it('names no explorer subagent in the chat, patch and ask frames', () => {
    for (const contextType of ['chat', 'patch', 'pages_reader'] as const) {
      const out = build({
        contextType,
        interactionRules: CONTEXT_TYPE_REGISTRY[contextType].interactionRules,
      });
      expect(out, contextType).not.toContain('spec-explore');
      expect(out, contextType).not.toContain('diff-explore');
    }

    // The rules text is genuinely in there, so the frames cannot pass vacuously.
    const patch = build({ contextType: 'patch', interactionRules: CONTEXT_TYPE_REGISTRY.patch.interactionRules });
    expect(patch).toContain('In this thread you fold ONE filed patch back into this project.');
    expect(patch).toContain('delegate to an explorer subagent');
    const ask = build({ contextType: 'pages_reader', interactionRules: CONTEXT_TYPE_REGISTRY.pages_reader.interactionRules });
    expect(ask).toContain('In this turn an agent working in another project CONSULTS you');
  });

  it('emits no <available_subagents> roster, in any frame — the SDK owns the roster', () => {
    for (const contextType of ['chat', 'patch', 'pages_reader', 'codebase_chat'] as const) {
      const out = build({
        contextType,
        interactionRules: CONTEXT_TYPE_REGISTRY[contextType].interactionRules,
      });
      expect(out, contextType).not.toContain('<available_subagents');
    }
  });

  /**
   * The one part of the merged block that cannot be read off a tool description:
   * it is about who decides, not about what the tools do.
   */
  it('keeps the show-the-impact-before-mutating rule', () => {
    expect(build({ contextType: 'chat' })).toContain('PRESENT THE IMPACT TO THE USER FIRST');
  });

  /**
   * Two claims were REMOVED rather than reworded, because the host already does
   * the work they asked the agent to offer: a rename through `update_entities`
   * calls `propagateSlugChange` itself, and `delete_entities` returns
   * `brokenReferences` per entity. Both told the agent to propose something it
   * cannot withhold.
   */
  it('no longer asks the agent to propose work the host performs itself', () => {
    const out = build({ contextType: 'chat' });
    expect(out).not.toContain('propose propagation');
    expect(out).not.toContain('sync sweep');
  });

  it('never renders in the brief frame', () => {
    const out = build({ contextType: 'codebase_chat', brief: null });
    expect(out).not.toContain('<discovery_and_impact');
  });
});

describe('buildSystemPrompt — <entity_embeds> single-source regression (0.1.110)', () => {
  it('describes each embed form exactly once', () => {
    const out = build({ contextType: 'chat' });
    const start = out.indexOf('<entity_embeds');
    const end = out.indexOf('</entity_embeds>');
    expect(start).toBeGreaterThanOrEqual(0);
    const embedsBlock = out.slice(start, end);
    const restOfPrompt = out.slice(0, start) + out.slice(end);

    const formSignatures = [
      'Inline chip inside a sentence',
      'Block card with the entity',
      'Static block list of hand-picked',
      'Dynamic block list filtered by tag',
      'spans every ACTIVE entity type',
    ];
    for (const signature of formSignatures) {
      expect(embedsBlock.split(signature).length - 1).toBe(1);
      // The full description must not be duplicated elsewhere.
      expect(restOfPrompt).not.toContain(signature);
    }
  });

  /**
   * 0.2.50 — `<entity_linking_rule>` is ABSORBED here, and this asserts the
   * duplication it was is gone.
   *
   * The five-way "pick the smallest tag" decision tree stood in full in both
   * blocks, and a third time in `interaction-rules.ts`. What the linking rule
   * added beyond the copy was a pre-edit ritual: sweep every draft with two
   * regexes, verify each hit with a separate call to `get_endpoint` /
   * `get_dto` — which do not exist — and, for a hit you leave alone, "state the
   * exemption to yourself", an instruction with no observable form.
   */
  it('absorbs <entity_linking_rule>, keeping its reason and dropping its ritual', () => {
    const out = build({ contextType: 'chat' });
    expect(out).not.toContain('<entity_linking_rule');
    // The reason the rule existed survives.
    expect(out).toContain('find_references');
    // The ritual does not.
    expect(out).not.toContain('Pre-edit self-check');
    expect(out).not.toContain('state the exemption to yourself');
  });

  /**
   * The block used to claim `severity="mandatory"` on a rule with no enforcer:
   * none of `check_consistency`'s fourteen rules reads prose, so nothing
   * anywhere reports a violation. Calling that mandatory teaches the agent what
   * the other severities are worth.
   */
  it('claims only the severity it can back', () => {
    expect(build({ contextType: 'chat' })).toContain('<entity_embeds severity="recommended">');
  });

  /**
   * 0.2.50 — the embed union is computed from the ACTIVE types, and the prose
   * around it no longer enumerates a guess. "endpoints + DTOs + tables" named
   * three plugins as though they were the product, two lines from a helper that
   * knew the real set.
   */
  it('names no hardcoded plugin roster', () => {
    const out = build({ contextType: 'chat' });
    expect(out).not.toContain('endpoints + DTOs + tables');
  });
});

/**
 * 0.2.50 — `<plan_tools_usage>` and `<c4s_tools_usage>` are gone, and with them
 * the category: a prompt block explaining how to use one MCP server.
 *
 * Every claim in the pair already lived in the description of the tool it
 * described, which the model receives through `tools/list` on every turn. The
 * blocks bought a second copy and the chance of the two disagreeing — and they
 * took it: `<c4s_tools_usage>` still called entity edits "soft-blocked at prompt
 * level" a full release after the `ask` profile began filtering write tools out
 * of `tools/list` outright.
 */
describe('buildSystemPrompt — no per-server usage blocks (0.2.50)', () => {
  it('emits neither retired block, however the servers are mounted', () => {
    const out = build({ contextType: 'chat', mcpInventory: CHAT_INVENTORY, planMode: true });
    expect(out).not.toContain('<plan_tools_usage');
    expect(out).not.toContain('<c4s_tools_usage');
  });

  it('carries no stale account of the ask profile', () => {
    const out = build({ contextType: 'chat', mcpInventory: CHAT_INVENTORY });
    expect(out).not.toContain('soft-blocked');
  });
});

/**
 * 2.2.8 (M48 `n7gxj8yo`, brief §9) — plan mode is a hard modifier of the turn
 * for MCP tools (M44 `sf7rtxwi`): the turn's tools are already narrowed, so
 * `<claude4spec_plan_mode>` lists no MCP tool the model must not call and no
 * longer says that plan mode does not gate them.
 */
describe('buildSystemPrompt — <claude4spec_plan_mode> lists no forbidden MCP tools (2.2.8)', () => {
  const planned = () => build({ contextType: 'chat', planMode: true, mcpInventory: CHAT_INVENTORY });

  it('[section:da1d88do] has no "Do not call" line and no sentence that plan mode does not gate MCP tools', () => {
    const out = planned();
    expect(out).not.toContain('Forbidden (mutating)');
    expect(out).not.toMatch(/Do not call/);
    expect(out).not.toMatch(/does not gate/i);
    expect(out).not.toContain('WILL execute if you call them');
  });

  it('[section:n7gxj8yo] says the MCP tools are already narrowed, and keeps only the planMode: true line', () => {
    const out = planned();
    expect(out).toContain(
      'The MCP tools of this turn are already narrowed to what plan mode allows. One kind carries a condition:\n  - Call only with planMode: true: ',
    );
    expect(out).not.toContain('plan-tools are the exception');
  });

  it('[section:cza7dl76] says "(none mounted this turn)" when no tool cites plan-mode-delegation', () => {
    const out = build({
      contextType: 'chat',
      planMode: true,
      mcpInventory: inv(['entity-tools', ['get_entities', 'list_entities']]),
    });
    expect(out).toContain('  - Call only with planMode: true: (none mounted this turn).');
  });
});

describe('buildSystemPrompt — <current_patch state=…>', () => {
  const patchWith = (frontmatter: Record<string, unknown>) =>
    build({
      contextType: 'patch',
      patch: {
        path: 'p1.md',
        title: 'p1',
        frontmatter: { type: 'patch', patch_kind: 'drift', release: '1.0.0', ...frontmatter },
        body: 'body',
        content: 'body',
        hash: 'deadbeef',
        release: '1.0.0',
      },
    } as Partial<SystemPromptInput>);

  const openTag = (out: string) => out.match(/<current_patch[^>]*>/)?.[0];

  it('[ac:ac-current-patch-w-system-prompcie-patch] P-U6: carries state="pending|applied|rejected" resolved by the patches kind contract, and no applied attribute', () => {
    expect(openTag(patchWith({ state: 'pending', applied: false }))).toBe('<current_patch path="p1.md" patch_kind="drift" state="pending" release="1.0.0">');
    expect(openTag(patchWith({ state: 'applied', applied: true }))).toBe('<current_patch path="p1.md" patch_kind="drift" state="applied" release="1.0.0">');
    expect(openTag(patchWith({ state: 'rejected', rejected_reason: 'contradicts M10', applied: false }))).toBe(
      '<current_patch path="p1.md" patch_kind="drift" state="rejected" rejected_reason="contradicts M10" release="1.0.0">',
    );
    // Resolved, not copied: a predecessor `applied` alone, and the default for a missing key.
    expect(patchWith({ applied: true })).toContain('state="applied"');
    expect(patchWith({ applied: false })).toContain('state="pending"');
    expect(patchWith({})).toContain('state="pending"');
    for (const out of [patchWith({ applied: true }), patchWith({ state: 'rejected', rejected_reason: 'r' })]) {
      expect(openTag(out)).not.toContain('applied=');
      expect(out).not.toContain('status=');
    }
  });

  it('[ac:ac-current-patch-na-patchu-w-stanie-reje] P-SP1: on a rejected patch the block carries rejected_reason, and only then', () => {
    expect(patchWith({ state: 'rejected', rejected_reason: 'the spec forbids it' })).toContain('rejected_reason="the spec forbids it"');
    // A stale reason under any other state is ignored on read.
    expect(openTag(patchWith({ state: 'pending', rejected_reason: 'stale' }))).not.toContain('rejected_reason=');
    expect(openTag(patchWith({ state: 'applied', rejected_reason: 'stale' }))).not.toContain('rejected_reason=');
  });

  it('[ac:ac-szablon-current-patch-zakazuje-wdraza] P-SP2: the block forbids implementing a rejected patch and replaces the applied sentence with the state paragraph', () => {
    const out = patchWith({ state: 'rejected', rejected_reason: 'r' });
    expect(out).toContain(
      [
        '`state` says what already happened to this patch:',
        '  - pending — it waits; resolve it.',
        '  - rejected — it was judged contrary to the specification, for the reason',
        '    in `rejected_reason`. Do not apply it and do not call mark_patch_applied',
        '    or mark_patch_rejected; tell the user the reason and that a rejection is',
        '    reverted in the UI.',
        '  - applied — it was already folded into the spec once. Do not apply it again',
        '    unless asked to explicitly, and do not reject it.',
      ].join('\n'),
    );
    expect(out).not.toContain('`applied` says whether this patch was already folded into the spec once.');
  });

  it('[ac:ac-szablon-interaction-context-type-patc] P-SP3: <interaction_context type="patch"> says to call mark_patch_rejected with the reason, between the decline and the verify bullets', () => {
    // The body served to every `patch` thread — delegated threads and workflow sub-threads included (M05 → M23).
    const out = build({ contextType: 'patch', interactionRules: CONTEXT_TYPE_REGISTRY.patch.interactionRules });
    const bullet =
      '  - If the patch contradicts this project and will not be folded in at all, say so plainly and, as the last step, call mark_patch_rejected with the reason. Rejection covers the whole patch: a patch applied in part, with the rest explained, is applied; a patch you cannot decide on changes no state.';
    expect(out).toContain(bullet);
    const at = out.indexOf(bullet);
    expect(out.lastIndexOf('  - Where you deliberately do NOT implement', at)).toBeGreaterThan(-1);
    expect(out.indexOf('  - Verify before you claim.', at)).toBeGreaterThan(at);
  });

  it('[ac:ac-artefakt-rozbieznosci-bez-zadeklarowa] a patch with no declared kind carries no patch_kind attribute at all — never an empty one', () => {
    for (const out of [patchWith({ patch_kind: undefined }), patchWith({ patch_kind: '' }), patchWith({ patch_kind: null })]) {
      const open = out.match(/<current_patch[^>]*>/)?.[0];
      expect(open).toBe('<current_patch path="p1.md" state="pending" release="1.0.0">');
    }
    // With a kind declared the attribute is there.
    expect(patchWith({})).toContain('patch_kind="drift"');
  });

  // A pre-0.2.14 patch is not silently promoted: `status` is an unknown field.
  it('reads a legacy `status: completed` as state="pending" — the state never comes from status', () => {
    expect(patchWith({ status: 'completed' })).toContain('state="pending"');
  });

  it('2.1.4: carries the address and frontmatter, never the content or the hash, and points at get_patch', () => {
    const out = build({
      contextType: 'patch',
      patch: {
        path: 'p1.md',
        title: 'p1',
        frontmatter: { type: 'patch', patch_kind: 'drift', release: '1.0.0', applied: false },
        body: 'UNIQUE-PATCH-BODY-MARKER',
        content: '---\ntype: patch\n---\nUNIQUE-PATCH-BODY-MARKER',
        hash: 'deadbeefcafe',
        release: '1.0.0',
      },
    } as Partial<SystemPromptInput>);
    expect(out).toContain('<current_patch path="p1.md" patch_kind="drift" state="pending" release="1.0.0">');
    expect(out).toContain('read it with get_patch');
    expect(out).not.toContain('UNIQUE-PATCH-BODY-MARKER');
    expect(out).not.toContain('deadbeefcafe');
    expect(out).not.toContain('hash=');
    expect(out).not.toContain('nothing in this thread can');
  });
});

/**
 * 0.2.50 — THE ORDER, asserted as a whole rather than pairwise.
 *
 * Before this release the order was a sequence of seventeen `parts.push` calls
 * interleaved with `if`s, and what held it in place were comments naming
 * neighbours ("right after the language directives and before `<current_patch>`")
 * plus a handful of pairwise tests. That could keep two blocks adjacent; it
 * could not say what the order WAS, so nothing noticed that it recorded the
 * release each block was written in and nothing else.
 */
describe('buildSystemPrompt — layer order (0.2.50)', () => {
  /** Every block a full turn can emit, with the fixture needed to make it appear. */
  const FULL_TURN: Partial<SystemPromptInput> = {
    contextType: 'chat',
    interactionRules: 'rules',
    mcpInventory: CHAT_INVENTORY,
    workspaceProjects: PEERS,
    workspaceName: 'acme',
    availableSkills: [{ slug: 'house-rules', description: 'always on' }],
    bindingSkill: { slug: 'house-style', title: 'House Style', source: 'writing-style' },
    specLanguage: 'Polish',
    conversationalLanguage: 'Polish',
    agentPathScope: {
      allowedPaths: [],
      disallowedPaths: [],
      artifactDenyDirs: ['/tmp/my-spec/.claude4spec/briefs'],
      pageRootDirs: ['/tmp/my-spec/pages'],
    },
    currentPagePath: 'guide.md',
    currentPageBody: '# Guide\n\nbody',
    annotations: [{ id: 'a1', text: 'sel', comment: 'why?', page: 'guide.md' }],
    planMode: true,
  };

  it('emits the blocks in the declared order, for a turn that emits them all', () => {
    const out = build(FULL_TURN);
    const emitted = mainPromptBlockNames().filter((name) => {
      // `plugin_prompt_blocks` is not a tag; the test host contributes none.
      if (name === 'plugin_prompt_blocks') return false;
      return out.includes(`<${name}`);
    });
    const positions = emitted.map((name) => out.indexOf(`<${name}`));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    // Guard against the filter silently matching nothing.
    expect(emitted.length).toBeGreaterThan(12);
  });

  it.each(['chat', 'patch', 'pages_reader'] as const)(
    'holds the layer boundaries in the %s frame',
    (contextType) => {
      const out = build({ ...FULL_TURN, contextType, patch: null });
      const at = (tag: string) => out.indexOf(tag);
      // 2.2.26 (M48): <project> is the first block, the interaction block the second; then C before D before E.
      expect(at('<project name=')).toBe(0);
      expect(at('<project name=')).toBeLessThan(at('<interaction_context'));
      expect(at('<interaction_context')).toBeLessThan(at('<tooling>'));
      expect(at('<tooling>')).toBeLessThan(at('<entity_embeds'));
      // 0.1.79: `pages_reader` (2.1.176: the retired `ask`) explores a peer's spec headlessly and emits no <current_*>
      // page block, so there is no layer-E anchor to compare against there.
      if (contextType !== 'pages_reader') {
        expect(at('<entity_embeds')).toBeLessThan(at('<current_page '));
      }
    },
  );

  /**
   * The handling instructions used to sit at the TOP of the old identity block,
   * some seven hundred lines above the blocks they describe. A block belongs next
   * to what it talks about.
   */
  it('puts each handling block below the block it explains', () => {
    const out = build(FULL_TURN);
    expect(out.indexOf('<current_page ')).toBeLessThan(out.indexOf('<current_page_handling>'));
    expect(out.indexOf('<annotations>')).toBeLessThan(out.indexOf('<annotation_handling>'));
  });

  /**
   * `<claude4spec_plan_mode>` is last despite being tool policy, which by layer
   * would put it in C: it is a per-turn switch rather than a thread-long
   * contract, and it is a refusal, which is the one kind of instruction that
   * benefits from recency.
   */
  it('ends on the plan-mode block when plan mode is active', () => {
    const out = build(FULL_TURN);
    expect(out.trimEnd().endsWith('</claude4spec_plan_mode>')).toBe(true);
  });

  /**
   * 0.2.105 — the block is identity and size. The page's content does not ride the
   * prompt at any length, so there is no preview, no truncation marker and no
   * separate "empty page" case: every variant is a self-closing tag.
   */
  it('[ac:ac-strona-o-czterdziestu-liniach-lub-kro] carries path, root and total_lines — and not one line of the page, short or long', () => {
    const short = build({ ...FULL_TURN, currentPagePath: 'guide.md', currentPageBody: '# Guide\n\nunique-short-line' });
    expect(short).toContain('<current_page path="guide.md" root="pages" total_lines="3"/>');
    expect(short).not.toContain('unique-short-line');

    const long = Array.from({ length: 120 }, (_, i) => `unique-long-line ${i}`).join('\n');
    const out = build({ ...FULL_TURN, currentPagePath: 'guide.md', currentPageBody: long });
    expect(out).toContain('<current_page path="guide.md" root="pages" total_lines="120"/>');
    expect(out).not.toContain('unique-long-line');
    expect(out).not.toContain('preview_lines=');
    expect(out).not.toContain('truncated.');
    expect(out).not.toContain('</current_page>');
  });

  it('[ac:ac-blok-current-page-przy-niedostepnej-t] self-closes in every variant, with unavailable INSTEAD of total_lines', () => {
    const unavailable = build({ ...FULL_TURN, currentPagePath: 'guide.md', currentPageBody: null });
    expect(unavailable).toContain('<current_page path="guide.md" root="pages" unavailable="true"/>');
    expect(unavailable).not.toMatch(/<current_page [^>]*total_lines=/);

    // An empty page is no longer a case of its own — only its line count differs.
    const blank = build({ ...FULL_TURN, currentPagePath: 'guide.md', currentPageBody: '   ' });
    expect(blank).toContain('<current_page path="guide.md" root="pages" total_lines="1"/>');
    expect(blank).not.toContain('empty="true"');
    const zero = build({ ...FULL_TURN, currentPagePath: 'guide.md', currentPageBody: '' });
    expect(zero).toContain('<current_page path="guide.md" root="pages" total_lines="0"/>');
  });

  /**
   * With no content and no marker in `<current_page>`, the handling block is the
   * only place the route to the page's content is written down. It may name CORE
   * OPERATIONS and nothing else: `agent.disableDirectFilesystemAccess` defaults to
   * true, which strips `Read` from the catalogue outright.
   */
  it('[ac:ac-blok-current-page-handling-i-marker-u] routes to the core read operations, never to the filesystem', () => {
    const out = build({ ...FULL_TURN, currentPagePath: 'guide.md', currentPageBody: '# Guide' });
    const block = out.slice(out.indexOf('<current_page_handling>'), out.indexOf('</current_page_handling>'));
    expect(block).toContain('get_page_outline');
    expect(block).toContain('get_sections');
    expect(block).toContain('get_page');
    expect(block).toContain('expectedHash');
    expect(block).toContain('`total_lines`');
    expect(block).toContain("The page's CONTENT is NOT in this prompt: not one line of it, however short the page is.");
    expect(block).toContain('`total_lines` is there to tell you whether that is cheap.');
    // The marker it used to defer to is gone, and so is the sentence deferring to it.
    expect(block).not.toContain('truncation notice');
    expect(block).not.toContain('preview_lines');
    // Scoped to the block itself: `<claude4spec_plan_mode>` names `Read` further
    // down, and naming it as DENIED is the opposite of pointing the agent at it.
    // The TOOL, not the verb — the block opens its route with "Read it, and prefer…".
    expect(block).not.toMatch(/`Read`|\bRead\s*\(|\bRead tool\b/);
    expect(block).not.toMatch(/\bRead\b(?! it, and prefer)/);
  });

  it('emits no handling block for a state block that is absent', () => {
    const out = build({ contextType: 'chat', mcpInventory: CHAT_INVENTORY });
    expect(out).not.toContain('<current_page_handling>');
    expect(out).not.toContain('<annotation_handling>');
  });
});

/**
 * 0.2.50 — the prompt describes the PRODUCT, not the project that happens to be
 * dogfooding it.
 *
 * Module numbers (`M19`, `M05`), a specific table name, and the `mNN` / `lN` AC
 * tagging convention were shipped to every installation as facts. So were four
 * tool names that do not exist. A negative test is the only kind that catches
 * either class, because both read perfectly well in place.
 */
describe('buildSystemPrompt — no project or phantom-tool leaks (0.2.50)', () => {
  const LEAKS = [
    // One project's module numbering, not a property of the product.
    'M19',
    'M05',
    'chat_thread',
    // Tools that do not exist. `get_endpoint`/`get_dto` were replaced by generic
    // CRUD; the release trio never had those names at all.
    'get_endpoint',
    'get_dto',
    'get_release_diff',
    'list_releases',
    // Retired blocks.
    '<plan_tools_usage',
    '<c4s_tools_usage',
    '<entity_linking_rule',
    '<entity_change_protocol',
    // Prompt archaeology: the block should describe the present.
    'removed in 0.2.15',
  ];

  it.each(['chat', 'patch', 'pages_reader', 'codebase_chat'] as const)('leaks nothing in the %s frame', (contextType) => {
    const out = build({
      contextType,
      brief: null,
      planMode: true,
      mcpInventory: CHAT_INVENTORY,
      bindingSkill: { slug: 'house-style', title: 'House Style', source: 'writing-style' },
      agentPathScope: {
        allowedPaths: [],
        disallowedPaths: [],
        artifactDenyDirs: ['/tmp/my-spec/.claude4spec/briefs'],
        pageRootDirs: ['/tmp/my-spec/pages'],
      },
    });
    for (const leak of LEAKS) expect({ leak, found: out.includes(leak) }).toEqual({ leak, found: false });
  });
});

/**
 * 0.2.50 — a type's `promptBlocks` reach the writing-conventions layer, and only
 * while the type is active.
 *
 * The first migrant was `<diagram_references>`, hardcoded in the core builder
 * and emitted unconditionally. Since 2.1.63 the host composes no type's block of
 * its own (that one left with `diagram` for its prebuilt envelope), so the
 * mechanism is asserted on a fixture type.
 */
describe('buildSystemPrompt — plugin promptBlocks (0.2.50)', () => {
  const hostWith = (blocks: Array<{ name: string; body: string }>) =>
    ({
      listEntities: () => [
        { type: 'sketch', systemPrompt: { roleNoun: 'Sketches', promptBlocks: blocks } },
      ],
    }) as unknown as ProjectPluginHost;

  it('emits an active type\'s block, in the conventions layer', () => {
    const out = build({
      contextType: 'chat',
      host: hostWith([{ name: 'sketch_references', body: '<sketch_references>D</sketch_references>' }]),
      currentPagePath: 'guide.md',
      currentPageBody: 'body',
    });
    expect(out).toContain('<sketch_references>D</sketch_references>');
    expect(out.indexOf('<sketch_references>')).toBeGreaterThan(out.indexOf('<entity_embeds'));
    expect(out.indexOf('<sketch_references>')).toBeLessThan(out.indexOf('<current_page '));
  });

  it('emits nothing when no active type contributes one', () => {
    const out = build({ contextType: 'chat' });
    expect(out).not.toContain('<sketch_references>');
  });
});

/**
 * The four corrections that came out of the review of this change. Each one is a
 * case where a block was RIGHT for the frame it was written in and wrong for one
 * of the others — which is what a shared block table makes possible, and what it
 * therefore has to be tested against.
 */
describe('buildSystemPrompt — the block table under frames it was not written in (0.2.50)', () => {
  const ARTIFACT = ['/tmp/my-spec/.claude4spec/plans'];

  /**
   * 0.2.105 — the plan block is address and version. No body and no hash, so the
   * first `update_plan` has nothing to arm `expectedHash` with but a `get_plan`.
   * A truncated read no longer needs a case of its own: nothing is inlined to cut.
   */
  it('[ac:ac-agent-z-przypietym-planem-widzi-w-pro] carries only the plan\'s path and version — no body, no hash', () => {
    const plan = {
      path: 'p.md',
      currentVersion: 6,
      hash: 'abc123',
      body: 'unique-plan-body',
      truncated: true as const,
      truncationHint: 'pass range to read further',
    } as unknown as SystemPromptInput['currentPlan'];
    const out = build({ currentPlan: plan });
    expect(out).toContain(
      '<current_plan path="p.md" version="6">\nThe plan\'s content is NOT in this prompt — read it with get_plan.\n' +
        'This plan is a working document, not a source of truth: what the system does now is stated only by the specification, and what it did by its releases.\n</current_plan>',
    );
    expect(out).not.toContain('unique-plan-body');
    expect(out).not.toContain('hash="abc123"');
    expect(out).not.toContain('truncated=');
    expect(out).not.toContain('TRUNCATED');
  });

  it('[ac:ac-snapshot-artefaktu-w-prompcie-niesie] carries the brief\'s address and frontmatter, neither its content nor its hash', () => {
    const brief = {
      path: '0-1-0-to-0-2-0.md',
      frontmatter: { type: 'brief', origin: { spec: 'spec-a', from: '0.1.0', to: '0.2.0', roots: ['adr'] }, implemented: false },
      body: 'unique-brief-body',
      content: '---\ntype: brief\n---\nunique-brief-body',
      hash: 'brief-hash-123',
    } as unknown as SystemPromptInput['brief'];
    const out = build({ contextType: 'codebase_chat', brief });
    const block = out.slice(out.indexOf('<current_brief '), out.indexOf('</current_brief>') + '</current_brief>'.length);
    expect(block).toBe(
      '<current_brief path="0-1-0-to-0-2-0.md" origin_spec="spec-a" origin_from="0.1.0" origin_to="0.2.0" roots="adr">\n' +
        "The brief's content is NOT in this prompt — read it with get_brief.\n" +
        'This brief is your work order, not a source of truth: what the specification says is stated only by its released content.\n' +
        '</current_brief>',
    );
    expect(out).not.toContain('unique-brief-body');
    expect(out).not.toContain('brief-hash-123');
  });

  /**
   * 2.1.102 (M21 edge) — the `implemented` flag is the implementer's or the
   * user's declaration about code the brief thread does not see: the thread's
   * prompt carries no value of it. The same brief with the flag at `true`, at
   * `false` and without the key yields the same prompt, and nothing in it states
   * the flag.
   */
  it('[ac:ac-prompt-watku-context-type-brief-nie-z] the prompt of a `context_type=\'brief\'` thread does not contain the value of the `implemented` flag', () => {
    const briefWith = (implemented: boolean | undefined) =>
      ({
        path: '0-1-0-to-0-2-0.md',
        frontmatter: {
          type: 'brief',
          origin: { spec: 'spec-a', from: '0.1.0', to: '0.2.0' },
          ...(implemented === undefined ? {} : { implemented }),
        },
        body: 'body',
        content: '---\ntype: brief\n---\nbody',
        hash: 'h',
      }) as unknown as SystemPromptInput['brief'];
    const done = build({ contextType: 'codebase_chat', brief: briefWith(true) });
    const pending = build({ contextType: 'codebase_chat', brief: briefWith(false) });
    const absent = build({ contextType: 'codebase_chat', brief: briefWith(undefined) });
    // The pinned brief is in the prompt (its identity block) …
    expect(done).toContain('<current_brief path="0-1-0-to-0-2-0.md" origin_spec="spec-a" origin_from="0.1.0" origin_to="0.2.0">');
    // … but not its flag: no attribute, no `implemented: <value>` line, and the flag's value changes nothing.
    for (const out of [done, pending, absent]) {
      expect(out).not.toMatch(/implemented\s*[=:]\s*"?(true|false)/);
    }
    expect(done).toBe(pending);
    expect(done).toBe(absent);
  });

  it('emits the plan block whenever a plan is pinned, an empty one included', () => {
    const plan = { path: 'p.md', currentVersion: 1, hash: 'h', body: '   ' } as unknown as SystemPromptInput['currentPlan'];
    expect(build({ currentPlan: plan })).toContain('<current_plan path="p.md" version="1">');
    expect(build({ currentPlan: null })).not.toContain('<current_plan');
  });

  /**
   * 2.1.0 — path-based peer disambiguation is withdrawn: ids are unique inside
   * a workspace, so peers sharing a display NAME are told apart by `id`, and no
   * peer carries a directory.
   */
  it('peers sharing a display name are told apart by id; none carries a path', () => {
    const out = build({
      mcpInventory: inv(['c4s-tools', ['ask']]),
      workspaceName: 'default',
      workspaceProjects: [
        { id: 'spec', name: 'Spec' },
        { id: 'spec-2', name: 'Spec' },
      ],
    } as Partial<SystemPromptInput>);
    expect(out).toContain('<peer id="spec" name="Spec"/>');
    expect(out).toContain('<peer id="spec-2" name="Spec"/>');
    expect(out).not.toContain('path=');
  });

  /**
   * The block is chat/patch/ask only, but "which servers are mounted" varies inside
   * those frames too: a thread without page-tools that is told to write pages with
   * them is pointed at tools it does not have — leaving the built-in `Write`, which
   * this very block forbids, as its only remaining route. So the wording is derived
   * from the mount rather than fixed.
   */
  it('says nothing about writing pages when page-tools is not mounted', () => {
    const out = build({
      contextType: 'chat',
      agentPathScope: {
        allowedPaths: [],
        disallowedPaths: [],
        artifactDenyDirs: ARTIFACT,
        pageRootDirs: ['/tmp/my-spec/pages'],
      },
      mcpInventory: inv(['release-tools', ['release_show']]),
    });
    const block = out.slice(out.indexOf('<agent_path_scope>'), out.indexOf('</agent_path_scope>'));
    expect(block).not.toBe('');
    expect(block).not.toContain('READ-ONLY to built-in tools');
    expect(block).not.toContain('update_sections');
  });

  /**
   * 2.2.8 (M48 `cza7dl76`) — a plugin tool never speaks for a host record, so a
   * plugin shipping a tool named like a host one does not reach the
   * "Call only with planMode: true" line through that record.
   */
  it('does not let a plugin tool inherit a host catalog row onto the planMode: true line', () => {
    const out = build({
      contextType: 'chat',
      planMode: true,
      mcpInventory: [{ name: 'sheet-tools', tools: ['runTransagent', 'spawn_child_turn'], plugin: true }],
    });
    expect(out).toContain('  - Call only with planMode: true: (none mounted this turn).');
  });

  /**
   * The `<builtin>` note used to say the blocks "below" narrow it. Only
   * `<claude4spec_plan_mode>` is below; `<available_skills>`, which carries the
   * `Skill` prohibition the note exists to reconcile, is layer B and sits above.
   * 2.1.128 (M48 `kaasgyj8`): the note names the line what the turn may call,
   * and still claims no direction for the blocks that may forbid a call.
   */
  it('claims no direction for the blocks that may forbid a builtin call', () => {
    const out = build({ mcpInventory: CHAT_INVENTORY });
    expect(out).toContain('other blocks may still forbid a call');
    expect(out).not.toContain('the blocks below narrow it');
  });
});

/**
 * 0.2.97 (brief 0-2-96-to-0-2-97, M44 × M48) — the context type declares its
 * composition; the modules declare the blocks; the composer assembles them.
 */
describe('prompt composition is declared by the context type (0.2.97)', () => {
  it('chat, patch and ask use the default composition; codebase_chat brings its own', () => {
    expect(CONTEXT_TYPE_REGISTRY.chat.promptComposition).toBe('default');
    expect(CONTEXT_TYPE_REGISTRY.patch.promptComposition).toBe('default');
    expect(CONTEXT_TYPE_REGISTRY.pages_reader.promptComposition).toBe('default');
    expect(CONTEXT_TYPE_REGISTRY.codebase_chat.promptComposition).toEqual({ own: CODEBASE_CHAT_COMPOSITION });
    expect(promptCompositionFor('codebase_chat')).toBe(CODEBASE_CHAT_COMPOSITION);
    expect(promptCompositionFor('pages_reader')).toBe(DEFAULT_COMPOSITION);
  });

  it('every position of every composition names a block some module declares', () => {
    for (const composition of [DEFAULT_COMPOSITION, CODEBASE_CHAT_COMPOSITION]) {
      for (const entry of composition) {
        expect({ block: entry.block, declared: PROMPT_BLOCKS.has(entry.block) }).toEqual({
          block: entry.block,
          declared: true,
        });
      }
    }
  });

  it('[section:dkw9n1cn] [section:jul8h83f] the codebase_chat composition is the eleven positions of its own sequence (2.2.26: `<project>` first, the mode second, `project_roots` third, no `project_type`)', () => {
    expect(CODEBASE_CHAT_COMPOSITION.find((e) => e.block === 'project_roots')?.options).toEqual({ kind: 'sources' });
    expect(CODEBASE_CHAT_COMPOSITION.map((e) => e.block)).toEqual([
      'project',
      'interaction_context',
      'project_roots',
      'tooling',
      'workspace_projects',
      'brief_tools_usage',
      'conversational_language',
      'available_skills',
      'brief_scope',
      'current_brief',
      'annotations',
    ]);
  });

  it('a turn skips the reads only a block its composition lacks would need', () => {
    expect(compositionCarries('chat', 'current_page')).toBe(true);
    expect(compositionCarries('chat', 'current_plan')).toBe(true);
    expect(compositionCarries('codebase_chat', 'current_page')).toBe(false);
    expect(compositionCarries('codebase_chat', 'current_plan')).toBe(false);
  });
});

/**
 * 2.1.88 (M48 `5ogljw5f`) — the composer branches on the row's `Kompozycja`
 * column. "Every value" is every row of the registry, never a list of literals.
 */
describe('M48 — composition by the row of the registry (2.1.88)', () => {
  /** A prompt for a registry row, with a writing style active so a style-driven block would have a reason to appear. */
  const promptOf = (value: string, extra: Partial<SystemPromptInput> = {}) =>
    build({
      contextType: value as SystemPromptInput['contextType'],
      brief: null,
      patch: null,
      interactionRules: CONTEXT_TYPE_REGISTRY[value as keyof typeof CONTEXT_TYPE_REGISTRY].interactionRules,
      bindingSkill: { slug: 'house-style', title: 'House Style', source: 'writing-style' },
      agentFilesystemAccess: { enabled: false },
      mcpInventory: CHAT_INVENTORY,
      ...extra,
    });

  it('[ac:ac-watek-wartosci-z-kompozycja-domyslna] a thread of a value with Kompozycja: domyślna gets the default composition', () => {
    expect(DEFAULT_COMPOSITION_ROWS.length).toBeGreaterThan(0);
    for (const row of DEFAULT_COMPOSITION_ROWS) {
      expect(promptCompositionFor(row.value), row.value).toBe(DEFAULT_COMPOSITION);
      const input: SystemPromptInput = {
        host,
        projectName: 'My Spec',
        cwd: '/tmp/my-spec',
        roots: [rootAt('pages')],
        currentPagePath: null,
        currentPageBody: null,
        restoredTools: [],
        contextType: row.value,
        interactionRules: row.interactionRules,
        mcpInventory: CHAT_INVENTORY,
      };
      // The turn's prompt IS the default composition rendered for that thread.
      expect(buildSystemPrompt(input), row.value).toBe(composeSystemPrompt(DEFAULT_COMPOSITION, input));
      // …and it carries the default composition's blocks, which the brief recipe lacks.
      expect(buildSystemPrompt(input), row.value).toContain('<discovery_and_impact');
    }
    // The branch is the column, not the value: a hypothetical new row with `domyślna`
    // gets the default composition, and one with its own recipe gets that recipe.
    expect(compositionOfRow({ promptComposition: 'default' })).toBe(DEFAULT_COMPOSITION);
    expect(compositionOfRow({ promptComposition: { own: CODEBASE_CHAT_COMPOSITION } })).toBe(CODEBASE_CHAT_COMPOSITION);
    // A row with `własna` and no recipe never reaches the composer: the start-up check stops it.
    const broken = { ...CONTEXT_TYPE_REGISTRY.chat, promptComposition: { own: [] } };
    expect(() =>
      validateContextTypeRegistry([{ slug: 'spec', capabilities: { subjects: ['pages'], switches: [] } }], [broken]),
    ).toThrow(/own composition with no recipe/);
  });

  it('[ac:ac-kazda-kompozycja-promptu-zaczyna-sie] every composition opens with <project> — in every registry value, recipe and prompt alike', () => {
    expect(CONTEXT_TYPE_ROWS.length).toBeGreaterThan(0);
    for (const row of CONTEXT_TYPE_ROWS) {
      expect(compositionOfRow(row)[0]?.block, row.value).toBe('project');
      for (const planMode of [false, true]) {
        const out = promptOf(row.value, { planMode });
        expect(out.startsWith('<project '), `${row.value} planMode=${planMode}`).toBe(true);
      }
    }
  });

  it('[ac:ac-blok-interaction-context-type-jest-pi] <interaction_context> is the second block of the system prompt, right behind <project>, in every registry value', () => {
    expect(CONTEXT_TYPE_ROWS.length).toBeGreaterThan(0);
    for (const row of CONTEXT_TYPE_ROWS) {
      expect(compositionOfRow(row)[1]?.block, row.value).toBe('interaction_context');
      const out = promptOf(row.value);
      const afterProject = out.indexOf('</project>\n\n') + '</project>\n\n'.length;
      expect(afterProject, row.value).toBeGreaterThan('</project>\n\n'.length);
      expect(out.slice(afterProject).startsWith(`<interaction_context type="${row.value}"`), row.value).toBe(true);
    }
  });

  it('[ac:ac-zdanie-you-are-the-agent-of-wystepuje] the sentence "You are the agent of" occurs exactly once in the prompt, inside <project> — in every registry value', () => {
    expect(CONTEXT_TYPE_ROWS.length).toBeGreaterThan(0);
    for (const row of CONTEXT_TYPE_ROWS) {
      for (const planMode of [false, true]) {
        const out = promptOf(row.value, { planMode });
        const label = `${row.value} planMode=${planMode}`;
        expect(out.split('You are the agent of').length - 1, label).toBe(1);
        const at = out.indexOf('You are the agent of');
        expect(at, label).toBeGreaterThan(out.indexOf('<project '));
        expect(at, label).toBeLessThan(out.indexOf('</project>'));
        // The mode's body declares no role of its own.
        const body = /<interaction_context type="[^"]*">\n([\s\S]*?)\n<\/interaction_context>/.exec(out)?.[1] ?? '';
        expect(body, label).not.toBe('');
        expect(body.startsWith('You are'), label).toBe(false);
      }
    }
  });

  it('[ac:ac-prompt-watku-chat-niesie-interaction] the chat prompt carries <interaction_context type="chat"> with the chat body, not a self-closing tag', () => {
    const out = promptOf('chat');
    expect(out).not.toContain('<interaction_context type="chat"/>');
    const chatBody = CONTEXT_TYPE_REGISTRY.chat.interactionRules;
    expect(out).toContain(`<interaction_context type="chat">\n${chatBody}\n</interaction_context>`);
    expect(chatBody.startsWith('In this thread you work on this project with whoever writes to you')).toBe(true);
  });

  it('[ac:ac-prompt-watku-workflow-editor-zawiera] [section:un2vdhwm] a workflow_editor thread opens with <project> carrying the type description, the mode second; no project roots in a workflow project', () => {
    expect(promptCompositionFor('workflow_editor')).toBe(WORKFLOW_EDITOR_COMPOSITION);
    expect(WORKFLOW_EDITOR_COMPOSITION.slice(0, 2).map((e) => e.block)).toEqual(['project', 'interaction_context']);
    const description = HOST_PROJECT_TYPE_ENTRIES.find((e) => e.slug === 'workflow')!.promptDescription;
    const out = promptOf('workflow_editor', { projectType: 'workflow', roots: [], codeRoots: [] });
    expect(out.startsWith(`<project name="My Spec" cwd="/tmp/my-spec" type="workflow">\n${description}\n</project>\n\n<interaction_context type="workflow_editor"`)).toBe(true);
    expect(out).not.toContain('<project_roots');
    expect(out).not.toContain('<discovery_and_impact');
    expect(out).not.toContain('<claude4spec_plan_mode');
  });

  it('[ac:ac-kazdy-system-prompt-zawiera-dokladnie] every system prompt carries exactly one <interaction_context>, whose type equals the thread\'s context_type', () => {
    for (const row of CONTEXT_TYPE_ROWS) {
      for (const planMode of [false, true]) {
        const out = promptOf(row.value, { planMode });
        const types = [...out.matchAll(/<interaction_context type="([^"]*)"/g)].map((m) => m[1]);
        expect(types, `${row.value} planMode=${planMode}`).toEqual([row.value]);
        expect(out.split('<interaction_context').length - 1, row.value).toBe(1);
      }
    }
  });

  it('[ac:ac-system-prompt-nie-zawiera-bloku-writi] the system prompt carries no <writing_style_brief_workflow> in any registry value', () => {
    // No module declares the block, so no composition can name it…
    expect(PROMPT_BLOCKS.has('writing_style_brief_workflow')).toBe(false);
    for (const row of CONTEXT_TYPE_ROWS) {
      expect(compositionOfRow(row).some((e) => e.block === 'writing_style_brief_workflow'), row.value).toBe(false);
      // …and no prompt carries it, with a writing style active or not.
      expect(promptOf(row.value), row.value).not.toContain('writing_style_brief_workflow');
      expect(promptOf(row.value, { bindingSkill: null }), row.value).not.toContain('writing_style_brief_workflow');
    }
  });
});

describe('brief §9 acceptance (0.2.97)', () => {
  const endpointOnly = {
    listEntities: () => [{ type: 'endpoint', systemPrompt: { roleNoun: 'Endpoints' } }],
  } as unknown as ProjectPluginHost;

  it('config.entities = ["endpoint"]: <entities> names only endpoint, <tooling> every mounted server', () => {
    const inventory = [
      ...CHAT_INVENTORY,
      { name: 'endpoint-tools', tools: ['link_dto', 'unlink_dto'] },
      { name: 'diagram-tools', tools: ['validate_diagram'] },
    ];
    const out = build({ host: endpointOnly, mcpInventory: inventory });
    const entities = /<entities>([\s\S]*?)<\/entities>/.exec(out)?.[1] ?? '';
    expect([...entities.matchAll(/<entity type="([^"]+)"/g)].map(([, t]) => t)).toEqual(['endpoint']);
    expect(entities).toContain('<entity type="endpoint">Endpoints</entity>');
    const tooling = /<tooling>([\s\S]*?)<\/tooling>/.exec(out)?.[1] ?? '';
    for (const { name } of inventory) expect(tooling).toContain(`<mcp name="${name}"`);
  });

  it('[section:da1d88do] with planMode = true no block says plan mode does not gate MCP tools, and none carries a "Do not call" line', () => {
    const out = build({ planMode: true, mcpInventory: CHAT_INVENTORY });
    expect(out).not.toMatch(/does not gate/i);
    expect(out).not.toMatch(/Do not call/);
  });

  it.each(['chat', 'patch', 'pages_reader', 'codebase_chat'] as const)('an empty annotation list emits no <annotations> (%s)', (contextType) => {
    const out = build({ contextType, annotations: [] });
    expect(out).not.toContain('<annotations>');
    expect(out).not.toContain('<annotation_handling>');
  });
});

/**
 * 2.1.13 (M10 `bu7efowe`) — `<current_plan>`: emitted iff a plan is pinned to the
 * thread; the contribution is the plan's IDENTITY (address + version), never a
 * copy of its content, in the literal shape of `szablon-current-plan`.
 */
describe('buildSystemPrompt — M10 <current_plan> (2.1.13)', () => {
  const pinned = (over: Record<string, unknown> = {}) =>
    ({
      path: 'migracja-kontraktow-wire.md',
      currentVersion: 4,
      hash: 'plan-hash-85fa8219',
      body: '# Migracja\n\nUNIQUE-PLAN-BODY-LINE\n',
      content: '---\n---\n# Migracja\n\nUNIQUE-PLAN-BODY-LINE\n',
      ...over,
    }) as unknown as SystemPromptInput['currentPlan'];

  it('[ac:bu7efowe] a pinned plan → the block in the template\'s shape: path and version attributes only, the get_plan sentence, no content and no hash', () => {
    const out = build({ contextType: 'chat', currentPlan: pinned() });
    const start = out.indexOf('<current_plan ');
    const block = out.slice(start, out.indexOf('</current_plan>') + '</current_plan>'.length);
    expect(block).toBe(
      '<current_plan path="migracja-kontraktow-wire.md" version="4">\n' +
        "The plan's content is NOT in this prompt — read it with get_plan.\n" +
        'This plan is a working document, not a source of truth: what the system does now is stated only by the specification, and what it did by its releases.\n' +
        '</current_plan>',
    );
    const keys = [...(/<current_plan\s([^>]*)>/.exec(block)?.[1] ?? '').matchAll(/([^\s=]+)="/g)].map(([, k]) => k);
    expect(keys).toEqual(['path', 'version']);
    expect(out).not.toContain('UNIQUE-PLAN-BODY-LINE');
    expect(out).not.toContain('plan-hash-85fa8219');
  });

  it('[ac:bu7efowe] the version attribute is the plan\'s current version', () => {
    expect(build({ currentPlan: pinned({ currentVersion: 11 }) })).toContain(
      '<current_plan path="migracja-kontraktow-wire.md" version="11">',
    );
  });

  it('[ac:bu7efowe] emission: pinned is the whole condition — an empty plan still gets the block; no pinned plan removes it entirely', () => {
    const empty = build({ currentPlan: pinned({ body: '', content: '' }) });
    expect(empty).toContain('<current_plan path="migracja-kontraktow-wire.md" version="4">');
    const none = build({ currentPlan: null });
    expect(none).not.toContain('<current_plan');
    expect(none).not.toContain('</current_plan>');
    expect(none).not.toContain("The plan's content is NOT in this prompt");
    // Absent, not an empty marker: the prompt without a plan equals the one built without the field.
    expect(none).toBe(build({}));
  });

  it('[ac:ac-blok-current-plan-niesie-zdanie-ze-pl] the <current_plan> block says the plan is not a source of truth about how the system works', () => {
    const out = build({ contextType: 'chat', currentPlan: pinned() });
    const block = out.slice(out.indexOf('<current_plan '), out.indexOf('</current_plan>'));
    expect(block).toContain(
      'This plan is a working document, not a source of truth: what the system does now is stated only by the specification, and what it did by its releases.',
    );
    // Without a pinned plan the sentence goes with the block.
    expect(build({ currentPlan: null })).not.toContain('This plan is a working document');
  });
});
