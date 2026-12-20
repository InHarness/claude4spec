import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Regression for AMBIGUOUS_WORKSPACE (brief 0-1-86-to-next): `mcp__c4s-tools__ask`
 * must default to the caller's workspace so a project registered in N>1 workspaces
 * does not trip the 0/1/N rule in `resolveWorkspaceProject`. An explicit
 * `input.workspace` still wins.
 *
 * We stub `runAgent` (the real layer that would throw AMBIGUOUS_WORKSPACE) and
 * capture the params it receives, then drive the real `ask` tool handler through
 * the live MCP server over an in-memory transport.
 */
const hoisted = vi.hoisted(() => ({
  calls: [] as Array<Record<string, unknown>>,
  /** The peer's answer the next `runAgent` returns; `'pong'` when unset. */
  nextAnswer: undefined as string | undefined,
}));

vi.mock('../../core/agent/run-agent.js', () => ({
  runAgent: vi.fn(async (params: Record<string, unknown>) => {
    hoisted.calls.push(params);
    const answer = hoisted.nextAnswer ?? 'pong';
    hoisted.nextAnswer = undefined;
    return { threadId: 'peer-thread', answer };
  }),
  AgentError: class AgentError extends Error {
    code: string;
    hint?: string;
    constructor(code: string, message: string, hint?: string) {
      super(message);
      this.code = code;
      this.hint = hint;
    }
  },
}));

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ASK_TOOL_DESCRIPTION, buildC4sToolsServer } from './c4s-tools.js';
import { AgentError, runAgent } from '../../core/agent/run-agent.js';
import { toolAdmittedByProfile } from '../operations/profile-gate.js';
import { CONTEXT_TYPE_REGISTRY } from '../services/chat-context.js';
import { INTERACTION_RULES } from '../services/interaction-rules.js';

