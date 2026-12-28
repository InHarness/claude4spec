/**
 * 2.2.18 — M76 — Project Type: Agent (brief §1.1). The type entry (`19o25t3k`
 * identity, `1ktdyl10` subjects and modes towards others, `mfl64wcc` no type
 * steps, `9dzeprhi` the entry page), its place in the registry (position 60,
 * right after Workflow), its activation (the entry page from the template), its
 * default context type (`chat`) and the body of its `<project>` prompt block
 * (the `promptDescription` of the `project-type-entry` record `agent`; 2.2.26 — the
 * separate `<project_type>` block is gone).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import Database from 'better-sqlite3';
import { buildProjectTypeRegistry, hostProjectTypeRegistry, typeItemsOf } from './registry.js';
import { AGENT_PROJECT_TYPE, HOST_PROJECT_TYPE_ENTRIES } from './entries.js';
import { hostCapabilityRegistry } from './capabilities.js';
import { buildFieldRegistry } from '../settings/registry.js';
import { projectTypesRouter } from '../workspace/routes.js';
import { WorkspaceRegistry } from '../workspace/registry.js';
import { activateProjectDir, writeStarterContent } from '../workspace/bootstrap.js';
import { configRouter } from '../routes/config.js';
import type { SkillRegistry } from '../services/skill-registry.js';
import { buildSystemPrompt, contextTypesFor } from '../services/chat-context.js';
import { defaultContextType, validateContextTypeRegistry } from '../services/context-types/registry.js';
import { projectTypePromptBody } from '../services/system-prompt/blocks/m57-project-types.js';
import type { ProjectPluginHost } from '../core/plugin-host/types.js';
import { ChatService } from '../services/chat.js';
import { runMigrations } from '../db/migrate.js';
import { threadsRouter } from '../routes/threads.js';
import { chatRouter } from '../routes/chat.js';
import { errorHandler } from '../routes/errors.js';
import { cellModeOf } from '../../shared/project-types.js';
import type { ActiveAdapter, AgentTurnDeps, AgentTurnInput, PendingInput } from '../routes/agent-turn.js';

const rig = vi.hoisted(() => ({ turns: 0 }));
vi.mock('../routes/agent-turn.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../routes/agent-turn.js')>();
  return {
    ...actual,
    runAgentTurn: vi.fn(async (_deps: unknown, input: AgentTurnInput) => {
      rig.turns += 1;
      input.onEvent({ type: 'result', sessionId: 's1' } as never);
      input.onEvent({ type: 'done' } as never);
      return { threadId: input.thread.id, answer: '', messages: [] };
    }),
  };
});

/** The `promptDescription` of the `project-type-entry` record `agent`, verbatim (2.2.38). */
const PROMPT_DESCRIPTION_AGENT =
  "You are the agent of this Agent project: an orchestrator of the projects its user connected to it. The pages of this project hold your instructions, and it may keep entities and plans of its own. You read the pages and entities of a connected project by passing that project's id as `project`, and you change another project only by dispatching work there: a turn, or a workflow run. That project's own agent does the work, in that project's style, and the change waits there for that project's release. You release a connected project by dispatching a turn there that quotes the person's consent; that project's agent chooses the name and the description. You never accept or reject a shadow and never change which projects you are connected to; both belong to a person.";

