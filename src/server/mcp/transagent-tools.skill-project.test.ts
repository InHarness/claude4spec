import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildTransagentToolsServer } from './transagent-tools.js';
import { TransagentDispatcher, admittedTransagentContextTypes, type TransagentRunInput } from '../services/transagent-dispatcher.js';
import { DomainError } from '../services/tags.js';
import type { AgentTurnDeps, AgentTurnInput } from '../routes/agent-turn.js';
import { runMigrations } from '../db/migrate.js';
import { ChatService } from '../services/chat.js';
import { contextTypesFor } from '../services/chat-context.js';
import { CODEBASE_PROJECT_TYPE, SKILL_PROJECT_TYPE, SPEC_PROJECT_TYPE } from '../project-types/entries.js';
import { typeItemsOf } from '../project-types/registry.js';

/**
 * 2.1.77 (M46 `qq84x14h`) — `transagent-tools` in a `skill` project, a
 * Specification and a Codebase project. The server and the dispatcher are wired
 * the way a turn of such a project wires them: `hasPages` (the server's
 * composition, the one capability read M46 keeps) and `contextTypes` (the
 * project's context type registry) read from the type entry's capability set.
 *
 * 2.1.88 (M46 `exchr4q9`): the dispatcher's value set is no longer a capability
 * read. It admits the intersection of its closed branch set and the project
 * registry.
 *
 * 2.1.151 (M46 `exchr4q9`): the closed set is `chat`, `patch` — the `brief`
 * branch is gone. In a Codebase project the registry knows no value of the set,
 * so the dispatcher has no branch there and every call is refused before
 * anything is founded (the server itself is mounted on no Codebase turn).
 */
const skillCaps = new Set<string>(typeItemsOf(SKILL_PROJECT_TYPE));
const specCaps = new Set<string>(typeItemsOf(SPEC_PROJECT_TYPE));
const codebaseCaps = new Set<string>(typeItemsOf(CODEBASE_PROJECT_TYPE));