async function connectClient(callerWorkspace?: string): Promise<Client> {
  const { server } = buildC4sToolsServer(callerWorkspace);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

describe('buildC4sToolsServer — ask workspace inheritance', () => {
  beforeEach(() => {
    hoisted.calls.length = 0;
  });

  it('(a) inherits callerWorkspace when input.workspace is absent', async () => {
    const client = await connectClient('ws-5555');
    const res = await client.callTool({ name: 'ask', arguments: { message: 'ping', project: 'peer' } });

    expect(res.isError).toBeFalsy();
    expect(hoisted.calls).toHaveLength(1);
    expect(hoisted.calls[0]).toMatchObject({ workspace: 'ws-5555' });
  });

  it('[section:m11dcore] 2.1.53 — the addressing sentence: `workspace` reaches another workspace, omitted = this server\'s', async () => {
    const client = await connectClient('ws-5555');
    const { tools } = await client.listTools();
    const ask = tools.find((t) => t.name === 'ask')!;
    expect(ask.description).toContain(
      "Peers are listed in `<workspace_projects/>`; address one with `project` — its `id` exactly as listed there. Pass `workspace` only to reach a peer in another workspace.",
    );
    expect(ask.description).not.toContain("without it `project` is resolved in this server's workspace");
    expect(ask.description).not.toContain('belongs to more than one workspace');
    await client.callTool({ name: 'ask', arguments: { message: 'ping', project: 'peer' } });
    expect(hoisted.calls[0]).toMatchObject({ workspace: 'ws-5555', channel: 'mcp' });
  });

  it('[ac:ac-ask-w-kanale-mcp-bez-workspace-z-id-o] ask over the MCP channel without `workspace` resolves `project` in the caller\'s workspace — the id is not looked up across workspaces', async () => {
    const client = await connectClient('ws-caller');
    const res = await client.callTool({ name: 'ask', arguments: { message: 'ping', project: 'shared' } });

    expect(res.isError).toBeFalsy();
    expect(hoisted.calls).toHaveLength(1);
    // The caller's workspace, on the mcp channel (resolution in that workspace only — run-agent.test.ts).
    expect(hoisted.calls[0]).toMatchObject({ project: 'shared', workspace: 'ws-caller', channel: 'mcp' });
  });

  it('(b) explicit input.workspace overrides callerWorkspace', async () => {
    const client = await connectClient('ws-5555');
    await client.callTool({ name: 'ask', arguments: { message: 'ping', project: 'peer', workspace: 'ws-5556' } });

    expect(hoisted.calls).toHaveLength(1);
    expect(hoisted.calls[0]).toMatchObject({ workspace: 'ws-5556' });
  });

  it('degrades to undefined when neither caller nor input supplies a workspace', async () => {
    const client = await connectClient();
    await client.callTool({ name: 'ask', arguments: { message: 'ping', project: 'peer' } });

    expect(hoisted.calls).toHaveLength(1);
    expect(hoisted.calls[0]?.workspace).toBeUndefined();
  });

  it('forwards the optional effort param to runAgent', async () => {
    const client = await connectClient('ws-5555');
    await client.callTool({ name: 'ask', arguments: { message: 'ping', project: 'peer', effort: 'low' } });

    expect(hoisted.calls).toHaveLength(1);
    expect(hoisted.calls[0]).toMatchObject({ effort: 'low' });
  });

  it('leaves model and effort undefined when not supplied (the peer server decides)', async () => {
    const client = await connectClient('ws-5555');
    await client.callTool({ name: 'ask', arguments: { message: 'ping', project: 'peer' } });

    expect(hoisted.calls).toHaveLength(1);
    expect(hoisted.calls[0]?.effort).toBeUndefined();
    expect(hoisted.calls[0]?.model).toBeUndefined();
  });

  it('[ac:ac-narzedzie-mcp-ask-przyjmuje-effort-z] accepts effort from the full set of reasoning levels: off, low, medium, high, max', async () => {
    const client = await connectClient('ws-5555');
    for (const effort of ['off', 'low', 'medium', 'high', 'max']) {
      hoisted.calls.length = 0;
      const res = await client.callTool({ name: 'ask', arguments: { message: 'ping', project: 'peer', effort } });
      expect(res.isError, effort).toBeFalsy();
      expect(hoisted.calls).toHaveLength(1);
      expect(hoisted.calls[0]).toMatchObject({ effort });
    }
  });

  it('forwards a valid model + effort to runAgent', async () => {
    const client = await connectClient('ws-5555');
    await client.callTool({
      name: 'ask',
      arguments: { message: 'ping', project: 'peer', model: 'opus-5.5', effort: 'high' },
    });

    expect(hoisted.calls).toHaveLength(1);
    expect(hoisted.calls[0]).toMatchObject({ model: 'opus-5.5', effort: 'high' });
  });

  /**
   * The inverse of the `effort` case below, and deliberately so: `model` is a
   * pass-through string, `effort` is an enum.
   *
   * `model` used to be `z.enum(ALLOWED_MODELS)`, which refused an unknown alias
   * here — at the MCP schema boundary, as an input-validation error. The
   * declared contract is that the value reaches the peer and comes back as
   * `AGENT_ERROR`: the runtime is the only side that knows what it can run, and
   * it refuses in its own vocabulary. So "unknown model" is not this layer's
   * question to answer, and the forwarding is what this test locks.
   */
  it('forwards an unknown model to the peer rather than refusing it at the schema boundary', async () => {
    const client = await connectClient('ws-5555');
    await client.callTool({
      name: 'ask',
      arguments: { message: 'ping', project: 'peer', model: 'gpt-4' },
    });

    expect(hoisted.calls).toHaveLength(1);
    expect(hoisted.calls[0]).toMatchObject({ model: 'gpt-4' });
  });

  it('rejects a value outside the reasoning levels at the MCP schema boundary', async () => {
    const client = await connectClient('ws-5555');
    const res = await client.callTool({
      name: 'ask',
      arguments: { message: 'ping', project: 'peer', effort: 'extreme' },
    });

    expect(res.isError).toBeTruthy();
    expect(hoisted.calls).toHaveLength(0);
  });
});

describe('buildC4sToolsServer — ask addressing (2.1.0)', () => {
  beforeEach(() => {
    hoisted.calls.length = 0;
  });

  it('forwards `project` (the id) and `server` to runAgent', async () => {
    const client = await connectClient('ws-5555');
    const res = await client.callTool({
      name: 'ask',
      arguments: { message: 'ping', project: 'app-spec', server: 'https://c4s.firma.dev' },
    });
    expect(res.isError).toBeFalsy();
    expect(hoisted.calls[0]).toMatchObject({ project: 'app-spec', server: 'https://c4s.firma.dev', consultation: true });
    expect(hoisted.calls[0]).not.toHaveProperty('contextType');
  });

  it('[ac:ac-wywolanie-narzedzia-mcp-ask-bez-proje] refuses LOCALLY, before any peer call: missing project, empty project, empty message', async () => {
    const client = await connectClient('ws-5555');
    for (const args of [{ message: 'ping' }, { message: 'ping', project: '  ' }, { message: '', project: 'app-spec' }]) {
      const res = await client.callTool({ name: 'ask', arguments: args });
      expect(res.isError, JSON.stringify(args)).toBeTruthy();
    }
    expect(hoisted.calls).toHaveLength(0);
  });

  it('declares `project` required and has no projectSlug/projectPath/contextType/brief/plan input', async () => {
    const client = await connectClient();
    const { tools } = await client.listTools();
    const schema = tools.find((t) => t.name === 'ask')!.inputSchema as {
      required?: string[];
      properties: Record<string, unknown>;
    };
    expect(schema.required).toEqual(expect.arrayContaining(['message', 'project']));
    // 2.1.29: plan attach (`planPath`) is a CLI-only surface of `runAgent`.
    for (const gone of ['projectSlug', 'projectPath', 'contextType', 'brief', 'plan', 'planPath']) {
      expect(schema.properties).not.toHaveProperty(gone);
    }
  });
});

describe('buildC4sToolsServer — ask description (0.2.97)', () => {
  /**
   * The `project` argument is only constructible from the peer list, and that
   * list lives in the system prompt, not in any tool — so the tool names the
   * block that carries it. (The block renders only where there are peers; with
   * none, there is nobody to consult.)
   */
  it('points at <workspace_projects/> for the peers it can consult', async () => {
    const client = await connectClient('ws-5555');
    const { tools } = await client.listTools();
    const ask = tools.find((t) => t.name === 'ask');
    expect(ask?.description).toContain("Peers are listed in `<workspace_projects/>`; address one with `project` — its `id` exactly as listed there.");
  });
});

describe('c4s-tools · ask — contract (2.1.9)', () => {
  beforeEach(() => {
    hoisted.calls.length = 0;
  });

  it('[entity:c4s-tools-ask] name, description verbatim, input fields and the { threadId, answer } response', async () => {
    const client = await connectClient('ws-5555');
    const { tools } = await client.listTools();
    const ask = tools.find((t) => t.name === 'ask');
    expect(ask).toBeDefined();
    // The entity's `description` goes into the tool definition word for word.
    expect(ask!.description).toBe(ASK_TOOL_DESCRIPTION);
    // 2.2.18 (M11 `o4g1r0g0`): the consultation is read-only — the peer leaves
    // nothing but the conversation thread, and the answer names no plan or brief.
    expect(ask!.description).toContain(
      "The peer answers read-only: it never edits the peer's pages or entities and leaves nothing on its side but the conversation thread. Do not use it to orchestrate work inside the current specification.",
    );
    // The three retired sentences (a plan/brief left on the peer's side) are gone.
    expect(ask!.description).not.toContain("To get a change into the peer's specification");
    expect(ask!.description).not.toContain('A code project never plans');
    expect(ask!.description).not.toContain("Nothing changes on the peer's side until its author applies the plan or implements the brief.");
    expect(ask!.description).not.toMatch(/leaves a (plan|brief)/);
    expect(ask!.description).not.toContain('a peer that cannot plan');
    // 2.1.8 told the caller not to ask the peer for any write; 2.1.9 sends a change request there.
    expect(ask!.description).not.toContain('do not reach for this tool to make the other side write');

    const schema = ask!.inputSchema as { required?: string[]; properties: Record<string, unknown> };
    expect(Object.keys(schema.properties).sort()).toEqual(
      ['effort', 'message', 'model', 'project', 'server', 'threadId', 'workspace'].sort(),
    );
    expect([...(schema.required ?? [])].sort()).toEqual(['message', 'project']);

    const res = await client.callTool({ name: 'ask', arguments: { message: 'ping', project: 'app-spec' } });
    expect(res.isError).toBeFalsy();
    const content = res.content as Array<{ type: string; text: string }>;
    expect(JSON.parse(content[0].text)).toEqual({ threadId: 'peer-thread', answer: 'pong' });
  });

  /**
   * 2.1.26 — the re-rendered record: each param's description verbatim, `effort`
   * a closed choice `enum(off, low, medium, high, max)` (2.1.108), all four hints empty (the server
   * declares none), and the `logic`'s error path — a refusal before any peer
   * call, the caller's workspace by default, an agent error with its own code
   * and hint, anything else as `AGENT_ERROR`.
   */
  it('[entity:c4s-tools-ask] params as the 2.1.26 record lists them, effort a closed choice, no hints, and the error path its logic states', async () => {
    const client = await connectClient('ws-caller');
    const { tools } = await client.listTools();
    const ask = tools.find((t) => t.name === 'ask')!;
    const props = (ask.inputSchema as { properties: Record<string, { description?: string; type?: string; enum?: string[] }> })
      .properties;
    expect(props.message!.description).toBe('Question/prompt for the peer spec.');
    expect(props.project!.description).toBe("The peer project's `id`, exactly as <workspace_projects/> lists it. Not a path, not a name.");
    expect(props.workspace!.description).toBe("Another workspace to resolve `project` in; omitted = this server's workspace.");
    expect(props.server!.description).toBe('Peer server address override (e.g. its publicUrl). Valid only together with `project`.');
    expect(props.threadId!.description).toBe('Continue an existing peer thread.');
    expect(props.model!.description).toBe(
      "Peer turn model alias. Omitted: the peer server's default model on a new thread, the thread's first-turn model on a continuation. The selectable list is the peer's own, published by its GET /api/chat/config. Resume-immutable. Passed through unvalidated here; a value the peer does not offer fails on the peer side.",
    );
    expect(props.model!.type).toBe('string');
    expect(props.model!.enum).toBeUndefined();
    expect(props.effort!.description).toBe(
      "Reasoning level for the peer turn. Omitted: the peer server's default level on a new thread, the thread's first-turn level on a continuation. `off` is an explicit value — a turn without thinking — and the peer refuses it for an adaptive-only model. Resume-immutable.",
    );
    expect(props.effort!.enum).toEqual(['off', 'low', 'medium', 'high', 'max']);
    // Empty hints: the server declares no annotations at all.
    const hints = (ask.annotations ?? {}) as Record<string, unknown>;
    for (const h of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) expect(hints[h], h).toBeUndefined();

    // Without `workspace` the caller's is taken; the call is a consultation —
    // no context-type value is written, the peer picks it (2.1.88).
    hoisted.calls.length = 0;
    await client.callTool({ name: 'ask', arguments: { message: 'ping', project: 'app-spec' } });
    expect(hoisted.calls[0]).toMatchObject({ workspace: 'ws-caller', channel: 'mcp', consultation: true, output: 'final' });
    expect(hoisted.calls[0]).not.toHaveProperty('contextType');

    // An agent error comes back with its own code and hint.
    vi.mocked(runAgent).mockImplementationOnce(async () => {
      throw new AgentError('RESUME_CONFIG_LOCKED', 'session config changed', 'send the first turn\'s config');
    });
    const locked = await client.callTool({ name: 'ask', arguments: { message: 'ping', project: 'app-spec', threadId: 't1' } });
    expect(locked.isError).toBe(true);
    expect(JSON.parse((locked.content as Array<{ text: string }>)[0].text)).toEqual({
      error: 'session config changed',
      code: 'RESUME_CONFIG_LOCKED',
      hint: "send the first turn's config",
    });

    // Anything else is AGENT_ERROR.
    vi.mocked(runAgent).mockImplementationOnce(async () => {
      throw new Error('socket hang up');
    });
    const other = await client.callTool({ name: 'ask', arguments: { message: 'ping', project: 'app-spec' } });
    expect(other.isError).toBe(true);
    expect(JSON.parse((other.content as Array<{ text: string }>)[0].text)).toMatchObject({ code: 'AGENT_ERROR', error: 'socket hang up' });
  });

  /**
   * `returns` (2.2.18, M11 `o4g1r0g0`): `answer` is the answer to the question
   * alone — no `Plan:` / `Brief:` line, since a consultation leaves no artifact
   * on the peer. Paths it names (a spec page, a code file) are project-relative,
   * never the peer's directory; the peer's endpoint strips the directory
   * (`routes/threads.test.ts`). This tool hands the peer's `{ threadId, answer }`
   * back as is — it neither adds nor rewrites anything.
   */
  it('[entity:c4s-tools-ask] returns the peer\'s { threadId, answer } verbatim, adding no Plan/Brief line', async () => {
    const peerAnswer = 'Rename it in `pages/modules/m05-agent-runtime.md`, section “Tura”.';
    hoisted.nextAnswer = peerAnswer;
    const client = await connectClient('ws-5555');

    const res = await client.callTool({ name: 'ask', arguments: { message: 'Please rename it.', project: 'app-spec' } });

    expect(res.isError).toBeFalsy();
    const content = res.content as Array<{ type: string; text: string }>;
    const body = JSON.parse(content[0].text) as { threadId: string; answer: string };
    expect(Object.keys(body).sort()).toEqual(['answer', 'threadId']);
    expect(body).toEqual({ threadId: 'peer-thread', answer: peerAnswer });
    expect(body.answer).not.toMatch(/^(Plan|Brief):/m);
    // A consultation (the peer picks the value) with the final-only output.
    expect(hoisted.calls[0]).toMatchObject({ consultation: true, output: 'final' });
  });

  /**
   * The peer's side of the rule (2.2.18, M02 `6exnmup9`, M12 `ecawzsbr`): an
   * `ask` turn is read-only — the `pages_reader` profile admits neither plan
   * writes (`create_plan`, `update_plan`) nor page/entity writes, so a change
   * request ends in an answer. The exact prompt wording is pinned by the
   * prompt tests (`interaction-rules.test.ts`), not here.
   */
  it('[ac:ac-tura-ask-z-prosba-o-zmiane-specyfikac] a change request to the peer ends in an answer, never a plan nor an edit', () => {
    // 2.2.18 (M02 `6exnmup9`, M12 `ecawzsbr`): the row's `self` is `*:read` only —
    // the profile admits no plan write either.
    expect(toolAdmittedByProfile('pages_reader', 'create_plan')).toBe(false);
    expect(toolAdmittedByProfile('pages_reader', 'update_plan')).toBe(false);
    expect(CONTEXT_TYPE_REGISTRY.pages_reader.cells.self).not.toContain('plans:write');
    for (const write of ['create_page', 'update_page', 'create_tag', 'tag_entity']) {
      expect(toolAdmittedByProfile('pages_reader', write), write).toBe(false);
    }
    expect(INTERACTION_RULES.pages_reader).toContain('The output of this turn is an ANSWER, not a mutation');
    expect(ASK_TOOL_DESCRIPTION).toContain("leaves nothing on its side but the conversation thread");
    expect(ASK_TOOL_DESCRIPTION).not.toMatch(/leaves a plan/);
  });
});

/**
 * 2.2.8 (M11 `c9fiknse`, M77 `3wkpfj2n`, brief §5.5) — the refusal order of a
 * consultation: the access evaluation of `consultations:dispatch` toward the
 * peer comes first, so a refused cell ends with ACCESS_DENIED (with its
 * details) before the peer is addressed — its `PROJECT_WITHOUT_CONSULTATION`
 * is never reached.
 */
describe('c4s-tools · ask — ACCESS_DENIED before the consultation value (2.2.8)', () => {
  beforeEach(() => {
    hoisted.calls.length = 0;
  });

  async function connectWith(admit: (project: string, outside: boolean) => void, callerWorkspace = 'ws-caller'): Promise<Client> {
    const { server } = buildC4sToolsServer(callerWorkspace, { admitConsultation: admit });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return client;
  }

  it('[section:c9fiknse] [section:3wkpfj2n] a deny entry → ACCESS_DENIED with details, and the peer (its consultation-value check) is never addressed', async () => {
    const { accessDenied } = await import('../access/access-denied.js');
    const client = await connectWith((project) => {
      throw accessDenied({ level: 2, cell: 'consultations:dispatch', target: project });
    });
    const res = await client.callTool({ name: 'ask', arguments: { message: 'ping', project: 'peer' } });
    expect(res.isError).toBe(true);
    const body = JSON.parse((res.content as Array<{ text: string }>)[0].text) as Record<string, unknown>;
    expect(body.code).toBe('ACCESS_DENIED');
    expect(body.details).toMatchObject({ level: 2, cell: 'consultations:dispatch', target: 'peer' });
    // The peer — and with it its PROJECT_WITHOUT_CONSULTATION — is never reached.
    expect(hoisted.calls).toHaveLength(0);
  });

  it('[section:c9fiknse] an admitted consultation goes on to the peer, whose PROJECT_WITHOUT_CONSULTATION then comes back', async () => {
    const seen: Array<[string, boolean]> = [];
    const client = await connectWith((project, outside) => {
      seen.push([project, outside]);
    });
    vi.mocked(runAgent).mockImplementationOnce(async () => {
      throw new AgentError('PROJECT_WITHOUT_CONSULTATION', 'no consultation value');
    });
    const res = await client.callTool({ name: 'ask', arguments: { message: 'ping', project: 'peer' } });
    const body = JSON.parse((res.content as Array<{ text: string }>)[0].text) as Record<string, unknown>;
    expect(body.code).toBe('PROJECT_WITHOUT_CONSULTATION');
    expect(seen).toEqual([['peer', false]]);
  });

  it('[section:c9fiknse] a peer addressed by another `workspace` or by `server` is evaluated as outside the caller\'s workspace', async () => {
    const seen: Array<[string, boolean]> = [];
    const client = await connectWith((project, outside) => {
      seen.push([project, outside]);
    });
    await client.callTool({ name: 'ask', arguments: { message: 'ping', project: 'peer', workspace: 'ws-caller' } });
    await client.callTool({ name: 'ask', arguments: { message: 'ping', project: 'peer', workspace: 'ws-other' } });
    await client.callTool({ name: 'ask', arguments: { message: 'ping', project: 'peer', server: 'http://other:4501' } });
    expect(seen).toEqual([
      ['peer', false],
      ['peer', true],
      ['peer', true],
    ]);
  });
});

/**
 * 2.1.88 — every code of the `ask` operation's catalog that the `mcp` channel can
 * meet (the catalog minus the `cli`-only resolver codes, M11 `m11dcore`) comes
 * back as the tool's error result: `isError`, with the code, the message and the
 * hint when there is one. `PROJECT_WITHOUT_CONSULTATION` is the release's new one.
 */
describe('c4s-tools · ask — error codes of the mcp channel (2.1.88)', () => {
  const CLI_ONLY = new Set([
    'PROJECT_NOT_FOUND',
    'AMBIGUOUS_WORKSPACE',
    'AMBIGUOUS_PROJECT',
    'WORKSPACE_NOT_REGISTERED',
    'WORKSPACE_FILE_INVALID',
  ]);

  it('[ac:ac-mcp-tool-ask-propaguje-wszystkie-strin] returns each mcp-channel code of the ask catalog as the error result {code, message, hint?}', async () => {
    const { CATALOG } = await import('../operations/catalog.js');
    const { registerCoreOperations } = await import('../operations/core-operations.js');
    registerCoreOperations();
    const codes = CATALOG.require('ask').errorCodes.filter((c) => !CLI_ONLY.has(c));
    expect(codes).toContain('PROJECT_WITHOUT_CONSULTATION');
    // M05: the peer's ask route refuses a workflow thread.
    expect(codes).toContain('WORKFLOW_THREAD_NO_TURN');
    // 2.2.8 (M77 `3wkpfj2n`): the access evaluation's refusal.
    expect(codes).toContain('ACCESS_DENIED');
    expect(codes).toHaveLength(15);

    const client = await connectClient('ws-caller');
    for (const [i, code] of codes.entries()) {
      // INVALID_ARGS also comes from the local checks; here it is runAgent's.
      const hint = i % 2 === 0 ? `fix for ${code}` : undefined;
      vi.mocked(runAgent).mockImplementationOnce(async () => {
        throw new AgentError(code, `peer said ${code}`, hint);
      });
      const res = await client.callTool({ name: 'ask', arguments: { message: 'ping', project: 'app-spec' } });
      expect(res.isError, code).toBe(true);
      const body = JSON.parse((res.content as Array<{ text: string }>)[0].text) as Record<string, unknown>;
      expect(body.code, code).toBe(code);
      expect(body.error, code).toBe(`peer said ${code}`);
      if (hint) expect(body.hint, code).toBe(hint);
      else expect(body, code).not.toHaveProperty('hint');
    }
  });
});
