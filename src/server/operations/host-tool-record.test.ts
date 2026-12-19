import { describe, expect, it } from 'vitest';
import { operationClassOf } from './profiles.js';
import { auditCatalog, CATALOG } from './catalog.js';
import { GET_RUN_INPUT_INPUT_SCHEMA } from '../workflows/operation-schema.js';
import { registerCoreOperations } from './core-operations.js';
import { hostToolClass, resolveHostToolRecord } from './host-tool-record.js';
import { effectiveToolClass, gateServer, toolAdmittedByProfile } from './profile-gate.js';
import { buildTransagentToolsServer, type TransagentDispatcher } from '../mcp/transagent-tools.js';
import { createEntityToolsServer } from '../mcp/entity-tools.js';
import { PROFILES } from './profiles.js';

/** The classless row one test below registers into the process-wide catalog; the audits here leave it out. */
const CLASSLESS_FIXTURE = 'zz_fixture_classless_probe';

/**
 * Audit findings these tests expect to be empty: leaves out the classless fixture.
 * 2.2.8 (brief §4.2): every host row carries `przedmiot`, so `missing-przedmiot` is not filtered.
 */
function auditFindings() {
  return auditCatalog(CATALOG).filter((f) => f.operation !== CLASSLESS_FIXTURE);
}

/*
 * 2.1.83 (M44 "Klasa narzędzia dla bramki profilu", L15) — one definition of a
 * host-server tool's record, used by the profile gate and by the "Call only
 * with planMode: true" line of `<claude4spec_plan_mode>`: the row named after the tool, else the row whose declared
 * renderings name `<server>.<tool>` in its channel, else none.
 */

describe('resolveHostToolRecord — the one host-tool record definition (2.1.83)', () => {
  it('hits by name: a tool with a row of its own name resolves to that row', () => {
    const op = resolveHostToolRecord('get_entities', { server: 'entity-tools' });
    expect(op?.name).toBe('get_entities');
    // The server is not needed for the name step.
    expect(resolveHostToolRecord('get_entities')?.name).toBe('get_entities');
  });

  it('hits by declared rendering: a tool with no row of its own name resolves to the row whose renderings name it in its channel', () => {
    expect(CATALOG.has('runTransagent')).toBe(false);
    expect(resolveHostToolRecord('runTransagent', { server: 'transagent-tools', channel: 'internal' })?.name).toBe(
      'spawn_child_turn',
    );
    // The channel defaults to a turn's (`internal`).
    expect(resolveHostToolRecord({ name: 'describe_entity_type' }, { server: 'entity-tools' })?.name).toBe(
      'describe_types',
    );
    // `describe_types` declares `entity-tools.describe_entity_type` in `mcp` too.
    expect(resolveHostToolRecord('describe_entity_type', { server: 'entity-tools', channel: 'mcp' })?.name).toBe(
      'describe_types',
    );
  });

  it('a rendering speaks only for its own server and channel', () => {
    // Another server exposing the same tool name is not that rendering.
    expect(resolveHostToolRecord('runTransagent', { server: 'scratch-tools' })).toBeUndefined();
    // `spawn_child_turn` declares no `mcp` rendering.
    expect(resolveHostToolRecord('runTransagent', { server: 'transagent-tools', channel: 'mcp' })).toBeUndefined();
    // No server: only the name step can apply.
    expect(resolveHostToolRecord('runTransagent')).toBeUndefined();
  });

  it('misses both: no row by name and no declared rendering gives undefined', () => {
    const tool = 'zz_fixture_host_probe';
    expect(CATALOG.has(tool)).toBe(false);
    expect(resolveHostToolRecord(tool, { server: 'scratch-tools' })).toBeUndefined();
    // …and the gate gives such a tool no class, so no cell: no profile admits it (M44 `3f5ej79s`, 2.2.10).
    expect(effectiveToolClass(tool, { server: 'scratch-tools' })).toBeUndefined();
    for (const profile of Object.keys(PROFILES) as Array<keyof typeof PROFILES>) {
      expect(toolAdmittedByProfile(profile, tool, { server: 'scratch-tools' }), profile).toBe(false);
    }
  });
});