/** The `startTemplate` of the `project-type-entry` record `agent` (`pages/index.md`), verbatim (2.2.38). */
const SZABLON_AGENTA =
  '---\ntitle: Agent\norder: 0\n---\n\n# Agent\n\nThis page holds the instructions of this Agent. Rewrite it: say which projects it works with and what it should do for them.\n\n## Working with connected projects\n\n- **Read** the pages and entities of a connected project with the reading tools and its id as `project`.\n- **Plans of a connected project** are known here only as addresses from `list_plans`. To read or correct one, dispatch a turn in that project.\n- **Change another project** only by dispatching a turn there with `runTransagent` and `project`:\n  - ask for a plan with `planMode: true`;\n  - have a plan executed with `planPath`;\n  - correct a plan by continuing the same dispatched thread with its `threadId`.\n- **Run a workflow** of a connected project with `run_workflow`: the description comes from a Workflow project (`workflowProject`), and the run happens in the connected project (`project`). Answer each `waiting` it sends back.\n\n## Code\n\n- Ask a code project first, with `ask`.\n- When the answer says `code-fix`, dispatch a turn in the code project without `contextType` and ask for the brief directly — or, after it proposes one, continue that thread with its `threadId` and confirm.\n- When the answer says `spec-fix`, dispatch a turn in the specification project and ask for a plan.\n\n## When something is refused or fails\n\n- `ACCESS_DENIED`: tell the user in one sentence which project and which cell is missing, and at which level; point to where projects are connected, as the hint says. Never try to change the connection yourself.\n- A failed dispatch: when the error carries a `threadId`, continue that thread, or tell the user what is waiting in the other project.\n\n## Releases\n\n- **A release is the person\'s decision.** Never release on your own initiative; at most end a reply by asking. The consent rules are in the description of `release_create`.\n- **Own project:** release after the person consents; when the consent does not give a name and a description, choose them yourself, covering everything unreleased (`release_diff`).\n- **Connected project:** dispatch one turn there with `runTransagent` and `project`, without `planMode` and without `contextType`, quoting the consent: the project, the operation, and "choose the name and the description yourself, covering the whole unreleased change". That project\'s agent releases in that turn.\n- You may add hints for the name and the description, such as a semver class or a code version the person mentioned; label them as hints, not as the accepted name or description.\n- **Report back** to the person what the dispatched turn returns: the name, the description and the scope of the release; or "nothing to release"; or that the code roots have uncommitted changes, so it did not release. When the release commit failed, the person repairs it in that project.\n- **In plan mode** do not dispatch a release.\n- **`RELEASE_WORKFLOW_RUNNING`:** tell the person which run blocks it. Dispatch the release again after that run ends only when you started the run yourself and read its state, or when the person asks. Do not retry in a loop.\n\n## What this Agent does not do\n\n- It does not accept or reject shadows, and it does not change which projects it is connected to; a person does both.\n';

const agentCaps = () => new Set(typeItemsOf(AGENT_PROJECT_TYPE));

