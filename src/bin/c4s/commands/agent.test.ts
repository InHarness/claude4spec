import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseArgs } from '../args.js';
import { runAgentCmd } from './agent.js';

/**
 * `--brief "$UNSET_VAR"` is exactly the shape the skills use to pass a path
 * between steps: an EMPTY `--brief` is an argument error, never a fresh thread.
 */
describe('c4s agent — an empty --brief is an argument error', () => {
  const run = (argv: string[]) => runAgentCmd(parseArgs(argv));

  it('rejects --brief with an empty value before any server discovery', async () => {
    await expect(run(['agent', 'msg', '--brief', ''])).rejects.toThrow(
      /--brief needs a path/,
    );
  });

  it('rejects a valueless --brief (parsed as a boolean flag) — INVALID_ARGS by the argv rule (2.1.23)', async () => {
    await expect(run(['agent', 'msg', '--brief'])).rejects.toMatchObject({
      code: 'INVALID_ARGS',
      message: expect.stringMatching(/--brief requires a value/),
    });
  });
});

/**
 * 2.1.29 — `--plan <planPath>` always founds a NEW chat thread, so the flags
 * that pick a thread or another context are argument errors, refused before
 * any server discovery.
 */
describe('c4s agent --plan — local validation', () => {
  const run = (argv: string[]) => runAgentCmd(parseArgs(argv));
  afterEach(() => vi.unstubAllGlobals());

  it('[ac:ac-plan-razem-z-thread-konczy-sie-invali] --plan with --thread → INVALID_ARGS', async () => {
    await expect(run(['agent', 'msg', '--plan', 'p.md', '--thread', 'T1'])).rejects.toMatchObject({
      code: 'INVALID_ARGS',
      message: expect.stringMatching(/--plan does not go with --thread/),
    });
  });

  it('[ac:ac-plan-razem-z-brief-konczy-sie-invalid] --plan with --brief → INVALID_ARGS', async () => {
    await expect(run(['agent', 'msg', '--plan', 'p.md', '--ct', 'chat', '--brief', 'b.md'])).rejects.toMatchObject({
      code: 'INVALID_ARGS',
      message: expect.stringMatching(/--plan does not go with --brief/),
    });
  });

  it.each(['brief', 'pages_reader', 'patch'])(
    '[ac:ac-plan-razem-z-ct-innym-niz-chat-konczy] --plan with --ct %s → INVALID_ARGS',
    async (ct) => {
      await expect(run(['agent', 'msg', '--plan', 'p.md', '--ct', ct])).rejects.toMatchObject({
        code: 'INVALID_ARGS',
        message: expect.stringMatching(new RegExp(`--ct ${ct} does not go with it`)),
      });
    },
  );

  it('rejects an empty --plan', async () => {
    await expect(run(['agent', 'msg', '--plan', ''])).rejects.toThrow(/--plan needs a path/);
  });

  it.each([[[]], [['--ct', 'chat']]])('--plan %o needs no --ct — gets past validation to server discovery', async (extra) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
      }),
    );
    await expect(
      run(['agent', 'msg', '--plan', 'p.md', ...extra, '--server', 'http://127.0.0.1:9', '--project', 'peer']),
    ).rejects.toMatchObject({ code: 'SERVER_NOT_RUNNING' });
  });
});

/**
 * 2.1.74 — `--patch <path>` founds a NEW patch thread on an existing patch. It
 * excludes the other thread selectors and needs `--ct patch`; `--ct patch`
 * with neither `--thread` nor `--patch` is the replaced "continuation only" rule.
 * All refused before any request.
 */
