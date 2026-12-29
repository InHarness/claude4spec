import { describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { runMigrations } from '../db/migrate.js';
import { runWorkspaceMigrations } from '../db/workspace-migrations.js';
import { WORKFLOW_RUN_DEFERRED, WorkflowRunQueue } from './run-queue.js';

/**
 * 2.2.43 — M66 "Kolejka startów" (`be15nmos`, `hh5isgym`; DB `666gobpq`): the
 * start-queue store over an in-memory workspace DB and in-memory slot DBs.
 */

const REPO_A = path.join(os.tmpdir(), 'c4s-run-queue-test', 'repo-a');
const REPO_B = path.join(os.tmpdir(), 'c4s-run-queue-test', 'repo-b');

interface Harness {
  queue: WorkflowRunQueue;
  ws: Database.Database;
  slots: Map<string, Database.Database>;
  /** The order of writes across the two databases. */
  writes: string[];
}

function harness(roots: Record<string, string | null>): Harness {
  const ws = new Database(':memory:');
  runWorkspaceMigrations(ws);
  const slots = new Map<string, Database.Database>();
  const writes: string[] = [];
  const slot = (projectId: string): Database.Database => {
    let d = slots.get(projectId);
    if (!d) {
      d = new Database(':memory:');
      d.pragma('foreign_keys = ON');
      runMigrations(d);
      slots.set(projectId, d);
    }
    return d;
  };
  const trace = (d: Database.Database, label: string): Database.Database =>
    new Proxy(d, {
      get(target, prop, receiver) {
        if (prop === 'prepare') {
          return (sql: string) => {
            const stmt = target.prepare(sql);
            const m = /^\s*(INSERT INTO|DELETE FROM|UPDATE)\s+(\w+)/i.exec(sql);
            if (!m) return stmt;
            const run = stmt.run.bind(stmt);
            return new Proxy(stmt, {
              get(s, p, r) {
                if (p === 'run')
                  return (...args: unknown[]) => {
                    writes.push(`${label}:${m[1]!.split(' ')[0]!.toLowerCase()}:${m[2]}`);
                    return run(...(args as []));
                  };
                const v = Reflect.get(s, p, r) as unknown;
                return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(s) : v;
              },
            });
          };
        }
        const v = Reflect.get(target, prop, receiver) as unknown;
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
  let clock = Date.parse('2026-12-01T00:00:00Z');
  const queue = new WorkflowRunQueue({
    workspaceDb: () => trace(ws, 'ws'),
    projectDb: (id) => trace(slot(id), id),
    repoRootOf: (id) => (id in roots ? roots[id]! : null),
    now: () => new Date((clock += 1000)),
  });
  return { queue, ws, slots, writes };
}

const start = (runProjectId: string, runId: string) => ({
  runProjectId,
  runId,
  kind: 'start' as const,
  workflowProjectId: 'wf',
  payload: { input: { artifact: 'briefs/b.md' }, settings: { mode: 'x' }, createdBy: 'user' },
});

describe('M66 start queue store (be15nmos, 666gobpq)', () => {
  it('[ac:ac-dwie-pozycje-kolejki-startow-jednego] two entries of one repository queue in admission order', () => {
    const h = harness({ code: REPO_A });
    const first = h.queue.admit(start('code', 'run-1'));
    const second = h.queue.admit(start('code', 'run-2'));
    expect(second.id).toBeGreaterThan(first.id);
    expect(h.queue.repositoryQueue(REPO_A).map((e) => e.runId)).toEqual(['run-1', 'run-2']);
    expect(h.queue.headOf(REPO_A)?.runId).toBe('run-1');
    expect(h.queue.aheadOf(first)).toBe(0);
    expect(h.queue.aheadOf(second)).toBe(1);
    // The head leaves (it started): the second becomes the head.
    h.queue.remove(first.id);
    expect(h.queue.headOf(REPO_A)?.runId).toBe('run-2');
    expect(h.queue.aheadOf(second)).toBe(0);
  });

  it('[ac:ac-pozycje-dwoch-projektow-jednego-repoz] entries of two projects of one repository share one queue; another repository has its own', () => {
    const h = harness({ spec: REPO_A, code: path.join(REPO_A, '.'), other: REPO_B });
    const a = h.queue.admit(start('spec', 'run-s'));
    const o = h.queue.admit(start('other', 'run-o'));
    const b = h.queue.admit(start('code', 'run-c'));
    expect(h.queue.repositoryQueue(REPO_A).map((e) => `${e.runProjectId}/${e.runId}`)).toEqual(['spec/run-s', 'code/run-c']);
    expect(h.queue.aheadOf(a)).toBe(0);
    expect(h.queue.aheadOf(b)).toBe(1);
    expect(h.queue.aheadOf(o)).toBe(0);
    expect(h.queue.repositoryQueue(REPO_B).map((e) => e.runId)).toEqual(['run-o']);
    // The key is derived at every read, never stored.
    const cols = (h.ws.pragma('table_info(workflow_run_queue_entry)') as Array<{ name: string }>).map((c) => c.name);
    expect(cols.some((c) => /repo|key/.test(c))).toBe(false);
  });

  it('[section:666gobpq] admission writes the payload before the entry; removal deletes the entry before the payload', () => {
    const h = harness({ code: REPO_A });
    const entry = h.queue.admit(start('code', 'run-1'));
    expect(h.writes.filter((w) => w.includes('workflow_run_queue'))).toEqual([
      'code:insert:workflow_run_queue_payload',
      'ws:insert:workflow_run_queue_entry',
    ]);
    const read = h.queue.read(entry);
    expect(read?.payload).toMatchObject({ runId: 'run-1', input: { artifact: 'briefs/b.md' }, settings: { mode: 'x' }, draft: false, createdBy: 'user' });
    expect(entry).toMatchObject({ kind: 'start', workflowProjectId: 'wf', exit: null });

    h.writes.length = 0;
    h.queue.remove(entry.id);
    expect(h.writes).toEqual(['ws:delete:workflow_run_queue_entry', 'code:delete:workflow_run_queue_payload']);
    expect(h.queue.payloadOf('code', 'run-1')).toBeNull();
    expect(h.queue.liveEntryOf('code', 'run-1')).toBeNull();
  });

  it('[section:666gobpq] an entry without a payload reads as none', () => {
    const h = harness({ code: REPO_A });
    const entry = h.queue.admit(start('code', 'run-1'));
    h.slots.get('code')!.prepare('DELETE FROM workflow_run_queue_payload').run();
    expect(h.queue.read(entry)).toBeNull();
  });

  it('[section:666gobpq] an orphaned payload is swept by the next admission in the project, not in another project', () => {
    const h = harness({ code: REPO_A, spec: REPO_A });
    h.queue.admit(start('code', 'run-1'));
    h.queue.admit(start('spec', 'run-s'));
    // A crash between payload and entry: a payload without an entry.
    h.slots.get('code')!.prepare("INSERT INTO workflow_run_queue_payload (run_id, created_by) VALUES ('orphan', 'user')").run();
    h.slots.get('spec')!.prepare("INSERT INTO workflow_run_queue_payload (run_id, created_by) VALUES ('orphan-s', 'user')").run();
    h.queue.admit(start('code', 'run-2'));
    expect(h.queue.payloadOf('code', 'orphan')).toBeNull();
    expect(h.queue.payloadOf('code', 'run-1')).not.toBeNull();
    expect(h.queue.payloadOf('spec', 'orphan-s')).not.toBeNull();
    // The dequeue's sweep.
    expect(h.queue.sweepOrphans('spec')).toEqual(['orphan-s']);
  });

  it('reads: live entry, last entry or trace, reserved ids; a second admission refuses; a new admission replaces the trace', () => {
    const h = harness({ code: REPO_A });
    const e1 = h.queue.admit(start('code', 'run-1'));
    h.queue.admit({ runProjectId: 'code', runId: 'run-2', kind: 'resume', workflowProjectId: 'wf', payload: { answer: 'yes', answeredBy: 'u', createdBy: 'agent' } });
    expect([...h.queue.reservedRunIds('code')].sort()).toEqual(['run-1', 'run-2']);
    expect(h.queue.liveEntryOf('code', 'run-2')).toMatchObject({ kind: 'resume', workflowProjectId: null });
    expect(() => h.queue.admit(start('code', 'run-1'))).toThrow(expect.objectContaining({ code: WORKFLOW_RUN_DEFERRED }));

    const trace = h.queue.markExit(e1.id, 'refused', { code: 'WORKFLOW_NOT_FOUND', message: 'gone' });
    expect(trace).toMatchObject({ exit: 'refused' });
    expect(trace?.exitedAt).not.toBeNull();
    expect(h.queue.liveEntryOf('code', 'run-1')).toBeNull();
    expect(h.queue.lastEntryOf('code', 'run-1')?.id).toBe(e1.id);
    expect(h.queue.payloadOf('code', 'run-1')).toMatchObject({ refusalCode: 'WORKFLOW_NOT_FOUND', refusalMessage: 'gone' });
    expect([...h.queue.reservedRunIds('code')]).toEqual(['run-2']);
    expect(h.queue.liveEntries().map((e) => e.runId)).toEqual(['run-2']);

    const again = h.queue.admit(start('code', 'run-1'));
    expect(h.queue.entry(e1.id)).toBeNull();
    expect(h.queue.lastEntryOf('code', 'run-1')?.id).toBe(again.id);
    expect(h.queue.payloadOf('code', 'run-1')).toMatchObject({ refusalCode: null });
    expect(h.queue.aheadOf(again)).toBe(1);
  });
});
