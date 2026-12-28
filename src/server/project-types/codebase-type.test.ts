/**
 * 2.1.89 — M61 — Project Type: Codebase (unit `codebase-type`). The type entry
 * (`lirtv2ee` identity, `ed29txvc` the subjects `sources`, `briefs`, `commands` and the switch `multi-root`
 * — 2.2.8; brief implementation is admitted by `sources` + `commands` + `briefs` —, `wxblih36`
 * no type steps, `04pej948` no starter content), its place in the registry
 * (2.1.150: position 20, right after Specification), its activation (no starter page), its
 * context-type registry (`code_reader` alone, the `domyślny` value) and its
 * `<project>` prompt block body (the `promptDescription` of the `project-type-entry`
 * record `codebase`; 2.2.26 — the separate `<project_type>` block is gone).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import Database from 'better-sqlite3';
import { hostProjectTypeRegistry, typeItemsOf } from './registry.js';
import { CODEBASE_PROJECT_TYPE, CODEBASE_PROMPT_DESCRIPTION, HOST_PROJECT_TYPE_ENTRIES } from './entries.js';
import { hostCapabilityRegistry } from './capabilities.js';
import { projectTypesRouter } from '../workspace/routes.js';
import { WorkspaceRegistry } from '../workspace/registry.js';
import { activateProjectDir, writeStarterContent } from '../workspace/bootstrap.js';
import { configRouter } from '../routes/config.js';
import type { SkillRegistry } from '../services/skill-registry.js';
import { contextTypesFor } from '../services/chat-context.js';
import {
  defaultContextType,
  projectContextTypeRows,
  validateContextTypeRegistry,
} from '../services/context-types/registry.js';
import { projectTypePromptBody } from '../services/system-prompt/blocks/m57-project-types.js';
import { buildSystemPrompt, type SystemPromptInput } from '../services/chat-context.js';
import { CONTEXT_TYPE_REGISTRY } from '../services/context-types/registry.js';
import type { ProjectPluginHost } from '../core/plugin-host/types.js';
import { ChatService } from '../services/chat.js';
import { runMigrations } from '../db/migrate.js';
import { threadsRouter } from '../routes/threads.js';
import { chatRouter } from '../routes/chat.js';
import { errorHandler } from '../routes/errors.js';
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

/**
 * The `promptDescription` of the `project-type-entry` record `codebase`, verbatim (2.2.36; history — 2.1.96: it changes no code; it may write a
 * package of the project's own skills; 2.1.103: no longer "browsed read-only" — code changes come only from a brief
 * implementation a person starts; 2.1.121: briefs live in this project, written from released changes or from a
 * request for a code-only change, and its releases carry the code; 2.2.26: the text declares the agent's role —
 * "You are the agent of this Codebase project").
 */
const PROMPT_DESCRIPTION_CODEBASE =
  'You are the agent of this Codebase project: you work with its code and with the specifications it declares. Its content is one or more code roots and the git history of their repository. The specifications it follows live in other projects, and its code is held to their released changes. Code changes here come only from implementing a brief: briefs live in this project, and a brief implementation run a person starts commits step by step on the current branch. Releases of this project carry the code.';

const codebaseCaps = () =>
  new Set(typeItemsOf(CODEBASE_PROJECT_TYPE));

