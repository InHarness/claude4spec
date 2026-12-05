/**
 * M05 — the adapter-stream contract the turn loop builds on, read off the REAL
 * `@inharness-ai/agent-adapters` library (no mock of the module in this file).
 *
 * `agent-turn.test.ts` mocks `createAdapter` and scripts the event stream; this
 * file proves the library actually produces what those scripts assume:
 *
 * - a path-scope degradation is signalled by the static capability
 *   (`architectureCapabilities(arch).pathScope`) before the run, or by a
 *   `{ type: 'warning' }` event inside `execute()`;
 * - an unenforceable deny group is delivered as an `error` EVENT with
 *   `phase: 'init'` on the first `next()`, never thrown, and the stream then
 *   ends.
 *
 * Neither case spawns a process: both are answered before the adapter reaches
 * its SDK import.
 */
import { describe, it, expect } from 'vitest';
import {
  AdapterToolPolicyError,
  architectureCapabilities,
  createAdapter,
  probeToolGating,
  type RuntimeExecuteParams,
} from '@inharness-ai/agent-adapters';
import { sandboxRequiredRefusal } from './agent-execution-scope.js';

type StreamEvent = { type: string; [key: string]: unknown };

/** Execute params of a run that asks `codex` to deny `shell` — a group codex cannot enforce. */
const codexDenyShell = (): RuntimeExecuteParams =>
  ({
    prompt: 'hi',
    systemPrompt: '',
    model: 'gpt-5-codex',
    cwd: process.cwd(),
    disallowedToolGroups: ['shell'],
  }) as unknown as RuntimeExecuteParams;

const iteratorOf = (params: RuntimeExecuteParams, architecture: Parameters<typeof createAdapter>[0]) => {
  const adapter = createAdapter(architecture);
  return { adapter, it: adapter.execute(params)[Symbol.asyncIterator]() as AsyncIterator<StreamEvent> };
};

describe('agent-adapters — path-scope degradation signal (M05)', () => {
  it('[ac:ac-adapter-bez-natywnego-sandboxa-opencode] an adapter without a native sandbox (OpenCode) signals it through architectureCapabilities(arch).pathScope before the run, or through a { type: \'warning\' } event in the execute() stream', async () => {
    // Channel 1 — the static capability, read before the run.
    expect(architectureCapabilities('opencode').pathScope).toBe(false);
    expect(architectureCapabilities('opencode-openrouter').pathScope).toBe(false);
    expect(architectureCapabilities('claude-code').pathScope).toBe(true);
    // The runtime reads that capability before dispatch: the same base-on-deny-list
    // scope is refused on opencode and allowed on claude-code.
    const scope = { disallowedPaths: [process.cwd()] };
    expect(sandboxRequiredRefusal('opencode', scope, process.cwd())).toMatchObject({ code: 'SANDBOX_REQUIRED' });
    expect(sandboxRequiredRefusal('claude-code', scope, process.cwd())).toBeNull();

    // Channel 2 — a `warning` event in the execute() stream, before anything runs.
    const { adapter, it: stream } = iteratorOf(
      {
        prompt: 'hi',
        systemPrompt: '',
        model: 'openrouter/some-model',
        cwd: process.cwd(),
        disallowedPaths: [`${process.cwd()}/secret`],
        architectureConfig: { opencode_apiKey: 'test-key-not-used' },
      } as unknown as RuntimeExecuteParams,
      'opencode',
    );
    try {
      const first = await stream.next();
      expect(first.done).toBe(false);
      expect(first.value).toMatchObject({ type: 'warning' });
      expect(String((first.value as StreamEvent).message)).toMatch(/path sandbox/);
    } finally {
      // Stop before the adapter reaches its SDK import / server spawn.
      adapter.abort();
      await stream.return?.();
    }
  });
});

describe('agent-adapters — unenforceable deny group (M05)', () => {
  it('[ac:ac-grupa-deny-nieegzekwowalna-na-archite] when probeToolGating reports a deny group unenforceable for the architecture, the first next() of the adapter stream yields { type: \'error\', phase: \'init\' } carrying AdapterToolPolicyError', async () => {
    // The probe says it: `shell` has no primitive on codex.
    expect(probeToolGating('codex', ['shell'])).toEqual([
      expect.objectContaining({ group: 'shell', enforceable: false }),
    ]);

    const { it: stream } = iteratorOf(codexDenyShell(), 'codex');
    const first = await stream.next();
    expect(first.done).toBe(false);
    const event = first.value as StreamEvent;
    expect(event).toMatchObject({ type: 'error', phase: 'init' });
    expect(event.error).toBeInstanceOf(AdapterToolPolicyError);
    expect((event.error as AdapterToolPolicyError).unenforceable).toEqual(['shell']);
  });

  it('[ac:ac-grupa-deny-nieegzekwowalna-na-archite-2] the adapter stream iterator does not throw on an unenforceable deny group', async () => {
    const { it: stream } = iteratorOf(codexDenyShell(), 'codex');
    // Every `next()` resolves — the refusal is delivered, not thrown.
    await expect(stream.next()).resolves.toMatchObject({ done: false, value: { type: 'error' } });
    await expect(stream.next()).resolves.toMatchObject({ done: true });

    // And a plain `for await` over a fresh run completes without an exception.
    const drain = async (): Promise<number> => {
      let n = 0;
      for await (const event of createAdapter('codex').execute(codexDenyShell())) {
        if (event) n += 1;
      }
      return n;
    };
    await expect(drain()).resolves.toBe(1);
  });

  it('[ac:ac-grupa-deny-nieegzekwowalna-na-archite-3] on an unenforceable deny group the adapter stream is only `error` and `done` — no adapter_ready and no result', async () => {
    const { it: stream } = iteratorOf(codexDenyShell(), 'codex');
    const types: string[] = [];
    for (;;) {
      const step = await stream.next();
      if (step.done) {
        types.push('done');
        break;
      }
      types.push((step.value as StreamEvent).type);
    }
    expect(types).toEqual(['error', 'done']);
    expect(types).not.toContain('adapter_ready');
    expect(types).not.toContain('result');
  });
});