describe('M44 — the profile gate classifies host tools by the shared record (2.1.83)', () => {
  it("[ac:ac-m44-bramka-runtransagent-klasa-turn] in a context_type='chat' thread with parent_thread_id IS NULL and delegated_by IS NULL the gate gives runTransagent the `transagent` class from the spawn_child_turn record its declared renderings point at", () => {
    // `transagent-tools` is the server a top-level, non-delegated chat thread mounts
    // (M44 `3f5ej79s`); `parentThreadId` here is that thread's own id, the parent
    // of the children it spawns.
    const server = buildTransagentToolsServer({ parentThreadId: 't-chat', dispatcher: {} as TransagentDispatcher });
    const decl = server.tools.find((t) => t.name === 'runTransagent');
    expect(decl).toBeDefined();
    const record = resolveHostToolRecord(decl!, { server: 'transagent-tools', channel: 'internal' });
    expect(record?.name).toBe('spawn_child_turn');
    expect(effectiveToolClass(decl!, { server: 'transagent-tools', channel: 'internal' })).toBe('transagent');
    expect([record?.przedmiot, record?.dzialanie]).toEqual(['threads', 'dispatch']);
    expect(operationClassOf(record)).toBe('transagent');
    expect(hostToolClass(decl!, { server: 'transagent-tools', channel: 'internal' })).toBe('transagent');
    // `chat` admits `transagent`, so the tool stays in the chat turn after the gate.
    expect(PROFILES.chat.operationClasses.has('transagent')).toBe(true);
    const gated = gateServer('chat', 'transagent-tools', server);
    expect(gated?.tools?.map((t) => t.name)).toContain('runTransagent');
  });

  it('[ac:ac-m44-list-plans-transagent-tools-klasa-read] the gate gives list_plans of transagent-tools the `read` class from the list-plans record', () => {
    registerCoreOperations();
    const plans = { listPlans: () => ({ items: [], hasMore: false }) } as never;
    const server = buildTransagentToolsServer({
      parentThreadId: 't-chat',
      dispatcher: {} as TransagentDispatcher,
      plans,
      hasPlans: true,
    });
    const decl = server.tools.find((t) => t.name === 'list_plans');
    expect(decl).toBeDefined();
    const record = resolveHostToolRecord(decl!, { server: 'transagent-tools', channel: 'internal' });
    expect(record?.name).toBe('list_plans');
    expect([record?.przedmiot, record?.dzialanie, record?.towarzyszy]).toEqual(['plans', 'read', 'spawn_child_turn']);
    expect(operationClassOf(record)).toBe('read');
    expect(record?.renderings?.internal).toContain('transagent-tools.list_plans');
    expect(effectiveToolClass(decl!, { server: 'transagent-tools', channel: 'internal' })).toBe('read');
    // `read` — not the `transagent` class of its sibling runTransagent: the chat gate keeps it.
    expect(gateServer('chat', 'transagent-tools', server)?.tools?.map((t) => t.name)).toContain('list_plans');
  });

  it('[ac:ac-m44-bramka-describe-entity-type-klasa-read] the gate gives describe_entity_type of entity-tools the `read` class from the describe_types record its declared renderings point at', () => {
    const server = createEntityToolsServer({} as never);
    const decl = server.tools.find((t) => t.name === 'describe_entity_type');
    expect(decl).toBeDefined();
    expect(CATALOG.has('describe_entity_type')).toBe(false);
    expect(resolveHostToolRecord(decl!, { server: 'entity-tools' })?.name).toBe('describe_types');
    expect(effectiveToolClass(decl!, { server: 'entity-tools' })).toBe('read');
    // `read` is in every profile, so every profile keeps it.
    for (const profile of Object.keys(PROFILES) as Array<keyof typeof PROFILES>) {
      expect(gateServer(profile, 'entity-tools', server)?.tools?.map((t) => t.name), profile).toContain(
        'describe_entity_type',
      );
    }
  });

  /*
   * 2.1.84 (M44, M12) — the tool's channel is the channel the gate is mounted
   * in: `mcp` for the external surface. A row whose renderings name the tool
   * only in ANOTHER channel is not that tool's record there.
   */
  it('[ac:ac-m44-bramka-zewnetrzna-describe-entity-type-kanal-mcp] on the external MCP surface the gate gives describe_entity_type of entity-tools the `read` class from the describe-types record, whose declared mcp renderings name the tool', () => {
    const server = createEntityToolsServer({} as never);
    const decl = server.tools.find((t) => t.name === 'describe_entity_type');
    expect(decl).toBeDefined();
    const record = resolveHostToolRecord(decl!, { server: 'entity-tools', channel: 'mcp' });
    expect(record?.name).toBe('describe_types');
    expect(record?.renderings?.mcp).toContain('entity-tools.describe_entity_type');
    expect(effectiveToolClass(decl!, { server: 'entity-tools', channel: 'mcp' })).toBe('read');
    // Mounted with the external channel, every profile keeps it.
    for (const profile of Object.keys(PROFILES) as Array<keyof typeof PROFILES>) {
      const gated = gateServer(profile, 'entity-tools', server, new Set(), new Set(), 'mcp');
      expect(gated?.tools?.map((t) => t.name), profile).toContain('describe_entity_type');
    }
  });

  it('a row whose renderings name the tool only in another channel is not its record on the mounted channel', () => {
    // `spawn_child_turn` renders `transagent-tools.runTransagent` in `internal` only.
    const op = CATALOG.get('spawn_child_turn');
    expect(op?.renderings?.internal).toContain('transagent-tools.runTransagent');
    expect(op?.renderings?.mcp ?? []).not.toContain('transagent-tools.runTransagent');
    expect(effectiveToolClass('runTransagent', { server: 'transagent-tools', channel: 'mcp' })).toBeUndefined();
    expect(effectiveToolClass('runTransagent', { server: 'transagent-tools', channel: 'internal' })).toBe('transagent');
  });

  /*
   * 2.2.8 (M44 `3f5ej79s`, L3 `g8adono9`) — the gate derives the class from the
   * record's cell; a record without `dzialanie` is treated as no record: no
   * effective class, so no cell — the gate does not admit it. The plan-mode
   * list still finds the record.
   */
  it('[section:3f5ej79s] a host record without `dzialanie` gives no effective class and the gate does not admit the tool', () => {
    const name = CLASSLESS_FIXTURE;
    expect(CATALOG.has(name)).toBe(false);
    CATALOG.register({
      name,
      summary: 'fixture',
      scope: 'project',
      mediation: 'direct',
      cele: [],
      towarzyszy: null,
      inputSchema: {},
      errorCodes: [],
      sideEffects: ['db'],
      idempotent: true,
      channels: { internal: { kind: 'direct' }, cli: { kind: 'direct' }, mcp: { kind: 'direct' }, rest: { kind: 'direct' } },
    });
    expect(resolveHostToolRecord(name, { server: 'scratch-tools' })?.name).toBe(name);
    expect(hostToolClass(name, { server: 'scratch-tools' })).toBeUndefined();
    expect(effectiveToolClass(name, { server: 'scratch-tools' })).toBeUndefined();
    for (const profile of Object.keys(PROFILES) as Array<keyof typeof PROFILES>) {
      expect(toolAdmittedByProfile(profile, name, { server: 'scratch-tools' }), profile).toBe(false);
    }
  });
});