describe('M61 — the Codebase type entry (2.1.89)', () => {
  it('[section:lirtv2ee] [section:ed29txvc] [section:wxblih36] [section:04pej948] the entry: slug, name, user description, position 20, icon `Code`, rail label `Code` (2.1.150), subjects [sources, briefs, commands] and the switch multi-root (2.2.8), no type steps, no starter content', () => {
    const entry = hostProjectTypeRegistry().get('codebase')!;
    expect(entry).toBeDefined();
    expect(entry.slug).toBe('codebase');
    expect(entry.name).toBe('Codebase');
    expect(entry.description).toBe(
      'Browse one or more code directories, let agents of other projects ask about it, write briefs from released specification changes or from a conversation, and implement them.',
    );
    expect(entry.position).toBe(20);
    expect(entry.icon).toBe('Code');
    expect(entry.railLabel).toBe('Code');
    // 2.2.8 (brief §1.4): subjects sources, briefs, commands + the switch multi-root;
    // `code-root` became `sources`, `code-write` and `workflow-dispatch` are gone.
    expect(entry.capabilities.subjects).toEqual(['sources', 'briefs', 'commands']);
    expect(entry.capabilities.switches).toEqual(['multi-root']);
    expect(entry.capabilities.subjects).not.toContain('pages');
    // 2.2.8 (`ed29txvc`): the modes towards others.
    expect(entry.capabilities.others).toEqual({
      'consultations:dispatch': 'open',
      'workflow:dispatch': 'open',
      'workflow-run-states:read': 'open',
      'skills:read': 'pick',
      'releases:read': 'pick',
      'patches:write': 'pick',
    });
    expect(entry.onboarding).toBeNull();
    expect(entry.starterContent).toBeNull();
    // `sources` is a declared subject (owner M62), so the entry passes the start check.
    expect(hostCapabilityRegistry().get('sources')).toEqual({ kind: 'subject', name: 'sources', owner: 'M62', requires: [], inEveryType: false });
    // `commands` (owner M68) has no root and requires nothing.
    expect(hostCapabilityRegistry().get('commands')).toEqual({ kind: 'subject', name: 'commands', owner: 'M68', requires: [], inEveryType: false });
    expect(hostCapabilityRegistry().has('code-write')).toBe(false);
    // `briefs` (owner M21) requires nothing, so a type without `pages` may carry it.
    expect(hostCapabilityRegistry().get('briefs')).toEqual({ kind: 'subject', name: 'briefs', owner: 'M21', requires: [], inEveryType: false });
    expect(() =>
      hostCapabilityRegistry().assertTypeCapabilities('codebase', typeItemsOf(entry)),
    ).not.toThrow();
  });

  it('[ac:ac-typ-codebase-ma-w-swoim-zestawie-mozl] the `codebase` type carries `multi-root` in its capability set, and `multi-root` (M01) depends on nothing', () => {
    const entry = hostProjectTypeRegistry().get('codebase')!;
    expect(entry.capabilities.switches).toContain('multi-root');
    expect(entry.capabilities.subjects).not.toContain('pages');
    expect(hostCapabilityRegistry().get('multi-root')).toEqual({ kind: 'switch', name: 'multi-root', owner: 'M01', requires: [], inEveryType: false });
  });

  it('[ac:ac-typ-codebase-stoi-na-liscie-typow-pro] the `codebase` type stands on the project-type list directly after `spec` — in the registry and in GET /api/workspace/project-types (2.1.150)', async () => {
    const slugs = hostProjectTypeRegistry()
      .cards()
      .map((c) => c.slug);
    expect(slugs.indexOf('codebase')).toBe(slugs.indexOf('spec') + 1);

    const app = express().use('/api/workspace/project-types', projectTypesRouter({ types: hostProjectTypeRegistry() }));
    const res = await request(app).get('/api/workspace/project-types');
    expect(res.status).toBe(200);
    const listed = (res.body.types as Array<{ slug: string; name: string; description: string }>).map((t) => t.slug);
    expect(listed.indexOf('spec')).toBeGreaterThanOrEqual(0);
    expect(listed[listed.indexOf('spec') + 1]).toBe('codebase');
    expect(res.body.types[listed.indexOf('codebase')]).toEqual({
      slug: 'codebase',
      name: 'Codebase',
      description:
        'Browse one or more code directories, let agents of other projects ask about it, write briefs from released specification changes or from a conversation, and implement them.',
      icon: 'Code',
      railLabel: 'Code',
    });
  });
});