describe('M76 — the Agent type entry (2.2.18)', () => {
  it('[section:19o25t3k] [section:1ktdyl10] [section:mfl64wcc] the entry: slug, name, user description, position 60, icon `Bot`, rail label `Agents`, subjects [pages, entities, plans], no switches, its modes towards others, no type steps', () => {
    const entry = hostProjectTypeRegistry().get('agent')!;
    expect(entry).toBeDefined();
    expect(entry.slug).toBe('agent');
    expect(entry.name).toBe('Agent');
    expect(entry.description).toBe(
      'Orchestrate the projects you connect to it: its agent reads them and dispatches turns and workflow runs to them.',
    );
    expect(entry.position).toBe(60);
    expect(entry.icon).toBe('Bot');
    expect(entry.railLabel).toBe('Agents');
    expect(entry.capabilities.subjects).toEqual(['pages', 'entities', 'plans']);
    expect(entry.capabilities.switches).toEqual([]);
    expect(entry.capabilities.others).toEqual({
      'pages:read': 'pick',
      'entities:read': 'pick',
      'threads:dispatch': 'pick',
      'workflow-runs:dispatch': 'pick',
      'skills:read': 'pick',
      'consultations:dispatch': 'open',
      'workflow:dispatch': 'open',
      'workflow-run-states:read': 'open',
    });
    // Cells not listed are `none` — `sources:read`, `plans:read`, `workflow-runs:read` (2.2.30: the run's
    // content — diff and input; its state is `workflow-run-states:read`) and every `write`.
    for (const [subject, action] of [
      ['sources', 'read'],
      ['plans', 'read'],
      ['workflow-runs', 'read'],
      ['pages', 'write'],
      ['entities', 'write'],
      ['plans', 'write'],
      ['patches', 'write'],
      ['briefs', 'write'],
    ] as const) {
      expect(cellModeOf(entry.capabilities.others, subject, action), `${subject}:${action}`).toBe('none');
    }
    expect(entry.onboarding).toBeNull();
  });

  it('passes the start-up validation of the type registry and of the context-type registry', () => {
    expect(() =>
      buildProjectTypeRegistry(HOST_PROJECT_TYPE_ENTRIES, { capabilities: hostCapabilityRegistry(), fields: buildFieldRegistry() }),
    ).not.toThrow();
    expect(() => validateContextTypeRegistry(HOST_PROJECT_TYPE_ENTRIES)).not.toThrow();
  });

  it('[ac:ac-typ-agent-stoi-na-liscie-typow-projek] the `agent` type stands on the project-type list directly after `workflow` — in the registry and in GET /api/workspace/project-types', async () => {
    const slugs = hostProjectTypeRegistry()
      .cards()
      .map((c) => c.slug);
    expect(slugs.indexOf('workflow')).toBeGreaterThanOrEqual(0);
    expect(slugs.indexOf('agent')).toBe(slugs.indexOf('workflow') + 1);

    const app = express().use('/api/workspace/project-types', projectTypesRouter({ types: hostProjectTypeRegistry() }));
    const res = await request(app).get('/api/workspace/project-types');
    expect(res.status).toBe(200);
    const listed = (res.body.types as Array<{ slug: string }>).map((t) => t.slug);
    expect(listed[listed.indexOf('workflow') + 1]).toBe('agent');
    expect(res.body.types[listed.indexOf('agent')]).toEqual({
      slug: 'agent',
      name: 'Agent',
      description:
        'Orchestrate the projects you connect to it: its agent reads them and dispatches turns and workflow runs to them.',
      icon: 'Bot',
      railLabel: 'Agents',
    });
  });
});

