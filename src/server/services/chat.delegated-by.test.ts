import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '../db/migrate.js';
import { CODE_MIGRATIONS } from '../db/code-migrations.js';
import { ChatService } from './chat.js';
import { openThreadAndRunTurn, type ServerTurnRunner } from './server-turn.js';
import type { AgentTurnDeps, AgentTurnInput } from '../routes/agent-turn.js';

/**
 * M05 — the delegation marker `chat_thread.delegated_by` (`oxnbtn9p`), the
 * delegated thread (`ihs99qec`), the server function "open thread and run turn"
 * writing it (`nue74ncb`), the lists (`vxt6l2bs`), the cascade (`4paokjdg`) and
 * the migration of the old delegations (`woc2expg`).
 */

const RUN_PIN = { runPath: 'runs/r1.json', workflow: 'plan-execution', input: { plan: 'p.md' } };
const STEP_PIN = { runPath: RUN_PIN.runPath, node: 'builder', path: 'builder' };
const MARKER = 'ws/proj/caller-1';

function freshDb(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  return db;
}

const delegatedByOf = (db: Database.Database, id: string) =>
  (db.prepare('SELECT delegated_by FROM chat_thread WHERE id = ?').get(id) as { delegated_by: string | null }).delegated_by;
const exists = (db: Database.Database, id: string) => !!db.prepare('SELECT 1 FROM chat_thread WHERE id = ?').get(id);
const rowCount = (db: Database.Database) => (db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n;

describe('delegated thread (M05 ihs99qec, oxnbtn9p)', () => {
  let db: Database.Database;
  let chat: ChatService;

  beforeEach(() => {
    db = freshDb();
    chat = new ChatService(db);
  });
  afterEach(() => db.close());

  it('[ac:ac-watek-z-niepustym-delegated-by-pojawi] [entity:get-api-threads] a delegated thread stands on the thread list with its marker', () => {
    const caller = chat.createThread('caller').id;
    const delegated = chat.createThread('delegated', { delegatedBy: `ws/proj/${caller}` });
    expect(delegated.delegatedBy).toBe(`ws/proj/${caller}`);
    expect(delegated.parentThreadId).toBeNull();
    const row = chat.listThreads(100, 0).find((r) => r.id === delegated.id);
    expect(row).toMatchObject({ kind: 'agent', parentThreadId: null, delegatedBy: `ws/proj/${caller}` });
    expect(chat.listThreads(100, 0).find((r) => r.id === caller)?.delegatedBy).toBeNull();
  });

  it('[ac:ac-wiersz-chat-thread-z-niepustym-delega] [ac:ac-wiersz-chat-thread-z-niepustym-delega-2] a marker excludes a parent, a step pin, a consultation, the retired banka marker and the workflow kind — refused before any row is written', () => {
    const agent = chat.createThread('agent').id;
    const wf = chat.createThread('run', { threadKind: 'workflow', workflowRunPin: RUN_PIN }).id;
    const before = rowCount(db);
    expect(() => chat.createThread('x', { delegatedBy: MARKER, parentThreadId: wf, workflowStepPin: STEP_PIN })).toThrow(/delegated/);
    expect(() => chat.createThread('x', { delegatedBy: MARKER, parentThreadId: agent, spawnedByToolUseId: 'tu' })).toThrow(/delegated/);
    expect(() => chat.createThread('x', { delegatedBy: MARKER, workflowStepPin: STEP_PIN })).toThrow(/delegated/);
    expect(() => chat.createThread('x', { delegatedBy: MARKER, consultation: true })).toThrow(/consultation/);
    expect(() => chat.createThread('x', { delegatedBy: MARKER, threadKind: 'workflow', workflowRunPin: { ...RUN_PIN, runPath: 'r2.json' } })).toThrow(
      /delegated_by/,
    );
    expect(() => chat.createThread('x', { delegatedBy: 'not-an-address' })).toThrow(/workspace/);
    expect(rowCount(db)).toBe(before);
  });

  it('[ac:ac-delegated-by-watku-nie-zmienia-sie-po] the marker does not change after founding', () => {
    const t = chat.createThread('delegated', { delegatedBy: MARKER });
    chat.updateThreadSettings(t.id, { planMode: true });
    chat.attachPlanToThread(t.id, 'p.md');
    chat.addMessage(t.id, 'user', 'hello');
    expect(delegatedByOf(db, t.id)).toBe(MARKER);
    expect(chat.getThreadMeta(t.id)?.delegatedBy).toBe(MARKER);
  });

  it('[ac:ac-post-api-threads-zaklada-watek-z-dele] a thread founded without a marker (as POST /api/threads founds it) has delegated_by NULL', () => {
    const t = chat.createThread('plain', { contextType: 'chat' });
    expect(delegatedByOf(db, t.id)).toBeNull();
    expect(t.delegatedBy).toBeNull();
  });

  it('[ac:ac-usuniecie-watku-wolajacego-nie-usuwa] deleting the calling thread does not delete the delegated thread of the same project', () => {
    const caller = chat.createThread('caller').id;
    const delegated = chat.createThread('delegated', { delegatedBy: `ws/proj/${caller}` }).id;
    chat.addMessage(delegated, 'user', 'work');
    chat.deleteThread(caller);
    expect(exists(db, caller)).toBe(false);
    expect(exists(db, delegated)).toBe(true);
    expect(delegatedByOf(db, delegated)).toBe(`ws/proj/${caller}`);
  });

  it('[ac:ac-skasowanie-watku-workflow-usuwa-jego] [ac:ac-wiersz-chat-thread-z-niepustym-parent] deleting a workflow thread sweeps its workflow sub-threads, each of which carries a step pin', () => {
    const wf = chat.createThread('run', { threadKind: 'workflow', workflowRunPin: RUN_PIN }).id;
    const sub = chat.createThread('builder', { contextType: 'chat', parentThreadId: wf, workflowStepPin: STEP_PIN }).id;
    expect(chat.getWorkflowStepPin(sub)).toEqual(STEP_PIN);
    expect(() => chat.createThread('orphan', { contextType: 'chat', parentThreadId: wf })).toThrow(/workflow_step_pin/);
    chat.deleteThread(wf);
    expect(exists(db, wf)).toBe(false);
    expect(exists(db, sub)).toBe(false);
  });

  it('[section:tr4nchld] [section:exchr4q9] a thread delegated from a workflow sub-thread is an ordinary delegated thread: no parent, delegated_by naming the sub-thread, no cascade', () => {
    const wf = chat.createThread('run', { threadKind: 'workflow', workflowRunPin: RUN_PIN }).id;
    const sub = chat.createThread('builder', { contextType: 'chat', parentThreadId: wf, workflowStepPin: STEP_PIN }).id;
    const delegated = chat.createThread('delegated', { delegatedBy: `ws/proj/${sub}` });
    expect(delegated.parentThreadId).toBeNull();
    expect(chat.getThreadMeta(delegated.id)).toMatchObject({ parentThreadId: null, delegatedBy: `ws/proj/${sub}`, kind: 'agent' });
    expect(chat.getWorkflowStepPin(delegated.id)).toBeNull();
    chat.deleteThread(wf);
    expect(exists(db, sub)).toBe(false);
    expect(exists(db, delegated.id)).toBe(true);
  });

  it('[section:0n2vkgtm] [section:sf7rtxwi] the step pin keeps the node\'s enableTransagent: false, and only that value', () => {
    const wf = chat.createThread('run', { threadKind: 'workflow', workflowRunPin: RUN_PIN }).id;
    const off = chat.createThread('a', { contextType: 'chat', parentThreadId: wf, workflowStepPin: { ...STEP_PIN, enableTransagent: false } }).id;
    expect(chat.getWorkflowStepPin(off)).toEqual({ ...STEP_PIN, enableTransagent: false });
    const on = chat.createThread('b', { contextType: 'chat', parentThreadId: wf, workflowStepPin: { ...STEP_PIN, path: 'b' } }).id;
    expect(chat.getWorkflowStepPin(on)).toEqual({ ...STEP_PIN, path: 'b' });
    expect(chat.getWorkflowStepPin(on)).not.toHaveProperty('enableTransagent');
  });
});

describe('openThreadAndRunTurn with a delegation marker (M05 nue74ncb)', () => {
  let dir: string;
  let db: Database.Database;
  let chat: ChatService;
  const calls: AgentTurnInput[] = [];

  const deps = (): AgentTurnDeps =>
    ({
      chatService: chat,
      agentCredentialService: { getDecrypted: async () => null },
      activeAdapters: new Map(),
      pendingInputs: new Map(),
      cwd: dir,
      roots: [],
      capabilities: new Set(['sources', 'commands', 'briefs']),
      contextTypes: ['codebase_chat', 'code_reader', 'brief_implementation'],
    }) as unknown as AgentTurnDeps;

  const ok: ServerTurnRunner = async (_deps, input) => {
    calls.push(input);
    return { threadId: input.thread.id, answer: 'done', messages: [] };
  };

  beforeEach(() => {
    calls.length = 0;
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-delegated-')));
    db = freshDb();
    chat = new ChatService(db);
  });
  afterEach(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('[ac:ac-funkcja-otworz-watek-i-uruchom-ture-w] the marker is written to delegated_by of the founded thread, a top-level thread', async () => {
    const result = await openThreadAndRunTurn(
      deps(),
      // `codebase_chat` opens a new thread (`domyślny`); `code_reader` is a consultation value only (2.2.18).
      { thread: { contextType: 'codebase_chat', delegatedBy: MARKER }, prompt: 'do the work', disableBackgroundTasks: true },
      ok,
    );
    expect(result.outcome).toEqual({ status: 'completed' });
    expect(delegatedByOf(db, result.threadId)).toBe(MARKER);
    expect(chat.getThreadMeta(result.threadId)).toMatchObject({ parentThreadId: null, delegatedBy: MARKER, kind: 'agent' });
    expect(calls[0]!.disableBackgroundTasks).toBe(true);
    // A continuation runs in the same row and leaves the marker as it was.
    await openThreadAndRunTurn(deps(), { thread: { threadId: result.threadId }, prompt: 'more' }, ok);
    expect(delegatedByOf(db, result.threadId)).toBe(MARKER);
    expect(rowCount(db)).toBe(1);
  });

  it('[ac:ac-funkcja-otworz-watek-i-uruchom-ture-z] a marker with a parent or with a step pin ends the call with an error and founds no row', async () => {
    const wf = chat.createThread('run', { threadKind: 'workflow', workflowRunPin: RUN_PIN }).id;
    const before = rowCount(db);
    await expect(
      openThreadAndRunTurn(
        deps(),
        { thread: { contextType: 'code_reader', delegatedBy: MARKER, parentThreadId: wf, workflowStepPin: STEP_PIN }, prompt: 'x' },
        ok,
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(
      openThreadAndRunTurn(deps(), { thread: { contextType: 'code_reader', delegatedBy: MARKER, workflowStepPin: STEP_PIN }, prompt: 'x' }, ok),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(rowCount(db)).toBe(before);
    expect(calls).toHaveLength(0);
  });
});

describe('migration of the old delegations onto the marker (076, M05 woc2expg)', () => {
  const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations');
  const VERSION = '076_chat_thread_delegated_by';

  /** A legacy install just before 076: the chain replayed up to 075, each file followed by its code step, and recorded. */
  function dbBefore076(): Database.Database {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = OFF');
    db.exec(`CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
    const record = db.prepare('INSERT INTO schema_migrations (version) VALUES (?)');
    for (const file of fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql') && f !== '000_baseline.sql' && f < '076')
      .sort()) {
      const version = file.replace(/\.sql$/, '');
      db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf-8'));
      CODE_MIGRATIONS[version]?.(db);
      record.run(version);
    }
    db.pragma('foreign_keys = ON');
    return db;
  }

  function seed(db: Database.Database): void {
    db.prepare(`INSERT INTO chat_thread (id, title, context_type, plan_path) VALUES ('caller', 'caller', 'chat', NULL)`).run();
    db.prepare(
      `INSERT INTO chat_thread (id, title, context_type, plan_path, plan_mode, parent_thread_id, spawned_by_tool_use_id)
       VALUES ('banka', 'old delegation', 'chat', 'p.md', 1, 'caller', 'tu_1')`,
    ).run();
    db.prepare(
      `INSERT INTO chat_thread (id, context_type, thread_kind, workflow_run_pin) VALUES ('wf', NULL, 'workflow', '{"runPath":"r.json","workflow":"w","input":null}')`,
    ).run();
    db.prepare(
      `INSERT INTO chat_thread (id, context_type, parent_thread_id, workflow_step_pin) VALUES ('sub', 'chat', 'wf', '{"runPath":"r.json","node":"b","path":"b"}')`,
    ).run();
  }

  it('exists as the numbered migration after 075', () => {
    const chain = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql') && f !== '000_baseline.sql').sort();
    const at = chain.indexOf(`${VERSION}.sql`);
    expect(at).toBeGreaterThan(0);
    expect(chain[at - 1]).toBe('075_chat_thread_ask_to_pages_reader.sql');
  });

  it('[ac:ac-po-migracji-dawna-banka-ma-delegated] [ac:ac-po-migracji-dawna-banka-ma-parent-thr] [section:woc2expg] an old delegation gets the marker of its former parent, loses parent and tool-use id, and keeps every other column', () => {
    const db = dbBefore076();
    seed(db);
    const before = db.prepare(`SELECT * FROM chat_thread WHERE id = 'banka'`).get() as Record<string, unknown>;
    const subBefore = db.prepare(`SELECT * FROM chat_thread WHERE id = 'sub'`).get() as Record<string, unknown>;

    // M05 (`h7z5ejrq`): 077 (origin and the delivery journal) follows.
    expect(runMigrations(db, { workspace: 'ws', project: 'proj' })).toEqual([
      VERSION,
      '077_chat_dispatch_event',
      '078_chat_thread_delegated_by_repair',
      '079_chat_thread_listed_at_index_agent_only',
      '080_workflow_run_queue_payload',
    ]);

    const after = db.prepare(`SELECT * FROM chat_thread WHERE id = 'banka'`).get() as Record<string, unknown>;
    expect(after).toEqual({ ...before, delegated_by: 'ws/proj/caller', parent_thread_id: null, spawned_by_tool_use_id: null });
    // A workflow sub-thread is not touched.
    expect(db.prepare(`SELECT * FROM chat_thread WHERE id = 'sub'`).get()).toEqual({ ...subBefore, delegated_by: null });
    expect(db.prepare(`SELECT COUNT(*) AS n FROM chat_thread WHERE spawned_by_tool_use_id IS NOT NULL`).get()).toEqual({ n: 0 });
    // Every row with a parent is a workflow sub-thread; the old delegation stands on the list.
    expect(db.prepare(`SELECT COUNT(*) AS n FROM chat_thread WHERE parent_thread_id IS NOT NULL AND workflow_step_pin IS NULL`).get()).toEqual({ n: 0 });
    const chat = new ChatService(db);
    expect(chat.listThreads(100, 0).map((r) => r.id)).toContain('banka');
    // Deleting the former parent no longer deletes the delegated thread.
    chat.deleteThread('caller');
    expect(exists(db, 'banka')).toBe(true);
    db.close();
  });

  it('a database with old delegations migrated without its workspace and project is refused and stays before 076', () => {
    const db = dbBefore076();
    seed(db);
    expect(() => runMigrations(db)).toThrow(/076/);
    const versions = (db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: string }>).map((r) => r.version);
    expect(versions).not.toContain(VERSION);
    db.close();
  });

  it('a fresh database has the column and records 076 as applied', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    const versions = (db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: string }>).map((r) => r.version);
    expect(versions).toContain(VERSION);
    const columns = (db.prepare('PRAGMA table_info(chat_thread)').all() as Array<{ name: string }>).map((c) => c.name);
    expect(columns).toContain('delegated_by');
    db.close();
  });
});