describe('transagent-tools in a `skill` project (2.1.77) and a Codebase project (2.1.151)', () => {
  let db: Database.Database;
  let chat: ChatService;
  let parentThreadId: string;
  let briefFilesCreated: number;
  let childTurns: number;

  const listService = { listPatches: () => [], listPlans: async () => [] };

  const depsFor = (registry: readonly string[] | undefined) =>
    ({
      chatService: chat,
      briefService: {
        createBrief: async () => {
          briefFilesCreated += 1;
          return { briefPath: 'briefs/x.md' };
        },
      },
      planService: { assertPlanExists: async () => undefined },
      activeAdapters: new Map(),
      contextTypes: registry,
    }) as unknown as AgentTurnDeps;

  const dispatcherFor = (registry: readonly string[] | undefined) =>
    new TransagentDispatcher(depsFor(registry), {
      model: 'claude-opus-5' as never,
      architectureConfig: {},
      takeToolUseId: async () => 'tu_1',
      runTurn: async (_deps: AgentTurnDeps, _input: AgentTurnInput) => {
        childTurns += 1;
        return { answer: 'done' } as never;
      },
    });

  const serverFor = (caps: ReadonlySet<string>) =>
    buildTransagentToolsServer({
      parentThreadId,
      dispatcher: dispatcherFor(contextTypesFor(caps)),
      patches: listService as never,
      plans: listService as never,
      projectId: 'p1',
      hasPages: caps.has('pages'),
    });

  // 2.1.193 (M46 `tr4nchld`): the delegated threads — top-level rows with a delegation marker.
  const childRows = () =>
    db.prepare('SELECT id FROM chat_thread WHERE delegated_by IS NOT NULL').all() as Array<{ id: string }>;

  const codeOf = (result: unknown) =>
    (JSON.parse((result as { content: Array<{ text: string }> }).content[0]!.text) as { code: string }).code;

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    chat = new ChatService(db);
    parentThreadId = chat.createThread('orchestrator', { contextType: 'chat' }).id;
    briefFilesCreated = 0;
    childTurns = 0;
  });

  afterEach(() => db.close());

  it('[section:qq84x14h] the server carries no brief list in any project; lists follow `pages`', () => {
    for (const caps of [skillCaps, specCaps]) {
      expect(serverFor(caps).tools.map((t) => t.name)).toEqual(['runTransagent', 'list_patches', 'list_plans']);
    }
    expect(serverFor(codebaseCaps).tools.map((t) => t.name)).toEqual(['runTransagent']);
  });

  it('[section:exchr4q9] `contextType: "brief"` is no value of the closed set — refused in every project before anything is founded', async () => {
    for (const caps of [skillCaps, specCaps, codebaseCaps]) {
      const tool = serverFor(caps).tools.find((t) => t.name === 'runTransagent')!;
      let refused = false;
      try {
        const result = (await tool.handler({ contextType: 'brief', message: 'write it up', planMode: false }, {} as never)) as {
          isError?: boolean;
        };
        refused = result.isError === true;
      } catch {
        // A zod rejection at the MCP boundary is a refusal too.
        refused = true;
      }
      expect(refused).toBe(true);
    }
    expect(briefFilesCreated).toBe(0);
    expect(childRows()).toEqual([]);
    expect(childTurns).toBe(0);
  });

  it('[section:exchr4q9] in a Codebase project `chat` and `patch` are refused with INVALID_ARGS — the dispatcher has no branch there', async () => {
    const tool = serverFor(codebaseCaps).tools.find((t) => t.name === 'runTransagent')!;
    const chatCall = await tool.handler({ contextType: 'chat', message: 'go', planMode: false }, {} as never);
    expect((chatCall as { isError?: boolean }).isError).toBe(true);
    expect(codeOf(chatCall)).toBe('INVALID_ARGS');

    const patch = await tool.handler(
      { contextType: 'patch', message: 'apply', payload: { patchPath: 'patches/p.md' }, planMode: false },
      {} as never,
    );
    expect(codeOf(patch)).toBe('INVALID_ARGS');
    expect(childRows()).toEqual([]);
    expect(childTurns).toBe(0);
  });

  it('M46 `exchr4q9`: `chat` stays available in a `skill` project', async () => {
    const skillTool = serverFor(skillCaps).tools.find((t) => t.name === 'runTransagent')!;
    const ok = (await skillTool.handler({ contextType: 'chat', message: 'go', planMode: false }, {} as never)) as { isError?: boolean };
    expect(ok.isError).toBeFalsy();
    expect(childRows()).toHaveLength(1);
  });

  /**
   * The record's `zachowanie`: a value outside the closed branch set, or of that
   * set but absent from the project registry, is INVALID_ARGS before anything is
   * founded. Driven through the dispatcher (the tool's zod enum already stops an
   * out-of-set value at the MCP boundary), so the dispatcher's own step is what
   * is observed.
   */
  it('[entity:spawn-child-turn] refuses a contextType outside the delegation set of the project registry before founding anything', async () => {
    const refusal = async (registry: readonly string[] | undefined, contextType: string) => {
      try {
        await dispatcherFor(registry).run({
          callerThreadId: parentThreadId,
          contextType,
          message: 'go',
          payload: { patchPath: 'patches/p.md' },
        } as unknown as TransagentRunInput);
      } catch (err) {
        return err as DomainError;
      }
      return null;
    };

    // 2.1.193 (M46 `exchr4q9`): the admitted set is the rows of the project registry
    // with `Wejście: zlecenie`, explicitly (`patch`) or through `domyślny`.
    expect(admittedTransagentContextTypes(contextTypesFor(specCaps))).toEqual(['chat', 'patch']);
    // 2.2.8 (brief §1.4, §3.1): the skill type has `patches`, so its registry carries `patch` too.
    expect(admittedTransagentContextTypes(contextTypesFor(skillCaps))).toEqual(['chat', 'patch']);
    // A code project admits its default value: a delegation from another project lands there.
    expect(admittedTransagentContextTypes(contextTypesFor(codebaseCaps))).toEqual(['codebase_chat']);
    expect(admittedTransagentContextTypes(undefined)).toEqual(['chat', 'patch']);

    // A registry value without `zlecenie` (`pages_reader`) — refused, not routed into a default branch.
    expect(contextTypesFor(specCaps)).toContain('pages_reader');
    expect((await refusal(contextTypesFor(specCaps), 'pages_reader'))?.code).toBe('VALIDATION');
    // `patch` of the closed set, absent from the skill registry — the same step.
    expect((await refusal(contextTypesFor(skillCaps), 'patch'))?.code).toBe('VALIDATION');
    // `brief` is in no registry since 2.1.151 — refused even without a registry.
    expect((await refusal(undefined, 'brief'))?.code).toBe('VALIDATION');
    // `codebase_chat` is open to delegation, but `patchPath` is not a key of its `Wątek` column.
    expect((await refusal(contextTypesFor(codebaseCaps), 'codebase_chat'))?.code).toBe('VALIDATION');
    // `code_reader` has no `zlecenie` — refused.
    expect((await refusal(contextTypesFor(codebaseCaps), 'code_reader'))?.code).toBe('VALIDATION');
    // A value nobody declared — refused the same way.
    expect((await refusal(undefined, 'future_value'))?.code).toBe('VALIDATION');
    // A value of the set the project registry lacks — the same step.
    const lacking = await refusal(contextTypesFor(codebaseCaps), 'chat');
    expect(lacking?.code).toBe('VALIDATION');

    // Nothing founded by any of them.
    expect(briefFilesCreated).toBe(0);
    expect(childRows()).toEqual([]);
    expect(childTurns).toBe(0);
  });
});