describe('M61 — activation of a Codebase project (2.1.89)', () => {
  let dir: string;
  let cwd: string;
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-codebase-act-')));
    cwd = path.join(dir, 'repo');
    fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
    fs.writeFileSync(path.join(cwd, 'src', 'main.ts'), 'export const x = 1;\n');
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('[ac:ac-aktywacja-projektu-typu-codebase-nie] [entity:codebase] the activation of a Codebase project writes no starter page — neither at activation nor when its onboarding closes', async () => {
    const registry = new WorkspaceRegistry(dir);
    const ws = registry.selectOrCreate({ name: 'default' });
    const result = activateProjectDir(registry, ws, cwd, { inputType: 'codebase' });
    expect(result.configCreated).toBe(true);
    expect(result.type.entry.slug).toBe('codebase');
    expect(result.type.capabilities.has('pages')).toBe(false);
    const raw = JSON.parse(fs.readFileSync(path.join(cwd, '.claude4spec', 'config.json'), 'utf8')) as Record<string, unknown>;
    expect(raw.projectType).toBe('codebase');
    // 2.1.169 (M01 `v878dqht`): the bootstrap set carries the code root on the project directory.
    expect(raw.roots).toEqual([{ id: 'code', name: 'Code', dir: '.', kind: 'sources' }]);
    expect(noPageWritten()).toBe(true);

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
    const closed = await request(app).patch('/config').send({ name: 'shop-backend', onboardingCompleted: true });
    expect(closed.status).toBe(200);
    expect(noPageWritten()).toBe(true);
    // A later activation of the closed project writes none either.
    activateProjectDir(registry, ws, cwd, {});
    expect(noPageWritten()).toBe(true);
    expect(raw.skill).toBeUndefined();
    // The code directory is left as it was.
    expect(fs.readdirSync(path.join(cwd, 'src'))).toEqual(['main.ts']);

    // Contrast: the same step for a type with starter content (spec) writes its page.
    writeStarterContent(cwd, 'pages', hostProjectTypeRegistry().get('spec')!);
    expect(fs.existsSync(path.join(cwd, 'pages', 'index.md'))).toBe(true);
  });

  it('[ac:ac-w-projekcie-typu-codebase-zmiana-dir] in a codebase project, changing the `code` root dir from `.` to `api` and then adding the code root `frontend` gives a config with two `kind: sources` roots', async () => {
    fs.mkdirSync(path.join(cwd, 'api'), { recursive: true });
    fs.mkdirSync(path.join(cwd, 'frontend'), { recursive: true });
    const registry = new WorkspaceRegistry(dir);
    const ws = registry.selectOrCreate({ name: 'default' });
    const result = activateProjectDir(registry, ws, cwd, { inputType: 'codebase' });
    const app = express()
      .use(express.json())
      .use(
        configRouter({
          cwd,
          skillRegistry: { isSelectable: () => true, unselectableReason: () => '' } as unknown as SkillRegistry,
          capabilities: result.type.capabilities,
        }),
      );
    const moved = await request(app)
      .patch('/config')
      .send({ roots: [{ id: 'code', name: 'Code', dir: 'api', kind: 'sources' }] });
    expect(moved.status).toBe(200);
    const added = await request(app)
      .patch('/config')
      .send({
        roots: [
          { id: 'code', name: 'Code', dir: 'api', kind: 'sources' },
          { id: 'frontend', name: 'Frontend', dir: 'frontend', kind: 'sources' },
        ],
      });
    expect(added.status).toBe(200);
    const raw = JSON.parse(fs.readFileSync(path.join(cwd, '.claude4spec', 'config.json'), 'utf8')) as {
      roots: Array<Record<string, unknown>>;
    };
    expect(raw.roots).toEqual([
      { id: 'code', name: 'Code', dir: 'api', kind: 'sources' },
      { id: 'frontend', name: 'Frontend', dir: 'frontend', kind: 'sources' },
    ]);
    expect(raw.roots.every((r) => r.kind === 'sources')).toBe(true);
  });

  /** No page file anywhere in the directory (the bootstrap set — `.claude4spec/`, `.gitignore` — is not a page). */
  function noPageWritten(): boolean {
    const files = (d: string): string[] =>
      fs
        .readdirSync(d, { withFileTypes: true })
        .flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : [path.join(d, e.name)]));
    return (
      files(cwd).every((f) => !f.endsWith('.md')) &&
      !fs.existsSync(path.join(cwd, 'pages')) &&
      fs.readdirSync(cwd).filter((n) => !n.startsWith('.')).join(',') === 'src'
    );
  }
});

