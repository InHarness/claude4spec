import { beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../db/migrate.js';
import { ChatService, assertThreadKindInvariants, childThreadKindOf, type ThreadKindFields } from './chat.js';
import { DomainError } from './tags.js';

/**
 * M05 (`2wvhusb1`, database-table `chat-thread`) — the application-side
 * invariants of a thread's kind (no SQL CHECK, L1) and the two kinds of child
 * thread told apart by their marker: a transagent banka
 * (`spawned_by_tool_use_id`) and a workflow sub-thread (`workflow_step_pin`).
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
    implementationPin: null,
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
      assertThreadKindInvariants({ ...WORKFLOW, workflowStepPin: { runPath: 'r.json', role: 'builder' } }, null),
    ).toThrow(DomainError);
    expect(() =>
      assertThreadKindInvariants(
        { ...WORKFLOW, implementationPin: { implementationPath: 'i.json', role: 'builder' } },
        null,
      ),
    ).toThrow(DomainError);
  });

  it('[ac:ac-wiersz-chat-thread-z-niepustym-parent] a child row carries exactly one marker', () => {
    const step = { runPath: 'r.json', role: 'builder' };
    expect(() => assertThreadKindInvariants(fields({ parentThreadId: 'p', spawnedByToolUseId: 'tu' }), 'agent')).not.toThrow();
    expect(() => assertThreadKindInvariants(fields({ parentThreadId: 'p', workflowStepPin: step }), 'workflow')).not.toThrow();
    expect(() => assertThreadKindInvariants(fields({ parentThreadId: 'p' }), 'agent')).toThrow(/exactly one/);
    expect(() =>
      assertThreadKindInvariants(fields({ parentThreadId: 'p', spawnedByToolUseId: 'tu', workflowStepPin: step }), 'agent'),
    ).toThrow(/exactly one/);
  });

  it('[entity:chat-thread] spawned_by_tool_use_id requires a parent', () => {
    expect(() => assertThreadKindInvariants(fields({ spawnedByToolUseId: 'tu' }), null)).toThrow(/parent_thread_id/);
  });

  it('[entity:chat-thread] a banka is a child of an agent thread, a workflow sub-thread a child of a workflow thread', () => {
    const step = { runPath: 'r.json', role: 'builder' };
    expect(() => assertThreadKindInvariants(fields({ parentThreadId: 'p', spawnedByToolUseId: 'tu' }), 'workflow')).toThrow(
      /banka/,
    );
    expect(() => assertThreadKindInvariants(fields({ parentThreadId: 'p', workflowStepPin: step }), 'agent')).toThrow(
      /sub-thread/,
    );
  });

  it('[entity:chat-thread] an unknown thread kind is refused', () => {
    expect(() => assertThreadKindInvariants(fields({ threadKind: 'other' as never }), null)).toThrow(/thread_kind/);
  });
});

describe('childThreadKindOf (M05)', () => {
  it('[entity:chat-thread] tells a banka from a workflow sub-thread by its marker', () => {
    expect(childThreadKindOf({ parentThreadId: null, spawnedByToolUseId: null, workflowStepPin: null })).toBeNull();
    expect(childThreadKindOf({ parentThreadId: 'p', spawnedByToolUseId: 'tu', workflowStepPin: null })).toBe('banka');
    expect(childThreadKindOf({ parentThreadId: 'p', spawnedByToolUseId: null, workflowStepPin: '{}' })).toBe(
      'workflow-subthread',
    );
    // A row breaking the one-marker rule is not guessed.
    expect(childThreadKindOf({ parentThreadId: 'p', spawnedByToolUseId: null, workflowStepPin: null })).toBeNull();
    expect(childThreadKindOf({ parentThreadId: 'p', spawnedByToolUseId: 'tu', workflowStepPin: '{}' })).toBeNull();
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
        workflowStepPin: { runPath: 'r.json', role: 'builder' },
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

  it('[ac:ac-wiersz-chat-thread-z-niepustym-parent] a banka and a workflow sub-thread each carry exactly one marker and are told apart by it', () => {
    const agentParent = chat.createThread('caller');
    const wf = chat.createThread('run', { threadKind: 'workflow', workflowRunPin: RUN_PIN });
    const banka = chat.createThread('banka', { parentThreadId: agentParent.id, spawnedByToolUseId: 'tu_1' });
    const sub = chat.createThread('builder', {
      contextType: 'chat',
      parentThreadId: wf.id,
      workflowStepPin: { runPath: RUN_PIN.runPath, role: 'builder' },
    });
    expect(chat.getChildThreadKind(banka.id)).toBe('banka');
    expect(chat.getChildThreadKind(sub.id)).toBe('workflow-subthread');
    expect(chat.getChildThreadKind(agentParent.id)).toBeNull();
    expect(chat.getChildThreadKind(wf.id)).toBeNull();
    expect(chat.getChildThreadKind('missing')).toBeNull();
    // The sub-thread is no banka of its parent.
    expect(chat.listChildThreads(wf.id)).toEqual([]);
    expect(chat.listChildThreads(agentParent.id).map((c) => c.id)).toEqual([banka.id]);
  });

  it('[ac:ac-wiersz-chat-thread-z-niepustym-parent] a child with neither or both markers is refused and leaves no row', () => {
    const parent = chat.createThread('caller');
    expect(() => chat.createThread(null, { parentThreadId: parent.id })).toThrow(/exactly one/);
    expect(() =>
      chat.createThread(null, {
        parentThreadId: parent.id,
        spawnedByToolUseId: 'tu',
        workflowStepPin: { runPath: 'r.json', role: 'builder' },
      }),
    ).toThrow(/exactly one/);
    expect(count()).toBe(1);
  });

  it('[entity:chat-thread] a banka under a workflow thread and a sub-thread under an agent thread are refused', () => {
    const agentParent = chat.createThread('caller');
    const wf = chat.createThread('run', { threadKind: 'workflow', workflowRunPin: RUN_PIN });
    expect(() => chat.createThread(null, { parentThreadId: wf.id, spawnedByToolUseId: 'tu' })).toThrow(/banka/);
    expect(() =>
      chat.createThread(null, { parentThreadId: agentParent.id, workflowStepPin: { runPath: 'r.json', role: 'builder' } }),
    ).toThrow(/sub-thread/);
    expect(count()).toBe(2);
  });
});
