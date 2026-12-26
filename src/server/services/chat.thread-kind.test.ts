import { beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../db/migrate.js';
import { ChatService, assertThreadKindInvariants, type ThreadKindFields } from './chat.js';
import { DomainError } from './tags.js';

/**
 * M05 (`2wvhusb1`, database-table `chat-thread`) — the application-side
 * invariants of a thread's kind (no SQL CHECK, L1). M05 (`4paokjdg`): the only
 * child thread is a workflow sub-thread (`workflow_step_pin`, parent of kind
 * `workflow`); `spawned_by_tool_use_id` is retired and refused on every row.
 */

const RUN_PIN = { runPath: 'runs/r1.json', workflow: 'plan-execution', input: { plan: 'p.md' } };

function fields(over: Partial<ThreadKindFields> = {}): ThreadKindFields {
  return {
    threadKind: 'agent',
    contextType: 'chat',
    briefPath: null,
    patchPath: null,
    planPath: null,
    planMode: false,
    consultation: false,
    parentThreadId: null,
    spawnedByToolUseId: null,
    workflowStepPin: null,
    workflowRunPin: null,
    ...over,
  };
}

const WORKFLOW = fields({ threadKind: 'workflow', contextType: null, workflowRunPin: RUN_PIN });

describe('assertThreadKindInvariants (M05)', () => {
  it('[ac:ac-wiersz-chat-thread-ma-context-type-ro] context_type is NULL if and only if thread_kind is workflow', () => {
    expect(() => assertThreadKindInvariants(fields(), null)).not.toThrow();
    expect(() => assertThreadKindInvariants(WORKFLOW, null)).not.toThrow();
    expect(() => assertThreadKindInvariants(fields({ contextType: null }), null)).toThrow(/context_type/);
    expect(() => assertThreadKindInvariants({ ...WORKFLOW, contextType: 'chat' }, null)).toThrow(/context_type/);
  });

  it('[entity:chat-thread] workflow_run_pin is set if and only if thread_kind is workflow', () => {
    expect(() => assertThreadKindInvariants({ ...WORKFLOW, workflowRunPin: null }, null)).toThrow(/workflow_run_pin/);
    expect(() => assertThreadKindInvariants(fields({ workflowRunPin: RUN_PIN }), null)).toThrow(/workflow_run_pin/);
  });

  it('[ac:ac-watek-rodzaju-workflow-ma-parent-thre] a workflow thread has no parent', () => {
    expect(() => assertThreadKindInvariants({ ...WORKFLOW, parentThreadId: 'p' }, 'agent')).toThrow(/parent_thread_id/);
  });

  it('[ac:ac-watek-rodzaju-workflow-ma-plan-path-b] a workflow thread has no plan_path, brief_path or patch_path', () => {
    for (const over of [{ planPath: 'p.md' }, { briefPath: 'b.md' }, { patchPath: 'x.md' }]) {
      expect(() => assertThreadKindInvariants({ ...WORKFLOW, ...over }, null)).toThrow(/plan_path, brief_path or patch_path/);
    }
  });

  it('[entity:chat-thread] a workflow thread has plan mode off, no consultation and no agent marker', () => {
    expect(() => assertThreadKindInvariants({ ...WORKFLOW, planMode: true }, null)).toThrow(/plan_mode/);
    expect(() => assertThreadKindInvariants({ ...WORKFLOW, consultation: true }, null)).toThrow(/consultation/);
    expect(() =>
      assertThreadKindInvariants({ ...WORKFLOW, workflowStepPin: { runPath: 'r.json', node: 'builder', path: 'builder' } }, null),
    ).toThrow(DomainError);
  });

  it('[ac:ac-wiersz-chat-thread-z-niepustym-parent] a child row carries workflow_step_pin', () => {
    const step = { runPath: 'r.json', node: 'builder', path: 'builder' };
    expect(() => assertThreadKindInvariants(fields({ parentThreadId: 'p', workflowStepPin: step }), 'workflow')).not.toThrow();
    expect(() => assertThreadKindInvariants(fields({ parentThreadId: 'p' }), 'workflow')).toThrow(/workflow_step_pin/);
    expect(() => assertThreadKindInvariants(fields({ parentThreadId: 'p' }), 'agent')).toThrow(/workflow_step_pin/);
  });

  it('[section:4paokjdg] [ac:ac-zapis-wiersza-watku-z-niepustym-spawn] spawned_by_tool_use_id is refused on every row, with or without a parent, of any kind', () => {
    const step = { runPath: 'r.json', node: 'builder', path: 'builder' };
    expect(() => assertThreadKindInvariants(fields({ spawnedByToolUseId: 'tu' }), null)).toThrow(/spawned_by_tool_use_id/);
    expect(() => assertThreadKindInvariants({ ...WORKFLOW, spawnedByToolUseId: 'tu' }, null)).toThrow(/spawned_by_tool_use_id/);
    expect(() => assertThreadKindInvariants(fields({ spawnedByToolUseId: 'tu', delegatedBy: 'ws/proj/caller' }), null)).toThrow(
      /spawned_by_tool_use_id/,
    );
    expect(() => assertThreadKindInvariants(fields({ parentThreadId: 'p', spawnedByToolUseId: 'tu' }), 'agent')).toThrow(
      /spawned_by_tool_use_id/,
    );
    expect(() =>
      assertThreadKindInvariants(fields({ parentThreadId: 'p', spawnedByToolUseId: 'tu', workflowStepPin: step }), 'workflow'),
    ).toThrow(/spawned_by_tool_use_id/);
  });

  it('[ac:ac-rodzicem-podwatku-workflow-wiersza-z] the parent of a workflow sub-thread exists and is a workflow thread', () => {
    const step = { runPath: 'r.json', node: 'builder', path: 'builder' };
    expect(() => assertThreadKindInvariants(fields({ parentThreadId: 'p', workflowStepPin: step }), 'agent')).toThrow(
      /sub-thread/,
    );
    expect(() => assertThreadKindInvariants(fields({ parentThreadId: 'p', workflowStepPin: step }), null)).toThrow(
      /no existing thread/,
    );
  });

  it('[ac:ac-wiersz-chat-thread-z-niepustym-delega] a delegated row has no parent, no spawned_by_tool_use_id and no step pin', () => {
    const step = { runPath: 'r.json', node: 'builder', path: 'builder' };
    const delegatedBy = 'ws/proj/caller';
    expect(() => assertThreadKindInvariants(fields({ delegatedBy }), null)).not.toThrow();
    expect(() => assertThreadKindInvariants(fields({ delegatedBy, parentThreadId: 'p', workflowStepPin: step }), 'workflow')).toThrow(
      /delegated/,
    );
    expect(() => assertThreadKindInvariants(fields({ delegatedBy, spawnedByToolUseId: 'tu' }), null)).toThrow(/delegated/);
    expect(() => assertThreadKindInvariants(fields({ delegatedBy, workflowStepPin: step }), null)).toThrow(/delegated/);
  });

  it('[entity:chat-thread] an unknown thread kind is refused', () => {
    expect(() => assertThreadKindInvariants(fields({ threadKind: 'other' as never }), null)).toThrow(/thread_kind/);
  });
});

describe('ChatService.createThread — thread kinds (M05)', () => {
  let db: Database.Database;
  let chat: ChatService;
  const count = () => (db.prepare('SELECT COUNT(*) AS n FROM chat_thread').get() as { n: number }).n;
  const raw = (id: string) =>
    db
      .prepare(`SELECT thread_kind, context_type, parent_thread_id, plan_path, workflow_run_pin FROM chat_thread WHERE id = ?`)
      .get(id) as {
      thread_kind: string;
      context_type: string | null;
      parent_thread_id: string | null;
      plan_path: string | null;
      workflow_run_pin: string | null;
    };

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    chat = new ChatService(db);
  });

  it('[ac:ac-wiersz-chat-thread-ma-context-type-ro] an agent thread always gets a context type; a workflow thread stores NULL', () => {
    const agent = chat.createThread('a');
    const wf = chat.createThread('run', { threadKind: 'workflow', workflowRunPin: RUN_PIN });
    expect(raw(agent.id)).toMatchObject({ thread_kind: 'agent', workflow_run_pin: null });
    expect(raw(agent.id).context_type).not.toBeNull();
    expect(raw(wf.id)).toMatchObject({ thread_kind: 'workflow', context_type: null, parent_thread_id: null, plan_path: null });
    expect(JSON.parse(raw(wf.id).workflow_run_pin!)).toEqual(RUN_PIN);
    expect(chat.getThreadKind(agent.id)).toBe('agent');
    expect(chat.getThreadKind(wf.id)).toBe('workflow');
    expect(chat.getThreadKind('missing')).toBeNull();
    expect(chat.getWorkflowRunPin(wf.id)).toEqual(RUN_PIN);
    expect(chat.getWorkflowRunPin(agent.id)).toBeNull();
  });

  it('[ac:ac-wiersz-chat-thread-ma-context-type-ro] a workflow thread with a context type, or without its run pin, is refused and leaves no row', () => {
    expect(() => chat.createThread(null, { threadKind: 'workflow', contextType: 'chat', workflowRunPin: RUN_PIN })).toThrow(
      /context_type/,
    );
    expect(() => chat.createThread(null, { threadKind: 'workflow' })).toThrow(/workflow_run_pin/);
    expect(() => chat.createThread(null, { workflowRunPin: RUN_PIN })).toThrow(/workflow_run_pin/);
    expect(() =>
      chat.createThread(null, { threadKind: 'workflow', workflowRunPin: { runPath: '', workflow: 'w', input: null } }),
    ).toThrow(/workflow_run_pin/);
    expect(count()).toBe(0);
  });

  it('[ac:ac-watek-rodzaju-workflow-ma-parent-thre] a workflow thread with a parent is refused', () => {
    const parent = chat.createThread('p');
    expect(() =>
      chat.createThread(null, {
        threadKind: 'workflow',
        workflowRunPin: RUN_PIN,
        parentThreadId: parent.id,
        workflowStepPin: { runPath: 'r.json', node: 'builder', path: 'builder' },
      }),
    ).toThrow(DomainError);
    expect(count()).toBe(1);
  });

  it('[ac:ac-watek-rodzaju-workflow-ma-plan-path-b] a workflow thread with an artifact path is refused', () => {
    for (const over of [{ planPath: 'p.md' }, { briefPath: 'b.md' }, { patchPath: 'x.md' }]) {
      expect(() => chat.createThread(null, { threadKind: 'workflow', workflowRunPin: RUN_PIN, ...over })).toThrow(
        /plan_path, brief_path or patch_path/,
      );
    }
    expect(count()).toBe(0);
  });

  it('[entity:chat-thread] at most one workflow thread per run (unique index on runPath)', () => {
    chat.createThread('run', { threadKind: 'workflow', workflowRunPin: RUN_PIN });
    expect(() =>
      chat.createThread('run again', { threadKind: 'workflow', workflowRunPin: { ...RUN_PIN, workflow: 'other' } }),
    ).toThrow();
    expect(count()).toBe(1);
  });

  it('[ac:ac-wiersz-chat-thread-z-niepustym-parent] [ac:ac-rodzicem-podwatku-workflow-wiersza-z] a workflow sub-thread is founded under a workflow thread with its step pin and no tool-use id', () => {
    const wf = chat.createThread('run', { threadKind: 'workflow', workflowRunPin: RUN_PIN });
    const sub = chat.createThread('builder', {
      contextType: 'chat',
      parentThreadId: wf.id,
      workflowStepPin: { runPath: RUN_PIN.runPath, node: 'builder', path: 'builder' },
    });
    const row = db
      .prepare(`SELECT parent_thread_id, spawned_by_tool_use_id, workflow_step_pin FROM chat_thread WHERE id = ?`)
      .get(sub.id) as { parent_thread_id: string | null; spawned_by_tool_use_id: string | null; workflow_step_pin: string | null };
    expect(row.parent_thread_id).toBe(wf.id);
    expect(row.spawned_by_tool_use_id).toBeNull();
    expect(row.workflow_step_pin).not.toBeNull();
  });

  it('[ac:ac-wiersz-chat-thread-z-niepustym-parent] a child without workflow_step_pin is refused and leaves no row', () => {
    const agentParent = chat.createThread('caller');
    const wf = chat.createThread('run', { threadKind: 'workflow', workflowRunPin: RUN_PIN });
    expect(() => chat.createThread(null, { parentThreadId: agentParent.id })).toThrow(/workflow_step_pin/);
    expect(() => chat.createThread(null, { parentThreadId: wf.id })).toThrow(/workflow_step_pin/);
    expect(count()).toBe(2);
  });

  it('[section:4paokjdg] [ac:ac-zapis-wiersza-watku-z-niepustym-spawn] createThread never writes spawned_by_tool_use_id', () => {
    // createThread no longer takes the retired option (its refusal on the row is
    // covered by the assertThreadKindInvariants suite above). Whatever extra key a
    // caller smuggles in, the column stays NULL.
    const top = chat.createThread('top', { spawnedByToolUseId: 'tu' } as never);
    expect(
      (db.prepare(`SELECT spawned_by_tool_use_id AS v FROM chat_thread WHERE id = ?`).get(top.id) as { v: string | null }).v,
    ).toBeNull();
    expect(count()).toBe(1);
  });

  it('[ac:ac-rodzicem-podwatku-workflow-wiersza-z] a sub-thread whose parent does not exist is refused and leaves no row', () => {
    expect(() =>
      chat.createThread(null, { parentThreadId: 'missing', workflowStepPin: { runPath: 'r.json', node: 'builder', path: 'builder' } }),
    ).toThrow(/no existing thread/);
    expect(count()).toBe(0);
  });

  it('[ac:ac-rodzicem-podwatku-workflow-wiersza-z] a sub-thread under a non-workflow parent is refused and leaves no row', () => {
    const agentParent = chat.createThread('caller');
    chat.createThread('run', { threadKind: 'workflow', workflowRunPin: RUN_PIN });
    expect(() =>
      chat.createThread(null, { parentThreadId: agentParent.id, workflowStepPin: { runPath: 'r.json', node: 'builder', path: 'builder' } }),
    ).toThrow(/sub-thread/);
    expect(count()).toBe(2);
  });

  it('[ac:ac-zalozenie-watku-z-rodzicem-ktory-nie] a thread whose parent is not an existing workflow thread is refused and leaves no row', () => {
    const step = { runPath: RUN_PIN.runPath, node: 'builder', path: 'builder' };
    const chatParent = chat.createThread('caller', { contextType: 'chat' });
    const wf = chat.createThread('run', { threadKind: 'workflow', workflowRunPin: RUN_PIN });
    const sub = chat.createThread('builder', { contextType: 'chat', parentThreadId: wf.id, workflowStepPin: step });
    const before = count();
    expect(before).toBe(3);
    // A missing parent id.
    expect(() => chat.createThread(null, { parentThreadId: 'missing', workflowStepPin: step })).toThrow(DomainError);
    expect(() => chat.createThread(null, { parentThreadId: 'missing' })).toThrow(DomainError);
    // A non-workflow parent: a chat thread, and a workflow sub-thread (itself of kind agent).
    for (const parentThreadId of [chatParent.id, sub.id]) {
      expect(() => chat.createThread(null, { contextType: 'chat', parentThreadId, workflowStepPin: step })).toThrow(DomainError);
      expect(() => chat.createThread(null, { contextType: 'chat', parentThreadId })).toThrow(DomainError);
    }
    expect(count()).toBe(before);
    expect(
      (db.prepare('SELECT COUNT(*) AS n FROM chat_thread WHERE parent_thread_id IS NOT NULL').get() as { n: number }).n,
    ).toBe(1);
  });
});