describe('M61 / M44 — the context-type registry of a Codebase project (2.1.89)', () => {
  // 2.1.103 (M44 `k3gkrn09`, M65 `pj3hrslu`): the Codebase type admits brief implementation
  // (2.2.8: `sources` + `commands` + `briefs`), so
  // its registry also holds `brief_implementation`, the value only the implementation loop
  // founds (`Wejście: —`). `code_reader` stays the one value a person opens. The AC
  // `ac-rejestr-projektu-typu-codebase-ma-dok` ("exactly one value") contradicts the
  // window and is reported as dev-0007; this test no longer carries its slug.
  // ASSUMPTION:codebase-registry-two-values
  // 2.1.121 (M21 `m21ctxreg`): the Codebase type carries `briefs`, and the `brief` row
  // requires the subject `sources` — a brief thread lives in the code project (`Wejście: —`).
  // 2.1.151 (M44 `3f5ej79s`, M74 `t6h0l0p3`): `codebase_chat` replaces `brief` and is the
  // default value; `code_reader` is the light value of workflow nodes and, since 2.2.18
  // (M62 `m62ctxreg`), the consultation value.
  it('[ac:ac-rejestr-projektu-typu-codebase-ma-dok] [section:k3gkrn09] [section:t6h0l0p3] the registry of a Codebase project has `code_reader`, `codebase_chat` and `brief_implementation`', () => {
    expect([...contextTypesFor(codebaseCaps())].sort()).toEqual(['brief_implementation', 'code_reader', 'codebase_chat']);
    expect(contextTypesFor(codebaseCaps())).not.toContain('brief');
    // Only `codebase_chat` can be opened by a person; 2.2.18 (M62 `m62ctxreg`):
    // `code_reader` is entered only by a consultation; `brief_implementation` has no entry point.
    expect(projectContextTypeRows(codebaseCaps()).filter((r) => r.entry.includes('default')).map((r) => r.value)).toEqual(['codebase_chat']);
    expect(projectContextTypeRows(codebaseCaps()).filter((r) => r.entry.includes('consultation')).map((r) => r.value)).toEqual(['code_reader']);
    expect(projectContextTypeRows(codebaseCaps()).filter((r) => r.entry.length > 0).map((r) => r.value)).toEqual(['codebase_chat', 'code_reader']);
    // The start-up invariants hold for every host type, Codebase included.
    expect(() => validateContextTypeRegistry(HOST_PROJECT_TYPE_ENTRIES)).not.toThrow();
  });

  describe('threads opened without a context type', () => {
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
        // What `project-context.ts` hands a Codebase project: `contextTypesFor(capabilities)`.
        contextTypes: contextTypesFor(codebaseCaps()),
      } as unknown as AgentTurnDeps;
      return express()
        .use(express.json())
        .use('/api/chat', chatRouter(deps))
        .use('/api/threads', threadsRouter(deps))
        .use(errorHandler);
    };
    beforeEach(() => {
      rig.turns = 0;
      dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-codebase-thr-')));
      db = new Database(':memory:');
      db.pragma('foreign_keys = ON');
      runMigrations(db);
      chat = new ChatService(db);
    });
    afterEach(() => {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    it('[ac:ac-watek-zalozony-bez-wskazania-typu-kon] a thread founded without a context type in a Codebase project gets `codebase_chat`', async () => {
      expect(defaultContextType(codebaseCaps())).toBe('codebase_chat');

      // POST /api/threads without `context_type`.
      const created = await request(app()).post('/api/threads').send({ title: 'question' });
      expect(created.status).toBe(201);
      expect(created.body.data.contextType).toBe('codebase_chat');
      expect(chat.getThreadMeta(created.body.data.id)?.contextType).toBe('codebase_chat');

      // POST /api/chat without `threadId` founds the thread on the same value.
      const turn = await request(app()).post('/api/chat').send({ prompt: 'where is main?' });
      expect(turn.status).toBe(200);
      expect(rig.turns).toBe(1);
      const rows = db.prepare('SELECT context_type FROM chat_thread ORDER BY rowid').all() as Array<{ context_type: string }>;
      expect(rows.map((r) => r.context_type)).toEqual(['codebase_chat', 'codebase_chat']);
    });

    it('[ac:ac-post-api-threads-z-wartoscia-bez-wejscia] POST /api/threads with a value without `Wejście: nowy wątek` is 400 VALIDATION', async () => {
      for (const value of ['code_reader', 'brief_implementation', 'brief']) {
        const res = await request(app()).post('/api/threads').send({ title: 'x', context_type: value });
        expect(res.status, value).toBe(400);
        expect(res.body.error.code, value).toBe('VALIDATION');
      }
    });

    it('[ac:ac-konsultacja-projektu-codebase-biegnie] a consultation of a Codebase project runs in `code_reader`', async () => {
      const created = await request(app()).post('/api/threads').send({ title: 'peer', entry: 'consultation' });
      expect(created.status).toBe(201);
      expect(created.body.data.contextType).toBe('code_reader');
      expect(chat.isConsultationThread(created.body.data.id)).toBe(true);
    });
  });
});