/*
 * 2.1.122 (spec-operation `get-brief`, `mark-brief-implemented`; M65 `g6kq8zug`)
 * — the input brief of a run is read by the engine's `get_run_input`, so
 * `get_brief` is rendered only by `brief-tools · get_brief`; the flag is set in
 * a run by the context agent of the `finalize` node through
 * `implementation-tools · mark_brief_implemented`. 2.1.134 (M65 `g6kq8zug`):
 * `implementation-tools` is no longer catalog-free — its tools resolve to their
 * rows (the code writes `write`, `create_patch` and `mark_brief_implemented`
 * `brief`). 2.2.10 (M43 `p3th8bt4`, M44 `3f5ej79s`): the command tools and
 * `get_dependencies` resolve to their rows too — no host tool is left without one.
 */
describe('2.1.122 — get_brief and mark_brief_implemented after the finalize node', () => {
  registerCoreOperations();

  it('[entity:get-brief] get_brief is rendered only by brief-tools · get_brief; implementation-tools carries no record for a tool of that name', () => {
    const op = CATALOG.require('get_brief');
    expect(op.renderings).toEqual({ internal: ['brief-tools.get_brief'] });
    for (const channel of ['internal', 'mcp'] as const) {
      for (const rendering of op.renderings?.[channel] ?? []) expect(rendering.startsWith('implementation-tools.')).toBe(false);
    }
    expect(resolveHostToolRecord('get_brief', { server: 'brief-tools' })?.name).toBe('get_brief');
  });

  it('[entity:mark-brief-implemented] mark_brief_implemented keeps its codes and its implementation-tools rendering; the record names the run node, the terminal implementer and the UI as its callers', () => {
    const op = CATALOG.require('mark_brief_implemented');
    expect(op.errorCodes).toEqual(['BRIEF_NOT_FOUND', 'IMMUTABLE_FIELD', 'BRIEF_INVALID_FRONTMATTER']);
    expect(op.renderings).toEqual({ internal: ['implementation-tools.mark_brief_implemented'] });
    expect(op.channels.mcp.kind).toBe('na');
    expect((op.channels.mcp as { reason: string }).reason).toContain('znacznik ustawia węzeł przebiegu');
    // 2.1.134: the tool resolves to its `brief`-class row, which the profile of
    // `brief_implementation` admits; which node calls it (`finalize`) is still
    // said by the description's prompts, not by the gate.
    expect(resolveHostToolRecord('mark_brief_implemented', { server: 'implementation-tools' })?.name).toBe('mark_brief_implemented');
  });

  it('[section:g6kq8zug] [section:pj3hrslu] [section:3f5ej79s] the code writes of implementation-tools resolve to their `write` rows; 2.2.10: list_commands and get_dependencies to their `read` rows, run_command to its `write` row', () => {
    for (const name of ['write_code_file', 'smart_replace', 'move_code_file', 'delete_code_file']) {
      const op = resolveHostToolRecord(name, { server: 'implementation-tools' });
      expect(op?.name, name).toBe(name);
      expect([op?.przedmiot, op?.dzialanie], name).toEqual(['sources', 'write']);
      expect(operationClassOf(op), name).toBe('write');
      expect(op?.renderings, name).toEqual({ internal: [`implementation-tools.${name}`] });
    }
    // 2.2.8 (brief §4.2): `create_patch` is `patches:write` with the target `specProject → patches:write`;
    // the temporary class adapter reads it as `write`, which `brief_implementation` admits.
    const createPatch = resolveHostToolRecord('create_patch', { server: 'implementation-tools' });
    expect([createPatch?.przedmiot, createPatch?.dzialanie]).toEqual(['patches', 'write']);
    expect(createPatch?.cele).toEqual([{ dzialanie: 'write', parametr: 'specProject', przedmiot: 'patches' }]);
    expect(operationClassOf(createPatch)).toBe('write');
    expect(toolAdmittedByProfile('brief_implementation', 'create_patch', { server: 'implementation-tools' })).toBe(true);
    const expected = {
      list_commands: ['commands', 'read', 'read'],
      get_dependencies: ['sources', 'read', 'read'],
      run_command: ['commands', 'dispatch', 'write'],
    } as const;
    for (const [name, [przedmiot, dzialanie, cls]] of Object.entries(expected)) {
      const op = resolveHostToolRecord(name, { server: 'implementation-tools' });
      expect(op?.name, name).toBe(name);
      expect([op?.przedmiot, op?.dzialanie], name).toEqual([przedmiot, dzialanie]);
      expect(operationClassOf(op), name).toBe(cls);
      expect(op?.renderings, name).toEqual({ internal: [`implementation-tools.${name}`] });
      expect(toolAdmittedByProfile('brief_implementation', name, { server: 'implementation-tools' }), name).toBe(true);
    }
    expect(auditFindings()).toEqual([]);
  });
});