describe('c4s agent --patch — local validation', () => {
  const run = (argv: string[]) => runAgentCmd(parseArgs(argv));
  afterEach(() => vi.unstubAllGlobals());
  const noFetch = () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    return fetchSpy;
  };

  it('[ac:ac-ct-patch-bez-thread-i-bez-patch-koncz] --ct patch with neither --thread nor --patch → INVALID_ARGS, fix: pass --patch', async () => {
    const fetchSpy = noFetch();
    await expect(run(['agent', 'msg', '--ct', 'patch'])).rejects.toMatchObject({
      code: 'INVALID_ARGS',
      message: expect.stringMatching(/--ct patch needs --patch <path>/),
      hint: 'pass --patch <path>',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([[[]], [['--ct', 'chat']], [['--ct', 'brief']], [['--ct', 'pages_reader']]])(
    '[ac:ac-patch-bez-ct-patch-konczy-sie-invalid] --patch with %o (not --ct patch) → INVALID_ARGS, fix: pass --ct patch',
    async (extra) => {
      const fetchSpy = noFetch();
      await expect(run(['agent', 'msg', '--patch', 'p.md', ...extra])).rejects.toMatchObject({
        code: 'INVALID_ARGS',
        message: expect.stringMatching(/needs --ct patch/),
        hint: 'pass --ct patch',
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it('[ac:ac-patch-razem-z-thread-konczy-sie-inval] --patch with --thread → INVALID_ARGS', async () => {
    const fetchSpy = noFetch();
    await expect(run(['agent', 'msg', '--ct', 'patch', '--patch', 'p.md', '--thread', 'T1'])).rejects.toMatchObject({
      code: 'INVALID_ARGS',
      message: expect.stringMatching(/--patch does not go with --thread/),
      hint: 'pass only one of --patch, --thread, --brief, --plan',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('[ac:ac-patch-razem-z-brief-konczy-sie-invali] --patch with --brief → INVALID_ARGS', async () => {
    const fetchSpy = noFetch();
    await expect(run(['agent', 'msg', '--ct', 'patch', '--patch', 'p.md', '--brief', 'b.md'])).rejects.toMatchObject({
      code: 'INVALID_ARGS',
      message: expect.stringMatching(/--patch does not go with --brief/),
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('[ac:ac-patch-razem-z-plan-konczy-sie-invalid] --patch with --plan → INVALID_ARGS', async () => {
    const fetchSpy = noFetch();
    await expect(run(['agent', 'msg', '--ct', 'patch', '--patch', 'p.md', '--plan', 'auth-refactor.md'])).rejects.toMatchObject({
      code: 'INVALID_ARGS',
      message: expect.stringMatching(/--patch does not go with --plan/),
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects an empty --patch', async () => {
    await expect(run(['agent', 'msg', '--ct', 'patch', '--patch', ''])).rejects.toThrow(/--patch needs a path/);
  });

  it('--ct patch --patch <path> gets past validation to server discovery', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
      }),
    );
    await expect(
      run(['agent', 'msg', '--ct', 'patch', '--patch', 'p.md', '--server', 'http://127.0.0.1:9', '--project', 'peer']),
    ).rejects.toMatchObject({ code: 'SERVER_NOT_RUNNING' });
  });
});

describe('c4s agent --ct patch --patch — the command surface', () => {
  const run = (argv: string[]) => runAgentCmd(parseArgs(argv));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('[entity:cli-command/agent] declares --patch, NOT_FOUND, and prints the new patch thread\'s threadId', async () => {
    const { agentCommand } = await import('./agent.js');
    expect(agentCommand.flags).toContain('patch');
    expect(agentCommand.errorCodes).toContain('NOT_FOUND');

    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(String(url));
        const reply = (body: unknown) => ({ status: 200, ok: true, json: async () => body });
        if (String(url).endsWith('/config')) return reply({ name: 'peer', $schemaVersion: 4, configHash: 'sha256:test', roots: [], entitiesDir: 'entities', writingStyle: null, onboarding: {} });
        if (String(url).endsWith('/threads')) return reply({ data: { threadId: 'T-patch' } });
        return reply({ threadId: 'T-patch', answer: 'done', messages: [] });
      }),
    );
    let out = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      out += String(chunk);
      return true;
    });
    await run(['agent', 'msg', '--ct', 'patch', '--patch', '.claude4spec/patches/v1-drift.md', '--server', 'http://localhost:9999', '--project', 'peer']);
    expect(urls.some((u) => /\/api\/projects\/peer\/artifacts\/patch\/v1-drift\.md\/threads$/.test(u))).toBe(true);
    expect(JSON.parse(out)).toMatchObject({ threadId: 'T-patch', answer: 'done' });
  });
});

/**
 * 2.1.88 (M11 `m11dcore`) — `--ct` takes any value of the project's registry:
 * the command holds no closed enumeration, the server's create-thread route
 * decides, and a refused value comes back as INVALID_ARGS. A value with
 * `Wejście: —` needs its artifact route: `--ct patch` needs `--patch`. 2.1.151:
 * `brief` is in no registry; `--brief <path>` opens a `codebase_chat` thread on
 * an existing brief, and the brief origin flags belong to `c4s create-brief`.
 */
describe('c4s agent --ct — any value of the project registry (2.1.88)', () => {
  const run = (argv: string[]) => runAgentCmd(parseArgs(argv));
  const SERVER = ['--server', 'http://localhost:9999', '--project', 'peer'];
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** A peer whose create-thread route admits `admitted` (any other value → 400 VALIDATION). */
  function stubPeer(admitted: readonly string[]) {
    const calls: Array<{ url: string; body: Record<string, unknown> | undefined }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: { body?: string }) => {
        const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
        calls.push({ url: String(url), body });
        const reply = (status: number, b: unknown) => ({ status, ok: status < 300, json: async () => b });
        if (String(url).endsWith('/config')) return reply(200, { name: 'peer', $schemaVersion: 4, configHash: 'sha256:test', roots: [], writingStyle: null, onboarding: {} });
        if (String(url).endsWith('/threads') && String(url).includes('/artifacts/brief/')) {
          return reply(201, { data: { threadId: 'T-brief' } });
        }
        if (String(url).endsWith('/threads')) {
          const ct = body?.context_type;
          if (ct !== undefined && !admitted.includes(String(ct))) {
            return reply(400, { error: { code: 'VALIDATION', message: `context_type '${String(ct)}' is not a value of this project's context-type registry` } });
          }
          return reply(201, { data: { id: 'T-new', contextType: ct ?? 'chat' } });
        }
        return reply(200, { threadId: url.includes('T-brief') ? 'T-brief' : 'T-new', answer: 'done', messages: [] });
      }),
    );
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    return calls;
  }

  it('[ac:ac-c4s-agent-msg-ct-brief-w-projekcie-sp] `c4s agent "<msg>" --ct brief` ends with INVALID_ARGS in every project — `brief` is in no registry; no request', async () => {
    const calls = stubPeer(['chat', 'pages_reader', 'codebase_chat']);
    await expect(run(['agent', 'msg', '--ct', 'brief', ...SERVER])).rejects.toMatchObject({
      code: 'INVALID_ARGS',
      hint: expect.stringMatching(/c4s create-brief/),
    });
    expect(calls).toHaveLength(0);
  });

  it.each([
    [['--spec', 'shop-spec', '--to', 'r2']],
    [['--from', 'r1']],
    [['--to', 'r2']],
    [['--roots', 'docs']],
    [['--suffix', 's']],
    [['--ct', 'brief', '--spec', 'shop-spec', '--to', 'r2', '--roots', 'docs']],
    [['--brief', 'b.md', '--suffix', 's']],
  ])('[ac:ac-create-mode-ct-brief-source-spoza] `c4s agent` with the brief origin flags %o → INVALID_ARGS before any request', async (extra) => {
    const calls = stubPeer(['chat', 'pages_reader', 'codebase_chat']);
    await expect(run(['agent', 'msg', ...extra, ...SERVER])).rejects.toMatchObject({
      code: 'INVALID_ARGS',
      hint: 'create the brief with c4s create-brief, then pass --brief <briefPath>',
    });
    expect(calls).toHaveLength(0);
  });

  it('[ac:ac-attach-mode-c4s-agent-msg-ct-bri] `c4s agent "<msg>" --brief <path>` without --ct attaches a thread on the brief, then runs the turn on it', async () => {
    const calls = stubPeer(['codebase_chat']);
    await run(['agent', 'msg', '--brief', 'drift.md', ...SERVER]);
    const attachIdx = calls.findIndex((c) => /\/api\/projects\/peer\/artifacts\/brief\/drift\.md\/threads$/.test(c.url));
    const askIdx = calls.findIndex((c) => c.url.endsWith('/threads/T-brief/ask'));
    expect(attachIdx).toBeGreaterThan(0);
    expect(askIdx).toBeGreaterThan(attachIdx);
    // No brief is minted and no generic thread is founded.
    expect(calls.some((c) => c.url.endsWith('/briefs'))).toBe(false);
    expect(calls.some((c) => /\/api\/projects\/peer\/threads$/.test(c.url))).toBe(false);
  });

  it('[ac:ac-c4s-agent-msg-brief-claude4spec-brief] `--brief .claude4spec/briefs/<slug>.md` attaches the same brief as `--brief <slug>.md`', async () => {
    const calls = stubPeer(['codebase_chat']);
    await run(['agent', 'msg', '--brief', '.claude4spec/briefs/drift.md', ...SERVER]);
    expect(calls.some((c) => /\/api\/projects\/peer\/artifacts\/brief\/drift\.md\/threads$/.test(c.url))).toBe(true);
  });

  it.each([['brief'], ['chat'], ['pages_reader'], ['code_reader']])(
    '[ac:ac-c4s-agent-msg-brief-path-razem-z-ct-i] `--brief <path>` with `--ct %s` (not the default value) → INVALID_ARGS, no request',
    async (ct) => {
      const calls = stubPeer(['codebase_chat']);
      await expect(run(['agent', 'msg', '--brief', 'drift.md', '--ct', ct, ...SERVER])).rejects.toMatchObject({
        code: 'INVALID_ARGS',
      });
      expect(calls).toHaveLength(0);
    },
  );

  it('[entity:cli-command/agent] `--brief <path>` with `--thread` → INVALID_ARGS, no request', async () => {
    const calls = stubPeer(['codebase_chat']);
    await expect(run(['agent', 'msg', '--brief', 'drift.md', '--thread', 'T1', ...SERVER])).rejects.toMatchObject({
      code: 'INVALID_ARGS',
    });
    expect(calls).toHaveLength(0);
  });

  it('[entity:cli-command/agent] `--brief <path>` with `--ct codebase_chat` (the default value) is accepted', async () => {
    const calls = stubPeer(['codebase_chat']);
    await run(['agent', 'msg', '--brief', 'drift.md', '--ct', 'codebase_chat', ...SERVER]);
    expect(calls.some((c) => c.url.endsWith('/threads/T-brief/ask'))).toBe(true);
  });

  it('[entity:cli-command/agent] `--ct <value>` reaches the create-thread route with that value — no closed list in the command', async () => {
    const calls = stubPeer(['chat', 'pages_reader', 'review']);
    await run(['agent', 'msg', '--ct', 'review', ...SERVER]);
    expect(calls.find((c) => c.url.endsWith('/threads'))?.body).toEqual({ context_type: 'review' });
    // `--ct pages_reader` opens a `pages_reader` thread directly — not through the consultation entry.
    await run(['agent', 'msg', '--ct', 'pages_reader', ...SERVER]);
    expect(calls.filter((c) => c.url.endsWith('/threads')).at(-1)?.body).toEqual({ context_type: 'pages_reader' });
  });

  it('[entity:cli-command/agent] `--ct ask` (withdrawn, no alias) against a registry without `ask` → the server refuses POST /threads (400 VALIDATION), INVALID_ARGS, and no turn runs', async () => {
    const calls = stubPeer(['chat', 'patch', 'pages_reader']);
    await expect(run(['agent', 'msg', '--ct', 'ask', ...SERVER])).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    // The command holds no closed list: the value reached the create-thread route, which refused it.
    expect(calls.filter((c) => c.url.endsWith('/threads')).at(-1)?.body).toEqual({ context_type: 'ask' });
    expect(calls.some((c) => c.url.endsWith('/ask'))).toBe(false);
  });

  it('[entity:cli-command/agent] without --ct the project picks its `Wejście: domyślny` value', async () => {
    const calls = stubPeer(['chat']);
    await run(['agent', 'msg', ...SERVER]);
    expect(calls.find((c) => c.url.endsWith('/threads'))?.body).toEqual({});
  });

  it('[entity:cli-command/agent] `--ct` outside the project registry → INVALID_ARGS, and no turn runs', async () => {
    const calls = stubPeer(['chat', 'pages_reader']);
    await expect(run(['agent', 'msg', '--ct', 'bogus', ...SERVER])).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    expect(calls.some((c) => c.url.endsWith('/ask'))).toBe(false);
  });

  it('[entity:cli-command/agent] an empty `--ct` → INVALID_ARGS before any request', async () => {
    const calls = stubPeer(['chat']);
    await expect(run(['agent', 'msg', '--ct', '', ...SERVER])).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    expect(calls).toHaveLength(0);
  });
});

/**
 * 2.1.89 (cli-command `agent`, M11 `vmyqprmc`) — the record speaks of the
 * project's default value, not of `chat`, and `--plan` works only in a project
 * with plans. The command reads no project type: in a project without plans
 * (a Codebase project, M10 not mounted) the plan attach has no route, and the
 * command ends with `NOT_FOUND` before any turn.
 */
describe('c4s agent — the default value and --plan in a project without plans (2.1.89)', () => {
  const run = (argv: string[]) => runAgentCmd(parseArgs(argv));
  const SERVER = ['--server', 'http://localhost:9999', '--project', 'peer'];
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('[entity:cli-command/agent] `--patch` without `--ct` (the default value) → INVALID_ARGS, fix: pass --ct patch, before any request', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    await expect(run(['agent', 'msg', '--patch', 'p.md'])).rejects.toMatchObject({
      code: 'INVALID_ARGS',
      message: expect.stringMatching(/needs --ct patch \(got the default value\)/),
      hint: 'pass --ct patch',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('[entity:cli-command/agent] `--plan` with a `--ct` other than the default value → INVALID_ARGS, also a value of a project without plans', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    for (const ct of ['code_reader', 'pages_reader']) {
      await expect(run(['agent', 'msg', '--plan', 'p.md', '--ct', ct])).rejects.toMatchObject({
        code: 'INVALID_ARGS',
        message: expect.stringMatching(new RegExp(`default value.*--ct ${ct} does not go with it`)),
      });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('[entity:cli-command/agent] `--plan` in a project without plans ends with NOT_FOUND (no route), and no turn runs', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(String(url));
        const reply = (status: number, b: unknown) => ({ status, ok: status < 300, json: async () => b });
        if (String(url).endsWith('/config')) return reply(200, { name: 'peer', $schemaVersion: 4, configHash: 'sha256:test', roots: [], writingStyle: null, onboarding: {} });
        // No plans in this project: the attach route is not mounted.
        return reply(404, { error: { code: 'NOT_FOUND', message: 'no route' } });
      }),
    );
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await expect(run(['agent', 'msg', '--plan', 'p.md', ...SERVER])).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(urls.some((u) => /\/artifacts\/plan\/p\.md\/threads$/.test(u))).toBe(true);
    expect(urls.some((u) => u.endsWith('/ask'))).toBe(false);
  });
});

/**
 * 2.1.90 (M11 `euyb84yv`) — the health-check fingerprint is the identity triple
 * of the config read, so a codebase project (whose read carries no
 * `writingStyle`) is recognized and the turn family founds its thread.
 * 2.1.169: its read carries `roots` with an entry of `kind: sources`.
 */
describe('c4s agent — a codebase-type project (2.1.90)', () => {
  const run = (argv: string[]) => runAgentCmd(parseArgs(argv));
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('[ac:ac-komenda-tury-c4s-agent-na-projekt-typ] `c4s agent` on a codebase project whose config read carries roots with a `kind: sources` entry and no writingStyle passes the health-check and founds a thread (create-thread)', async () => {
    const CODEBASE_CONFIG = {
      name: 'code',
      $schemaVersion: 4,
      configHash: 'sha256:codebase',
      projectType: 'codebase',
      roots: [{ id: 'code', name: 'Code', dir: '.', kind: 'sources' }],
      onboarding: { completed: true },
    };
    expect(CODEBASE_CONFIG.roots.some((r) => r.kind === 'sources')).toBe(true);
    expect(CODEBASE_CONFIG).not.toHaveProperty('writingStyle');
    const calls: Array<{ method: string; url: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: { method?: string }) => {
        calls.push({ method: init?.method ?? 'GET', url: String(url) });
        const reply = (status: number, b: unknown) => ({ status, ok: status < 300, json: async () => b });
        if (String(url).endsWith('/config')) return reply(200, CODEBASE_CONFIG);
        if (String(url).endsWith('/threads')) return reply(201, { data: { id: 'T-code' } });
        return reply(200, { threadId: 'T-code', answer: 'done', messages: [] });
      }),
    );
    let out = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      out += String(chunk);
      return true;
    });

    await run(['agent', 'msg', '--server', 'http://localhost:9999', '--project', 'code']);

    // The health-check ran first and did not refuse …
    expect(calls[0]!.url).toBe('http://localhost:9999/api/projects/code/config');
    // … then create-thread founded the thread the turn ran in.
    const createIdx = calls.findIndex((c) => c.method === 'POST' && /\/api\/projects\/code\/threads$/.test(c.url));
    expect(createIdx).toBeGreaterThan(0);
    const askIdx = calls.findIndex((c) => /\/api\/projects\/code\/threads\/T-code\/ask$/.test(c.url));
    expect(askIdx).toBeGreaterThan(createIdx);
    expect(JSON.parse(out)).toMatchObject({ threadId: 'T-code', answer: 'done' });
  });
});

/**
 * 2.1.108 (M11 `m11dcore`) — `--effort` takes the full set of reasoning levels,
 * and neither `--effort` nor `--model` has a default on this side: without the
 * flag the run-turn body carries no such field and the server decides.
 */
describe('c4s agent — --effort / --model without own defaults (2.1.108)', () => {
  const run = (argv: string[]) => runAgentCmd(parseArgs(argv));
  const CONFIG = { name: 'peer', $schemaVersion: 4, configHash: 'sha256:peer', onboarding: { completed: true } };
  let askBodies: Array<Record<string, unknown>>;

  beforeEach(() => {
    askBodies = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: { body?: string }) => {
        const reply = (status: number, b: unknown) => ({ status, ok: status < 300, json: async () => b });
        if (String(url).endsWith('/config')) return reply(200, CONFIG);
        if (String(url).endsWith('/threads')) return reply(201, { data: { id: 'T1' } });
        askBodies.push(init?.body ? JSON.parse(init.body) : {});
        return reply(200, { threadId: 'T1', answer: 'done', messages: [] });
      }),
    );
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const SERVER = ['--server', 'http://localhost:9999', '--project', 'peer'];

  it.each(['off', 'low', 'medium', 'high', 'max'])(
    '[ac:ac-runagent-przyjmuje-opcjonalny-effort] `c4s agent --effort %s` is accepted and sent as is',
    async (effort) => {
      await run(['agent', 'msg', ...SERVER, '--effort', effort]);
      expect(askBodies).toHaveLength(1);
      expect(askBodies[0]).toMatchObject({ effort });
      expect(askBodies[0]).not.toHaveProperty('model');
    },
  );

  it('without --effort and --model the run-turn body carries neither field', async () => {
    await run(['agent', 'msg', ...SERVER]);
    expect(askBodies).toHaveLength(1);
    expect(askBodies[0]).toEqual({ message: 'msg' });
  });

  it('an --effort outside the reasoning levels → INVALID_ARGS before any request', async () => {
    await expect(run(['agent', 'msg', ...SERVER, '--effort', 'extreme'])).rejects.toMatchObject({
      code: 'INVALID_ARGS',
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});
