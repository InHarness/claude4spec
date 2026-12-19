import { beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../db/migrate.js';
import { ChatService, topLevelThreads } from './chat.js';
import { DomainError } from './tags.js';
import { CONTEXT_TYPE_ROWS, rowOfValue } from './context-types/registry.js';

/**
 * M05 (`vxt6l2bs`, "Wątki-dzieci poza listami") — a child thread of either kind,
 * a transagent banka and a workflow sub-thread, is off every list and counter
 * of threads; a workflow thread is top-level, but the main thread list
 * (`GET /api/threads`) carries only conversations, so it is not there. `DELETE` of a thread of either kind cascades to its
 * messages and its children of both kinds. M44 (`3f5ej79s`): a workflow
 * thread has no registry value — the kind is checked before the registry.
 */

const RUN_PIN = { runPath: 'runs/r1.json', workflow: 'plan-execution', input: { plan: 'p.md' } };
const STEP_PIN = { runPath: RUN_PIN.runPath, node: 'builder', path: 'builder' };

describe('top-level threads of both kinds (M05)', () => {
  let db: Database.Database;
  let chat: ChatService;
  let agent: string;
  let wf: string;
  let banka: string;
  let sub: string;

  const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id).sort();
  const exists = (id: string) => !!db.prepare('SELECT 1 FROM chat_thread WHERE id = ?').get(id);
  const messageRows = (id: string) =>
    (db.prepare('SELECT COUNT(*) AS n FROM chat_message WHERE thread_id = ?').get(id) as { n: number }).n;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    chat = new ChatService(db);
    agent = chat.createThread('conversation', { planPath: 'p.md' }).id;
    wf = chat.createThread('run', { threadKind: 'workflow', workflowRunPin: RUN_PIN }).id;
    // A banka of the conversation, bound to the same plan.
    banka = chat.createThread('banka', { parentThreadId: agent, spawnedByToolUseId: 'tu_1', planPath: 'p.md' }).id;
    // A workflow sub-thread executing the same plan.
    sub = chat.createThread('builder', {
      contextType: 'chat',
      parentThreadId: wf,
      workflowStepPin: STEP_PIN,
      planPath: 'p.md',
    }).id;
  });

  it('[entity:chat-thread] a workflow thread has no registry value: NULL is no key of the registry, which gains no row for it', () => {
    expect(chat.getThreadMeta(wf)?.kind).toBe('workflow');
    expect(rowOfValue(null)).toBeUndefined();
    expect(CONTEXT_TYPE_ROWS.every((r) => typeof r.value === 'string' && r.value !== '')).toBe(true);
    expect(rowOfValue('chat')?.value).toBe('chat');
  });

  it('[entity:chat-thread] the condition lives in one helper', () => {
    expect(topLevelThreads()).toBe('parent_thread_id IS NULL');
    expect(topLevelThreads('t')).toBe('t.parent_thread_id IS NULL');
  });

  it('[section:vxt6l2bs] [entity:chat-thread-meta] listThreads carries only top-level agent threads: no workflow thread, every row of kind agent; a delegated thread stays', () => {
    const delegated = chat.createThread('delegated', { contextType: 'chat', delegatedBy: `ws/proj/${agent}` }).id;
    const rows = chat.listThreads(100, 0);
    expect(ids(rows)).toEqual([agent, delegated].sort());
    expect(rows.map((r) => r.id)).not.toContain(wf);
    for (const r of rows) expect(r).toMatchObject({ kind: 'agent', parentThreadId: null });
    expect(rows.find((r) => r.id === delegated)).toMatchObject({ delegatedBy: `ws/proj/${agent}` });
  });

  it('[section:vxt6l2bs] a settled workflow thread still stays off listThreads', () => {
    chat.markThreadSettled(wf);
    expect(chat.listThreads(100, 0).map((r) => r.id)).not.toContain(wf);
  });

  it('[ac:ac-podwatek-workflow-nie-pojawia-sie-w-g] listThreads carries no workflow sub-thread and no banka', () => {
    const listed = chat.listThreads(100, 0).map((r) => r.id);
    expect(listed).not.toContain(sub);
    expect(listed).not.toContain(banka);
    for (const r of chat.listThreads(100, 0)) expect(r.parentThreadId).toBeNull();
  });

  it('no child of either kind reaches a plan count, the last or the oldest thread of a plan, or the plan listing', () => {
    expect(chat.threadCountForPlan('p.md')).toBe(1);
    expect(chat.findLastThreadIdForPlan('p.md')).toBe(agent);
    expect(chat.findOldestThreadIdForPlan('p.md')).toBe(agent);
    expect(chat.listThreadsByArtifact({ threadColumn: 'plan_path', path: 'p.md' }).map((r) => r.id)).toEqual([agent]);
  });

  it('a plan carried only by children has no last thread and a zero count', () => {
    chat.deleteThread(agent);
    chat.createThread('builder 2', {
      contextType: 'chat',
      parentThreadId: wf,
      workflowStepPin: { ...STEP_PIN, node: 'verifier', path: 'verifier' },
      planPath: 'only-children.md',
    });
    expect(chat.threadCountForPlan('only-children.md')).toBe(0);
    expect(chat.findLastThreadIdForPlan('only-children.md')).toBeNull();
    expect(chat.listThreadsByArtifact({ threadColumn: 'plan_path', path: 'only-children.md' })).toEqual([]);
  });

  it('brief and patch counters and listings skip children of both kinds', () => {
    const brief = chat.createThread('brief', { contextType: 'codebase_chat', briefPath: 'v1.md' }).id;
    chat.createThread('brief banka', { contextType: 'codebase_chat', briefPath: 'v1.md', parentThreadId: agent, spawnedByToolUseId: 'tu_2' });
    chat.createThread('brief step', {
      contextType: 'codebase_chat',
      briefPath: 'v1.md',
      parentThreadId: wf,
      workflowStepPin: { ...STEP_PIN, node: 'brief', path: 'brief' },
    });
    const patch = chat.createThread('patch', { contextType: 'patch', patchPath: 'x.md' }).id;
    chat.createThread('patch step', {
      contextType: 'patch',
      patchPath: 'x.md',
      parentThreadId: wf,
      workflowStepPin: { ...STEP_PIN, node: 'patch', path: 'patch' },
    });
    expect(chat.threadCountForBrief('v1.md')).toBe(1);
    expect(chat.listThreadsByArtifact({ threadColumn: 'brief_path', path: 'v1.md' }).map((r) => r.id)).toEqual([brief]);
    expect(chat.threadCountForPatch('x.md')).toBe(1);
    expect(chat.listThreadsByArtifact({ threadColumn: 'patch_path', path: 'x.md' }).map((r) => r.id)).toEqual([patch]);
  });

  it('[entity:delete-api-threads-id] deleting a workflow thread sweeps its sub-threads and their messages', () => {
    chat.addMessage(sub, 'user', 'step prompt');
    expect(messageRows(sub)).toBe(1);
    expect(chat.deleteThread(wf)).toEqual({ deleted: true });
    expect(exists(wf)).toBe(false);
    expect(exists(sub)).toBe(false);
    expect(messageRows(sub)).toBe(0);
    // The conversation and its banka are untouched.
    expect(exists(agent)).toBe(true);
    expect(exists(banka)).toBe(true);
  });

  it('[entity:delete-api-threads-id] deleting an agent thread sweeps its bankas and their messages', () => {
    chat.addMessage(banka, 'user', 'child prompt');
    chat.deleteThread(agent);
    expect(exists(agent)).toBe(false);
    expect(exists(banka)).toBe(false);
    expect(messageRows(banka)).toBe(0);
    expect(exists(wf)).toBe(true);
    expect(exists(sub)).toBe(true);
  });

  it('[entity:delete-api-threads-id] deleting a child thread removes only that row; an unknown id is NOT_FOUND', () => {
    chat.deleteThread(sub);
    expect(exists(sub)).toBe(false);
    expect(exists(wf)).toBe(true);
    expect(() => chat.deleteThread('missing')).toThrow(DomainError);
  });

  it('[ac:ac-patch-api-threads-id-z-polem-planmode] plan mode does not exist in a workflow thread — either value is refused and nothing is written', () => {
    for (const planMode of [true, false]) {
      try {
        chat.updateThreadSettings(wf, { planMode });
        expect.unreachable('updateThreadSettings must refuse a workflow thread');
      } catch (err) {
        expect(err).toBeInstanceOf(DomainError);
        expect((err as DomainError).code).toBe('PLAN_MODE_UNAVAILABLE');
      }
    }
    expect((db.prepare('SELECT plan_mode FROM chat_thread WHERE id = ?').get(wf) as { plan_mode: number }).plan_mode).toBe(0);
    // An agent thread keeps its flag.
    expect(chat.updateThreadSettings(agent, { planMode: true }).planMode).toBe(true);
  });
});