/*
 * 2.2.10 (spec-operation `get-run-input`, M66 `vk0kul02`) — the read of a
 * run's input artifact has its catalog row: class `read`, rendered only as
 * `workflow-tools.get_run_input`, the other channels `n/a` with the record's
 * reasons; its budget is the artifact read contract's (M36 `0htz88vj`).
 */
describe('2.2.10 — the catalog row of get_run_input', () => {
  registerCoreOperations();

  it('[entity:get-run-input] CATALOG.require("get_run_input") carries the record\'s fields, and workflow-tools.get_run_input resolves to it with class read', () => {
    const op = CATALOG.require('get_run_input');
    expect(op.summary).toBe(
      'Zwraca węzłowi nagłówek artefaktu wejścia jego przebiegu i — według kontraktu odczytu artefaktu — jego treść, konspekt albo trafienia.',
    );
    expect(op.scope).toBe('project');
    expect(op.mediation).toBe('direct');
    expect(operationClassOf(op)).toBe('read');
    expect(op.inputSchema).toBe(GET_RUN_INPUT_INPUT_SCHEMA);
    expect(Object.keys(op.inputSchema).sort()).toEqual(['hash', 'limit', 'offset', 'query', 'range', 'regex', 'stat']);
    expect(op.errorCodes).toEqual(['INPUT_NOT_FOUND', 'INVALID_ARGUMENT', 'CONTENT_CHANGED']);
    expect(op.sideEffects).toEqual(['none']);
    expect(op.idempotent).toBe(true);
    expect(op.channels.internal.kind).toBe('direct');
    const reasonOf = (channel: 'mcp' | 'rest' | 'cli') => {
      const cell = op.channels[channel];
      expect(cell.kind, channel).toBe('na');
      return (cell as { reason: string }).reason;
    };
    expect(reasonOf('mcp')).toBe('wejście przebiegu czyta agent węzła, a przebieg bierze z przypięcia, które ma tylko podwątek węzła');
    expect(reasonOf('rest')).toBe(
      'wejście przebiegu czyta agent węzła, a przebieg bierze z przypięcia, które ma tylko podwątek węzła; aplikacja czyta artefakt wejścia trasą jego kindu',
    );
    expect(reasonOf('cli')).toBe(
      'wejście przebiegu czyta agent węzła, a przebieg bierze z przypięcia, które ma tylko podwątek węzła; człowiek czyta artefakt wejścia odczytem jego kindu',
    );
    expect(op.renderings).toEqual({ internal: ['workflow-tools.get_run_input'] });
    expect(op.rules?.find((e) => e.id === 'project-addressing')).toEqual({
      id: 'project-addressing',
      exclusion: 'projekt wejścia zapisał start przebiegu w jego pliku; wołający go nie wskazuje',
    });
    expect(op.rules?.map((e) => e.id)).toEqual([
      'echo-free',
      'error-code-once',
      'reachable-error-code',
      'error-navigation',
      'explicit-addressing',
      'project-addressing',
    ]);

    const resolved = resolveHostToolRecord('get_run_input', { server: 'workflow-tools' });
    expect(resolved).toBe(op);
    expect(operationClassOf(resolved)).toBe('read');
    expect(auditFindings()).toEqual([]);
  });
});