describe('M61 — the `<project>` block body of a Codebase project (2.2.26)', () => {
  it('[entity:codebase] the entry carries the type record\'s promptDescription verbatim as its prompt description', () => {
    expect(CODEBASE_PROMPT_DESCRIPTION).toBe(PROMPT_DESCRIPTION_CODEBASE);
    expect(hostProjectTypeRegistry().get('codebase')!.promptDescription).toBe(PROMPT_DESCRIPTION_CODEBASE);
  });

  it('[ac:ac-blok-project-type-w-prompcie-projektu] [ac:ac-kazdy-projekt-niezaleznie-od-typu-dos] [entity:codebase] the `<project>` block in the prompt of a Codebase project carries the Codebase type description as its body', () => {
    const block = `<project name="shop-backend" cwd="/w/shop-backend" type="codebase">\n${PROMPT_DESCRIPTION_CODEBASE}\n</project>`;
    expect(projectTypePromptBody('codebase')).toBe(PROMPT_DESCRIPTION_CODEBASE);

    // The prompt of the project's only value (`code_reader`, own composition) carries it.
    const input: SystemPromptInput = {
      host: { listEntities: () => [] } as unknown as ProjectPluginHost,
      projectName: 'shop-backend',
      cwd: '/w/shop-backend',
      roots: [{ id: 'self', name: 'self', dir: '.', builtin: false, kind: 'sources' }] as SystemPromptInput['roots'],
      currentPagePath: null,
      currentPageBody: null,
      restoredTools: [],
      contextType: 'code_reader',
      interactionRules: CONTEXT_TYPE_REGISTRY.code_reader.interactionRules,
      pages: false,
      entities: false,
      projectType: 'codebase',
      mcpInventory: [],
      availableSkills: [],
      specLanguage: 'English',
      conversationalLanguage: 'English',
      planMode: false,
    } as SystemPromptInput;
    const prompt = buildSystemPrompt(input);
    expect(prompt).toContain(block);
    expect(/^<project [^\n]*>\n([\s\S]*?)\n<\/project>$/m.exec(prompt)?.[1]).toBe(PROMPT_DESCRIPTION_CODEBASE);
    expect(prompt).not.toContain('<project_type>');
    // … and no other type's description.
    for (const other of HOST_PROJECT_TYPE_ENTRIES.filter((e) => e.slug !== 'codebase')) {
      expect(prompt).not.toContain(other.promptDescription);
    }
  });
});
