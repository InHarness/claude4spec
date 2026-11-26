import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseArgs } from '../args.js';
import { runAsk_cli } from './ask.js';
import path from 'node:path';
import { consultationContextType, projectContextTypeRows } from '../../../server/services/context-types/registry.js';
import { CODEBASE_PROJECT_TYPE } from '../../../server/project-types/entries.js';
import { AgentTurnError, SANDBOX_REQUIRED_MESSAGE } from '../../../shared/agent-turn.js';
import { startConsultationPeer, type ConsultationPeer } from '../../../../tests/helpers/consultation-peer.js';

/**
 * `c4s ask` names no context — the peer picks the value of a consultation — and
 * refuses every context flag of `c4s agent` (2.1.29 adds `--plan` to `--ct` /
 * `--brief`).
 */
describe('c4s ask — context flags are refused locally', () => {
  const run = (argv: string[]) => runAsk_cli(parseArgs(argv));

  it('[ac:ac-c4s-ask-z-plan-konczy-sie-invalid-arg] `c4s ask … --plan` → INVALID_ARGS before any request', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    try {
      await expect(run(['ask', 'msg', '--plan', 'auth-refactor.md'])).rejects.toMatchObject({
        code: 'INVALID_ARGS',
        message: expect.stringMatching(/does not take --plan/),
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('[ac:ac-c4s-ask-z-patch-konczy-sie-invalid-ar] `c4s ask … --patch` → INVALID_ARGS before any request', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    try {
      await expect(run(['ask', 'msg', '--patch', 'v1-to-v2-drift.md'])).rejects.toMatchObject({
        code: 'INVALID_ARGS',
        message: expect.stringMatching(/does not take --patch/),
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('[entity:cli-command/ask] declares --patch only to refuse it', async () => {
    const { askCommand } = await import('./ask.js');
    expect(askCommand.flags).toContain('patch');
  });
});

/**
 * 2.1.108 (M11 `m11dcore`) — `c4s ask` has no default model and no default level:
 * without `--model` / `--effort` the run-turn request carries no such field and
 * the peer's server decides. `--effort` takes the full set of reasoning levels.
 */
describe('c4s ask — --effort / --model without own defaults (2.1.108)', () => {
  const run = (argv: string[]) => runAsk_cli(parseArgs(argv));
  const CONFIG = { name: 'peer', $schemaVersion: 4, configHash: 'sha256:peer', onboarding: { completed: true } };
  let askBodies: Array<Record<string, unknown>>;
  let spies: Array<{ mockRestore: () => void }> = [];

  beforeEach(() => {
    askBodies = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: { body?: string }) => {
        const reply = (status: number, b: unknown) => ({ status, ok: status < 300, json: async () => b });
        if (String(url).endsWith('/config')) return reply(200, CONFIG);
        if (String(url).endsWith('/threads')) return reply(201, { data: { id: 'T1' } });
        askBodies.push(init?.body ? JSON.parse(init.body) : {});
        return reply(200, { threadId: 'T1', answer: 'done' });
      }),
    );
    // Only these spies are restored: `restoreAllMocks` would also reset the
    // hoisted `turnMock` the live-peer suites below rely on.
    spies = [
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true),
      vi.spyOn(process.stderr, 'write').mockImplementation(() => true),
    ];
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const s of spies) s.mockRestore();
  });

  const SERVER = ['--server', 'http://localhost:9999', '--project', 'peer'];

  it('[ac:ac-c4s-ask-bez-effort-wysyla-zadanie-tur] `c4s ask` without --effort sends the turn request without an `effort` field', async () => {
    await run(['ask', 'msg', ...SERVER, '--model', 'sonnet-5']);
    expect(askBodies).toHaveLength(1);
    expect(askBodies[0]).not.toHaveProperty('effort');
    expect(askBodies[0]).toEqual({ message: 'msg', model: 'sonnet-5' });
  });

  it('[ac:ac-c4s-ask-bez-model-wysyla-zadanie-tury] `c4s ask` without --model sends the turn request without a `model` field', async () => {
    await run(['ask', 'msg', ...SERVER, '--effort', 'high']);
    expect(askBodies).toHaveLength(1);
    expect(askBodies[0]).not.toHaveProperty('model');
    expect(askBodies[0]).toEqual({ message: 'msg', effort: 'high' });
  });

  it.each(['off', 'low', 'medium', 'high', 'max'])(
    '[ac:ac-runagent-przyjmuje-opcjonalny-effort] `c4s ask --effort %s` is accepted and sent as is',
    async (effort) => {
      await run(['ask', 'msg', ...SERVER, '--effort', effort]);
      expect(askBodies).toHaveLength(1);
      expect(askBodies[0]).toMatchObject({ effort });
    },
  );

  it('an --effort outside the reasoning levels → INVALID_ARGS before any request', async () => {
    await expect(run(['ask', 'msg', ...SERVER, '--effort', 'extreme'])).rejects.toMatchObject({
      code: 'INVALID_ARGS',
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});

/**
 * 2.1.88 (M11 `m11dcore`) — `c4s ask` names no value: the peer founds a
 * consultation thread through `POST /api/threads` with `entry: "consultation"`,
 * picks its `Wejście: konsultacja` value and records the origin. A live peer
 * (real thread routes, real store) answers; only the agent turn is mocked.
 */
const turnMock = vi.hoisted(() =>
  vi.fn(async (_deps: unknown, input: { thread: { id: string } }) => ({
    threadId: input.thread.id,
    answer: 'The endpoint returns 201.',
    messages: [
      { role: 'assistant', content: 'Let me look at the endpoint first.' },
      { role: 'assistant', content: 'The endpoint returns 201.' },
    ],
  })),
);
vi.mock('../../../server/routes/agent-turn.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../server/routes/agent-turn.js')>();
  return { ...actual, runAgentTurn: turnMock };
});

describe('c4s ask — the consultation entry (2.1.88)', () => {
  let peer: ConsultationPeer | undefined;
  let stdout: string[];
  let writeSpy: ReturnType<typeof vi.spyOn> | undefined;

  beforeEach(() => {
    turnMock.mockClear();
    stdout = [];
    writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
      stdout.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
  });
  afterEach(async () => {
    writeSpy?.mockRestore();
    await peer?.close();
    peer = undefined;
  });

  const ask = (p: ConsultationPeer, ...extra: string[]) =>
    runAsk_cli(parseArgs(['ask', 'What does POST /api/things return?', '--server', p.url, '--project', p.projectId, ...extra]));

  it('[ac:ac-c4s-ask-msg-jest-aliasem-c4s-agen] runs the peer turn in the peer\'s `Wejście: konsultacja` value, on a thread the peer founded as a consultation thread', async () => {
    peer = await startConsultationPeer();
    await ask(peer);

    const rows = peer.threads();
    expect(rows).toHaveLength(1);
    // The value is the one the PEER's registry gives the consultation entry.
    expect(rows[0]!.context_type).toBe(consultationContextType());
    expect(rows[0]!.consultation).toBe(1);
    // …and the turn ran on that thread.
    expect(turnMock).toHaveBeenCalledTimes(1);
    expect(turnMock.mock.calls[0]![1].thread.id).toBe(rows[0]!.id);
  });

  it('[ac:ac-c4s-ask-msg-zwraca-wylacznie-ostatnia] prints only the last answer of the peer turn, as `{ threadId, answer }`', async () => {
    peer = await startConsultationPeer();
    await ask(peer);

    const printed = JSON.parse(stdout.join(''));
    const threadId = peer.threads()[0]!.id;
    expect(printed).toEqual({ threadId, answer: 'The endpoint returns 201.' });
    // No intermediate text, no message list.
    expect(stdout.join('')).not.toContain('Let me look at the endpoint first.');
  });

  it('[ac:ac-c4s-ask-z-flaga-kontekstu-ct-albo-bri] `c4s ask` with `--ct` or `--brief` ends with INVALID_ARGS, and no thread is founded', async () => {
    peer = await startConsultationPeer();
    await expect(ask(peer, '--ct', 'ask')).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    await expect(ask(peer, '--ct', 'chat')).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    await expect(ask(peer, '--brief', 'v1-to-v2.md')).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    expect(peer.threads()).toHaveLength(0);
    expect(turnMock).not.toHaveBeenCalled();
  });

  it('[ac:ac-konsultacja-projektu-bez-wartosci-z-w] consulting a project whose registry has no `Wejście: konsultacja` value ends with PROJECT_WITHOUT_CONSULTATION, and no thread is founded', async () => {
    // A registry without the consultation row (`ask`).
    peer = await startConsultationPeer({ contextTypes: ['chat', 'brief', 'patch'] });
    await expect(ask(peer)).rejects.toMatchObject({ code: 'PROJECT_WITHOUT_CONSULTATION' });
    expect(peer.threads()).toHaveLength(0);
    expect(turnMock).not.toHaveBeenCalled();
  });
});

/**
 * 2.1.89 (M11 `6exnmup9`, MCP `c4s-tools-ask`) — consulting a Codebase project.
 * Its registry is the one its type's capability set gives (`code-root`, no
 * `pages`): `ask` requires `pages`, so the consultation value is `code_reader`,
 * a value that cannot plan — its consultation only answers. And a peer turn
 * refused by the hard-sandbox gate (M05 `lr7b5blv`) reaches the caller as that
 * code, not as an answer.
 */
describe('c4s ask — a Codebase peer (2.1.89)', () => {
  let peer: ConsultationPeer | undefined;
  let stdout: string[];
  let writeSpy: ReturnType<typeof vi.spyOn> | undefined;
  const codebaseRegistry = () =>
    projectContextTypeRows(new Set(CODEBASE_PROJECT_TYPE.capabilities)).map((r) => r.value);

  beforeEach(() => {
    turnMock.mockClear();
    stdout = [];
    writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
      stdout.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
  });
  afterEach(async () => {
    writeSpy?.mockRestore();
    await peer?.close();
    peer = undefined;
  });

  const ask = (p: ConsultationPeer) =>
    runAsk_cli(parseArgs(['ask', 'Where is the retry policy implemented?', '--server', p.url, '--project', p.projectId]));

  it('[ac:ac-konsultacja-projektu-codebase-biegnie] the consultation of a Codebase project runs in the value `code_reader`', async () => {
    peer = await startConsultationPeer({ contextTypes: codebaseRegistry() });
    await ask(peer);

    const rows = peer.threads();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.context_type).toBe('code_reader');
    expect(rows[0]!.consultation).toBe(1);
    // The turn ran on that thread, in that value.
    expect(turnMock).toHaveBeenCalledTimes(1);
    expect(turnMock.mock.calls[0]![1].thread.id).toBe(rows[0]!.id);
  });

  it('[ac:ac-konsultacja-projektu-typu-codebase-zw] the consultation of a Codebase project answers without a `Plan:` line, even when a plan changed during the turn', async () => {
    let plans = [{ path: 'older-plan.md', hash: 'h-old' }];
    peer = await startConsultationPeer({
      contextTypes: codebaseRegistry(),
      planService: (dir) => ({ rootDir: path.join(dir, '.claude4spec', 'plans'), listPlans: () => plans.map((p) => ({ ...p })) }),
    });
    const peerDir = peer.dir;
    turnMock.mockImplementationOnce(async (_deps: unknown, input: { thread: { id: string } }) => {
      // Something changes the plans root while the turn runs — the turn did not leave it.
      plans = [...plans, { path: 'rename-the-endpoint.md', hash: 'h-new' }];
      return { threadId: input.thread.id, answer: `The retry policy is in ${path.join(peerDir, 'src', 'retry.ts')}.`, messages: [] };
    });

    await ask(peer);

    const printed = JSON.parse(stdout.join('')) as { threadId: string; answer: string };
    expect(printed.answer).not.toMatch(/^Plan:/m);
    expect(printed.answer).not.toContain('rename-the-endpoint.md');
    // The answer is still the peer's operation answer: its directory is scrubbed.
    expect(printed.answer).toBe('The retry policy is in src/retry.ts.');
  });

  it('a consultation in a value that cannot plan never lists the plans root, before or after the turn (ask-codebase rev-0001)', async () => {
    const listPlans = vi.fn(() => [{ path: 'older-plan.md', hash: 'h-old' }]);
    peer = await startConsultationPeer({
      contextTypes: codebaseRegistry(),
      planService: (dir) => ({ rootDir: path.join(dir, '.claude4spec', 'plans'), listPlans }),
    });
    await ask(peer);
    expect(turnMock).toHaveBeenCalledTimes(1);
    expect(listPlans).not.toHaveBeenCalled();
  });

  it('[ac:ac-gdy-tura-peera-konczy-sie-bledem-sand] a peer turn that ends with SANDBOX_REQUIRED makes `c4s ask` end with that code, not with an answer', async () => {
    peer = await startConsultationPeer({ contextTypes: codebaseRegistry() });
    turnMock.mockImplementationOnce(async () => {
      throw new AgentTurnError('SANDBOX_REQUIRED', `${SANDBOX_REQUIRED_MESSAGE} The sandbox degraded during the turn.`);
    });

    await expect(ask(peer)).rejects.toMatchObject({ code: 'SANDBOX_REQUIRED' });
    // Nothing was printed as an answer.
    expect(stdout.join('')).toBe('');
    expect(turnMock).toHaveBeenCalledTimes(1);
  });
});