/*
 * 2.2.10 (spec-operation `get-my-step`, M66 `vk0kul02`) — the node's read of
 * its own instance has its catalog row: class `read`, no parameters, no error
 * code (`n/d`), rendered only as `workflow-tools.get_my_step`, the other
 * channels `n/a` with the record's reasons, verbatim.
 */
describe('2.2.10 — the catalog row of get_my_step', () => {
  registerCoreOperations();

  it('[entity:get-my-step] CATALOG.require("get_my_step") carries the record\'s fields, and workflow-tools.get_my_step resolves to it with class read', () => {
    const op = CATALOG.require('get_my_step');
    expect(op.summary).toBe(
      'Zwraca węzłowi jego instancję: ścieżkę, węzeł, elementy obejmujących list `forEach`, rundę pętli i ostatni przyjęty wynik.',
    );
    expect(op.scope).toBe('project');
    expect(op.mediation).toBe('direct');
    expect(operationClassOf(op)).toBe('read');
    expect(Object.keys(op.inputSchema)).toEqual([]);
    expect(op.errorCodes).toEqual([]);
    expect(op.sideEffects).toEqual(['none']);
    expect(op.idempotent).toBe(true);
    expect(op.channels.internal.kind).toBe('direct');
    const reasonOf = (channel: 'mcp' | 'rest' | 'cli') => {
      const cell = op.channels[channel];
      expect(cell.kind, channel).toBe('na');
      return (cell as { reason: string }).reason;
    };
    expect(reasonOf('mcp')).toBe('przydział czyta agent węzła, a instancję bierze z przypięcia, które ma tylko podwątek węzła');
    expect(reasonOf('rest')).toBe(
      'przydział czyta agent węzła, a instancję bierze z przypięcia, które ma tylko podwątek węzła; aplikacja czyta instancję przeglądem przebiegu',
    );
    expect(reasonOf('cli')).toBe(
      'przydział czyta agent węzła, a instancję bierze z przypięcia, które ma tylko podwątek węzła; człowiek czyta instancję przeglądem przebiegu',
    );
    expect(op.renderings).toEqual({ internal: ['workflow-tools.get_my_step'] });
    expect(op.rules).toEqual([
      { id: 'echo-free' },
      { id: 'error-code-once' },
      { id: 'reachable-error-code' },
      { id: 'error-navigation' },
      {
        id: 'explicit-addressing',
        exclusion: 'instancję bierze z przypięcia kroku wątku, bo agent kontekstowy węzła wykonuje dokładnie jedną instancję',
      },
    ]);

    const resolved = resolveHostToolRecord('get_my_step', { server: 'workflow-tools' });
    expect(resolved).toBe(op);
    expect(operationClassOf(resolved)).toBe('read');
    expect(auditFindings()).toEqual([]);
  });
});