describe('M76 — activation of an Agent project (2.2.18)', () => {
  let dir: string;
  let cwd: string;
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-agent-act-')));
    cwd = path.join(dir, 'orchestrator');
    fs.mkdirSync(cwd, { recursive: true });
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('[entity:agent] the starter content is the type record\'s startTemplate verbatim at pages/index.md, with no placeholders and no entry keys (startPageKeys empty)', () => {
    const starter = hostProjectTypeRegistry().get('agent')!.starterContent!;
    expect(starter.template).toBe(SZABLON_AGENTA);
    expect(starter.path).toBe('index.md');
    expect(starter.entryKeys).toEqual([]);
    expect(starter.template).not.toMatch(/\{[A-Za-z][\w.-]*\}/);
  });

  it('[ac:ac-strona-startowa-projektu-typu-agent-m] [ac:ac-strona-startowa-projektu-typu-agent-m-2] [ac:ac-strona-startowa-projektu-typu-agent-m-3] [ac:ac-strona-startowa-agenta-mowi-ze-w-tryb] [ac:ac-strona-startowa-agenta-mowi-ze-po-rel] [ac:ac-strona-startowa-agenta-mowi-ze-zlecen] [ac:ac-strona-startowa-agenta-zaleca-przekaz] [entity:agent] the entry page from the type record\'s startTemplate has `## Releases` between the failure section and the "does not do" section: a connected project is released by one dispatched turn without `planMode` and without `contextType` quoting the consent to the project and the operation, hints are labelled as hints, the result is reported back, no release is dispatched in plan mode, and after `RELEASE_WORKFLOW_RUNNING` the release is dispatched again only after the run ends or on the person\'s request', () => {
    const template = hostProjectTypeRegistry().get('agent')!.starterContent!.template;
    const failures = template.indexOf('\n## When something is refused or fails\n');
    const releases = template.indexOf('\n## Releases\n');
    const notDo = template.indexOf('\n## What this Agent does not do\n');
    expect(failures).toBeGreaterThan(0);
    expect(releases).toBeGreaterThan(failures);
    expect(notDo).toBeGreaterThan(releases);
    const section = template.slice(releases, notDo);
    expect(section).toContain("- **A release is the person's decision.** Never release on your own initiative");
    expect(section).toContain(
      '- **Own project:** release after the person consents; when the consent does not give a name and a description, choose them yourself, covering everything unreleased (`release_diff`).',
    );
    // One dispatched turn, without `planMode` and without `contextType`, quoting the consent.
    expect(section).toContain(
      '- **Connected project:** dispatch one turn there with `runTransagent` and `project`, without `planMode` and without `contextType`, quoting the consent: the project, the operation, and "choose the name and the description yourself, covering the whole unreleased change". That project\'s agent releases in that turn.',
    );
    expect(section).not.toContain('planMode: true');
    expect(section).not.toContain('dispatch a new turn there');
    expect(section).not.toContain('proposal');
    // Hints labelled as hints.
    expect(section).toContain(
      '- You may add hints for the name and the description, such as a semver class or a code version the person mentioned; label them as hints, not as the accepted name or description.',
    );
    // Report back the name, the description and the scope.
    expect(section).toContain(
      '- **Report back** to the person what the dispatched turn returns: the name, the description and the scope of the release; or "nothing to release"; or that the code roots have uncommitted changes, so it did not release. When the release commit failed, the person repairs it in that project.',
    );
    // Plan mode.
    expect(section).toContain('- **In plan mode** do not dispatch a release.');
    // RELEASE_WORKFLOW_RUNNING.
    expect(section).toContain(
      '- **`RELEASE_WORKFLOW_RUNNING`:** tell the person which run blocks it. Dispatch the release again after that run ends only when you started the run yourself and read its state, or when the person asks. Do not retry in a loop.',
    );
    expect(section).not.toContain('Releases screen');
    expect(template.slice(notDo)).toBe(
      '\n## What this Agent does not do\n\n- It does not accept or reject shadows, and it does not change which projects it is connected to; a person does both.\n',
    );
    expect(template).not.toContain('It does not release.');
  });

  it('[ac:ac-aktywacja-projektu-typu-agent-zaklada] the activation of an Agent project writes pages/index.md with the startTemplate of the type record `agent`', async () => {
    const registry = new WorkspaceRegistry(dir);
    const ws = registry.selectOrCreate({ name: 'default' });
    const result = activateProjectDir(registry, ws, cwd, { inputType: 'agent' });
    expect(result.configCreated).toBe(true);
    expect(result.type.entry.slug).toBe('agent');
    expect(result.type.capabilities.has('pages')).toBe(true);
    const raw = JSON.parse(fs.readFileSync(path.join(cwd, '.claude4spec', 'config.json'), 'utf8')) as Record<string, unknown>;
    expect(raw.projectType).toBe('agent');

    // Step 6 runs when onboarding closes: wired as project-context.ts wires it.
    const app = express()
      .use(express.json())
      .use(
        configRouter({
          cwd,
          skillRegistry: { isSelectable: () => true, unselectableReason: () => '' } as unknown as SkillRegistry,
          capabilities: result.type.capabilities,
          onOnboardingCompleted: (baseDir) => writeStarterContent(cwd, baseDir, result.type.entry),
        }),
      );
    const closed = await request(app).patch('/config').send({ name: 'orchestrator', onboardingCompleted: true });
    expect(closed.status).toBe(200);
    const page = path.join(cwd, 'pages', 'index.md');
    expect(fs.existsSync(page)).toBe(true);
    expect(fs.readFileSync(page, 'utf8')).toBe(SZABLON_AGENTA);
  });
});

