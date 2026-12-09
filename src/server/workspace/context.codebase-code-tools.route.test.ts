/**
 * 2.1.89 (rev-0001; M62 `m62ctxreg`, `hi30kf0r`; M61) — the real path of a
 * Codebase project, end to end: the project context is built by
 * `buildProjectContext` (through the plugin-test harness), its root registry
 * carries the capability-gated `sources` root, a thread opened through
 * `POST /chat` without a context type is a `code_reader` thread, its turn
 * mounts `code-tools`, and one call of that mounted server answers over the
 * project's code.
 *
 * Only the agent library's adapter is faked: it records what the turn hands to
 * `execute` and connects the mounted `code-tools` instance to an in-memory MCP
 * client, as the SDK would.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PluginTestApp } from '../../../tests/helpers/plugin-test-setup.js';

const rig = vi.hoisted(() => ({
  executes: [] as Array<Record<string, unknown>>,
  /** The answer of one `list_code_tree` call over the mounted `code-tools`. */
  treeCall: null as null | Promise<{ isError: boolean; body: Record<string, unknown> }>,
  /** The static native-sandbox capability the host reports (`pathScope`). */
  pathScope: true,
}));

vi.mock('@inharness-ai/agent-adapters', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@inharness-ai/agent-adapters')>();
  const { Client: McpClient } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport: Mem } = await import('@modelcontextprotocol/sdk/inMemory.js');
  return {
    ...actual,
    // The `sources` root (dir `.`, no direct agent fs) puts the base on the
    // deny-list; the native-sandbox capability is granted unless a test drops it.
    architectureCapabilities: (arch: Parameters<typeof actual.architectureCapabilities>[0]) => ({
      ...actual.architectureCapabilities(arch),
      pathScope: rig.pathScope,
    }),
    createAdapter: () => ({
      abort: () => {},
      execute: async function* execute(opts: Record<string, unknown>) {
        rig.executes.push(opts);
        const servers = (opts.mcpServers ?? {}) as Record<string, { instance?: unknown }>;
        for (const [name, config] of Object.entries(servers)) {
          const instance = config.instance as
            | { connect?: (t: unknown) => Promise<void>; server?: { transport?: unknown } }
            | undefined;
          if (!instance) continue;
          if (name === 'code-tools' && instance.connect) {
            const [clientT, serverT] = Mem.createLinkedPair();
            await instance.connect(serverT);
            const client = new McpClient({ name: 'rig', version: '0.0.0' });
            await client.connect(clientT);
            rig.treeCall = client.callTool({ name: 'list_code_tree', arguments: {} }).then((res) => {
              const text = (res.content as Array<{ text?: string }>)[0]?.text ?? '{}';
              return { isError: res.isError === true, body: JSON.parse(text) as Record<string, unknown> };
            });
            await rig.treeCall;
          } else {
            // Every other server reads as bound, as a healthy SDK connect leaves it.
            (instance as { server?: unknown }).server = { transport: {} };
          }
        }
        yield { type: 'result', sessionId: 'sess-codebase', output: 'ok' };
        yield { type: 'done' };
      },
    }),
  };
});

function seedCode(cwd: string): void {
  const git = (...args: string[]) => execFileSync('git', args, { cwd, stdio: 'ignore' });
  git('init', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(cwd, '.gitignore'), '.claude4spec/\n');
  fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'src', 'main.ts'), 'export const answer = 42;\n');
  git('add', '.gitignore', 'src/main.ts');
  git('commit', '-m', 'seed');
}

describe('a Codebase project context mounts code-tools for its code_reader thread (2.1.89, rev-0001)', () => {
  let app: PluginTestApp;

  beforeAll(async () => {
    const { createPluginTestApp } = await import('../../../tests/helpers/plugin-test-setup.js');
    app = await createPluginTestApp([], { projectType: 'codebase', beforeBuild: seedCode });
  }, 120_000);

  afterAll(async () => {
    await app?.cleanup();
  });

  it('[ac-watek-zalozony-bez-wskazania-typu-kon] [goal:codebase-type] context build → `sources` root registered → a thread opened without a context type is code_reader and its turn mounts code-tools → one list_code_tree call answers over the project code', async () => {
    // The project's context-type registry has `code_reader` and (2.1.103, `code-write`)
    // the loop-only `brief_implementation`; a thread opened without a type is `code_reader`.
    expect(app.contextTypes).toEqual(['code_reader', 'brief_implementation']);

    const res = await request(app.app).post(`${app.baseUrl}/chat`).send({ prompt: 'what is in src?' });
    expect(res.status).toBe(200);

    // The thread was founded with the registry's only value.
    const thread = app.db.prepare('SELECT context_type AS contextType FROM chat_thread').get() as { contextType: string };
    expect(thread.contextType).toBe('code_reader');

    // Its turn mounted code-tools — the context builds the factory only over a
    // registry root of kind `sources`, so the mount is that root registered …
    expect(rig.executes.length).toBeGreaterThan(0);
    const mounted = Object.keys((rig.executes[0]!.mcpServers ?? {}) as Record<string, unknown>);
    expect(mounted).toContain('code-tools');

    // … and one call of the mounted server answers over the `sources` root.
    expect(rig.treeCall).not.toBeNull();
    const tree = await rig.treeCall!;
    expect(tree.isError).toBe(false);
    const paths = (tree.body.entries as Array<{ path: string }>).map((e) => e.path);
    expect(paths).toContain('src');
  });

  // 2.1.89 (rev-0001, round 3; M05 `nn4361ab`, `lr7b5blv`): the chat path resolves its
  // scope with the project's capability set at both points — the turn handed to
  // `execute`, and the pre-dispatch gate of `POST /chat`.
  // 2.1.130 (M05 `gb3hn349`): the requirement is a field of the row — `code_reader`
  // keeps no built-in group, so its turn is exempt: on a host without a native
  // sandbox POST /chat opens the stream and the turn runs, sandbox still switched on.
  it('[ac:ac-tura-code-reader-w-projekcie-codebase] [goal:codebase-type] the chat turn of a Codebase project runs with the sources root (the base) on its deny-list, and POST /chat of its code_reader thread runs without SANDBOX_REQUIRED on a host without a native sandbox', async () => {
    const cwd = fs.realpathSync(app.cwd);
    const real = (p: string) => (fs.existsSync(p) ? fs.realpathSync(p) : p);
    const turn = rig.executes[0]!;
    expect((turn.disallowedPaths as string[]).map(real)).toContain(cwd);
    const sandbox = (turn.architectureConfig as { claude_sandbox: { filesystem: { denyWrite: string[] } } }).claude_sandbox;
    expect(sandbox.filesystem.denyWrite.map(real)).toContain(cwd);

    rig.pathScope = false;
    try {
      const before = rig.executes.length;
      const res = await request(app.app).post(`${app.baseUrl}/chat`).send({ prompt: 'again' });
      expect(res.status).toBe(200);
      expect(res.body?.error?.code).not.toBe('SANDBOX_REQUIRED');
      expect(res.text).not.toContain('SANDBOX_REQUIRED');
      expect(rig.executes.length).toBe(before + 1);
      const exempt = rig.executes[before]!;
      expect((exempt.disallowedPaths as string[]).map(real)).toContain(cwd);
      const exemptSandbox = (exempt.architectureConfig as { claude_sandbox: { enabled?: boolean } }).claude_sandbox;
      expect(exemptSandbox.enabled).toBe(true);
    } finally {
      rig.pathScope = true;
    }
  });
});