/*
 * 2.2.10 (spec-operation `submit-result`, M66 `vk0kul02`) — the node's hand-over
 * of its result has its catalog row: the record's cell `workflow-runs:write` is
 * the class `write`, effect `file`, not idempotent, the one code
 * `RESULT_ALREADY_SUBMITTED`, rendered only as `workflow-tools.submit_result`,
 * the other channels `n/a` with the record's reasons, verbatim.
 */
describe('2.2.10 — the catalog row of submit_result', () => {
  registerCoreOperations();

  it('[entity:submit-result] CATALOG.require("submit_result") carries the record\'s fields, and workflow-tools.submit_result resolves to it with class write', () => {
    const op = CATALOG.require('submit_result');
    expect(op.summary).toBe('Oddaje silnikowi wynik instancji węzła, który pętla przebiegu zapisuje w pliku przebiegu.');
    expect(op.scope).toBe('project');
    expect(op.mediation).toBe('direct');
    expect(operationClassOf(op)).toBe('write');
    expect(Object.keys(op.inputSchema)).toEqual(['result']);
    expect(op.errorCodes).toEqual(['RESULT_ALREADY_SUBMITTED']);
    expect(op.sideEffects).toEqual(['file']);
    expect(op.idempotent).toBe(false);
    expect(op.contentInput).toBe('literal');
    expect(op.channels.internal.kind).toBe('direct');
    const REASON = 'wynik oddaje agent węzła w swojej turze, a instancję bierze z przypięcia, które ma tylko podwątek węzła';
    for (const channel of ['mcp', 'rest', 'cli'] as const) {
      const cell = op.channels[channel];
      expect(cell.kind, channel).toBe('na');
      expect((cell as { reason: string }).reason, channel).toBe(REASON);
    }
    expect(op.renderings).toEqual({ internal: ['workflow-tools.submit_result'] });
    expect(op.rules).toEqual([
      { id: 'error-code-once' },
      { id: 'reachable-error-code' },
      { id: 'error-navigation' },
      {
        id: 'explicit-addressing',
        exclusion: 'instancję bierze z przypięcia kroku wątku, bo agent kontekstowy węzła oddaje wynik dokładnie jednej instancji',
      },
    ]);
    expect(op.rules?.some((e) => e.id === 'echo-free')).toBe(false);

    const resolved = resolveHostToolRecord('submit_result', { server: 'workflow-tools' });
    expect(resolved).toBe(op);
    expect(operationClassOf(resolved)).toBe('write');
    expect(auditFindings()).toEqual([]);
  });
});