describe('M76 / M44 — threads of an Agent project (2.2.18)', () => {
  let dir: string;
  let db: Database.Database;
  let chat: ChatService;
  const app = () => {
    const deps = {
      chatService: chat,
      agentCredentialService: { getDecrypted: () => null },
      activeAdapters: new Map<string, ActiveAdapter>(),
      pendingInputs: new Map<string, PendingInput>(),
      cwd: dir,
      roots: [],
      // What `project-context.ts` hands an Agent project: `contextTypesFor(capabilities)`.
      contextTypes: contextTypesFor(agentCaps()),
    } as unknown as AgentTurnDeps;
    return express()
      .use(express.json())
      .use('/api/chat', chatRouter(deps))
      .use('/api/threads', threadsRouter(deps))
      .use(errorHandler);
  };
  beforeEach(() => {
    rig.turns = 0;
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-agent-thr-')));
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    chat = new ChatService(db);
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('[ac:ac-watek-zalozony-bez-wskazanego-typu-ko] a thread founded without a context type in an Agent project gets `chat`', async () => {
    expect(defaultContextType(agentCaps())).toBe('chat');

    // POST /api/threads without `context_type`.
    const created = await request(app()).post('/api/threads').send({ title: 'orchestrate' });
    expect(created.status).toBe(201);
    expect(created.body.data.contextType).toBe('chat');
    expect(chat.getThreadMeta(created.body.data.id)?.contextType).toBe('chat');

    // POST /api/chat without `threadId` founds the thread on the same value.
    const turn = await request(app()).post('/api/chat').send({ prompt: 'what do my projects need?' });
    expect(turn.status).toBe(200);
    expect(rig.turns).toBe(1);
    const rows = db.prepare('SELECT context_type FROM chat_thread ORDER BY rowid').all() as Array<{ context_type: string }>;
    expect(rows.map((r) => r.context_type)).toEqual(['chat', 'chat']);
  });
});

describe('M76 — the `<project>` block body of an Agent project (2.2.26)', () => {
  it('[entity:agent] the entry carries the type record\'s promptDescription verbatim as its prompt description', () => {
    expect(hostProjectTypeRegistry().get('agent')!.promptDescription).toBe(PROMPT_DESCRIPTION_AGENT);
  });

  it('[ac:ac-blok-project-type-w-prompcie-projektu-2] [ac:ac-kazdy-projekt-niezaleznie-od-typu-dos] [entity:agent] the `<project>` block in the prompt of an Agent project carries the Agent type description verbatim as its body', () => {
    const block = `<project name="orchestrator" cwd="/w/orchestrator" type="agent">\n${PROMPT_DESCRIPTION_AGENT}\n</project>`;
    expect(projectTypePromptBody('agent')).toBe(PROMPT_DESCRIPTION_AGENT);

    const prompt = buildSystemPrompt({
      host: { listEntities: () => [] } as unknown as ProjectPluginHost,
      projectName: 'orchestrator',
      cwd: '/w/orchestrator',
      roots: [{ id: 'pages', name: 'pages', dir: 'pages', kind: 'pages', builtin: true }],
      currentPagePath: null,
      currentPageBody: null,
      restoredTools: [],
      contextType: 'chat',
      projectType: 'agent',
    });
    expect(prompt).not.toContain('<project_type>');
    expect(prompt.split('<project ')).toHaveLength(2);
    expect(prompt).toContain(block);
    const body = /^<project [^\n]*>\n([\s\S]*?)\n<\/project>$/m.exec(prompt)?.[1];
    expect(body).toBe(PROMPT_DESCRIPTION_AGENT);
    // … and no other type's description.
    for (const other of HOST_PROJECT_TYPE_ENTRIES.filter((e) => e.slug !== 'agent')) {
      expect(prompt).not.toContain(other.promptDescription);
    }
  });

  it('[ac:ac-blok-project-type-projektu-typu-agent] [entity:agent] the `<project>` body of an Agent project says that accepting and rejecting a shadow belong to a person, and that a connected project is released by a dispatched turn quoting the person\'s consent', () => {
    const block = projectTypePromptBody('agent')!;
    expect(block).not.toContain("A release follows a person's consent.");
    expect(block).toContain(
      "You release a connected project by dispatching a turn there that quotes the person's consent; that project's agent chooses the name and the description. You never accept or reject a shadow and never change which projects you are connected to; both belong to a person.",
    );
    expect(block).not.toContain('It never releases anything');
  });
});