/*
 * 2.2.10 (spec-operation `validate-result`, M66 `vk0kul02`) — the node's check
 * of a draft result has its catalog row: the same schema as `submit_result`,
 * without handing it over. Class `read`, effect `none`, idempotent, no error
 * code (`n/d`: a draft against the schema is the result, not a refusal),
 * rendered only as `workflow-tools.validate_result`, the other channels `n/a`
 * with the record's reasons, verbatim.
 */
describe('2.2.10 — the catalog row of validate_result', () => {
  registerCoreOperations();

  it('[entity:validate-result] CATALOG.require("validate_result") carries the record\'s fields, and workflow-tools.validate_result resolves to it with class read', () => {
    const op = CATALOG.require('validate_result');
    expect(op.summary).toBe('Sprawdza szkic wyniku węzła wobec schematu, którego użyje oddanie wyniku, bez oddawania go.');
    expect(op.scope).toBe('project');
    expect(op.mediation).toBe('direct');
    expect(operationClassOf(op)).toBe('read');
    expect(Object.keys(op.inputSchema)).toEqual(['result']);
    expect(op.errorCodes).toEqual([]);
    expect(op.sideEffects).toEqual(['none']);
    expect(op.idempotent).toBe(true);
    expect(op.channels.internal.kind).toBe('direct');
    const REASON =
      'szkic wyniku sprawdza agent węzła przed oddaniem wyniku, a schemat bierze z przypięcia, które ma tylko podwątek węzła';
    for (const channel of ['mcp', 'rest', 'cli'] as const) {
      const cell = op.channels[channel];
      expect(cell.kind, channel).toBe('na');
      expect((cell as { reason: string }).reason, channel).toBe(REASON);
    }
    expect(op.renderings).toEqual({ internal: ['workflow-tools.validate_result'] });
    expect(op.rules).toEqual([
      { id: 'error-code-once' },
      { id: 'reachable-error-code' },
      { id: 'error-navigation' },
      { id: 'echo-free', exclusion: 'nie mutuje' },
    ]);

    const resolved = resolveHostToolRecord('validate_result', { server: 'workflow-tools' });
    expect(resolved).toBe(op);
    expect(operationClassOf(resolved)).toBe('read');
    expect(auditFindings()).toEqual([]);
  });
});
