import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { openDbAt } from '../db/index.js';
import { MarkdownFileStore } from '../services/pages.js';
import { systemRootId } from '../../shared/root-kinds.js';
import { backfillPlansToFilesystem } from './plan-migration.js';

/**
 * The plan cutover runs on EVERY fresh slot (the baseline still creates the
 * legacy `plan` table) and rebuilds `chat_thread` from its own column list. That
 * list must stay the baseline's `chat_thread` minus the legacy `plan_id` /
 * `last_seen_plan_version`: a column left out is gone from every new project
 * (2.1.12x: 067's `thread_kind` → `no such column: t.thread_kind`).
 */
const BASELINE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../db/migrations/000_baseline.sql');
const LEGACY = new Set(['plan_id', 'last_seen_plan_version']);

interface ColumnInfo {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}
const columns = (db: Database.Database) =>
  (db.prepare('PRAGMA table_info(chat_thread)').all() as Array<ColumnInfo & { cid: number }>)
    .map(({ cid: _cid, ...c }) => c)
    .sort((a, b) => a.name.localeCompare(b.name));
const indexes = (db: Database.Database) =>
  (db.prepare('PRAGMA index_list(chat_thread)').all() as Array<{ name: string; unique: number }>)
    .filter((i) => !i.name.startsWith('sqlite_autoindex'))
    .map((i) => `${i.name}:${i.unique}`)
    .sort();

describe('backfillPlansToFilesystem — chat_thread rebuild on a fresh slot', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-plan-migration-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('keeps every baseline chat_thread column and index except the legacy plan ones', async () => {
    const { handle: db, close } = openDbAt(path.join(dir, 'db.sqlite'));
    try {
      const reference = new Database(':memory:');
      reference.exec(fs.readFileSync(BASELINE, 'utf-8'));
      const expectedColumns = columns(reference).filter((c) => !LEGACY.has(c.name));
      const expectedIndexes = indexes(reference).filter((i) => !i.startsWith('idx_chat_thread_plan:'));
      reference.close();

      const plansPages = new MarkdownFileStore({ cwd: dir, dir: 'plans', rootId: systemRootId('plans'), kind: 'plans' });
      await backfillPlansToFilesystem({ db, plansPages, backupDb: () => {} });

      expect(db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='plan'`).get()).toBeUndefined();
      expect(columns(db)).toEqual(expectedColumns);
      expect(indexes(db)).toEqual(expectedIndexes);

      // The rows the chat service writes after the cutover.
      db.prepare(`INSERT INTO chat_thread (id, context_type) VALUES ('t-agent', 'chat')`).run();
      db.prepare(
        `INSERT INTO chat_thread (id, context_type, thread_kind, workflow_run_pin) VALUES ('t-wf', NULL, 'workflow', '{"runPath":"r.json"}')`,
      ).run();
      expect(db.prepare(`SELECT id, thread_kind FROM chat_thread ORDER BY id`).all()).toEqual([
        { id: 't-agent', thread_kind: 'agent' },
        { id: 't-wf', thread_kind: 'workflow' },
      ]);

      // M05 (076): the delegation marker survives the cutover.
      db.prepare(
        `INSERT INTO chat_thread (id, context_type, delegated_by) VALUES ('t-delegated', 'chat', 'ws/proj/t-caller')`,
      ).run();
      expect(db.prepare(`SELECT delegated_by FROM chat_thread WHERE id = 't-delegated'`).get()).toEqual({
        delegated_by: 'ws/proj/t-caller',
      });
    } finally {
      close();
    }
  });

  it('[entity:chat-thread-read] carries last_settled_at and keeps every chat_thread_read row through the rebuild; the cascade still works after it', async () => {
    const { handle: db, close } = openDbAt(path.join(dir, 'db.sqlite'));
    try {
      db.pragma('foreign_keys = ON');
      db.prepare(
        `INSERT INTO chat_thread (id, context_type, last_settled_at) VALUES ('t-read', 'chat', '2026-12-10T18:00:00.000Z')`,
      ).run();
      db.prepare(`INSERT INTO chat_thread_read (thread_id, last_read_at) VALUES ('t-read', '2026-12-10T18:04:12.000Z')`).run();

      const plansPages = new MarkdownFileStore({ cwd: dir, dir: 'plans', rootId: systemRootId('plans'), kind: 'plans' });
      await backfillPlansToFilesystem({ db, plansPages, backupDb: () => {} });

      expect(db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='plan'`).get()).toBeUndefined();
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
      expect(db.prepare(`SELECT last_settled_at FROM chat_thread WHERE id = 't-read'`).get()).toEqual({
        last_settled_at: '2026-12-10T18:00:00.000Z',
      });
      expect(db.prepare(`SELECT thread_id, last_read_at FROM chat_thread_read`).all()).toEqual([
        { thread_id: 't-read', last_read_at: '2026-12-10T18:04:12.000Z' },
      ]);
      expect(db.pragma('foreign_key_check')).toEqual([]);

      db.prepare(`DELETE FROM chat_thread WHERE id = 't-read'`).run();
      expect(db.prepare(`SELECT COUNT(*) AS n FROM chat_thread_read`).get()).toEqual({ n: 0 });
    } finally {
      close();
    }
  });

  it('refuses to drop a chat_thread column it does not know and leaves the legacy tables intact', async () => {
    const { handle: db, close } = openDbAt(path.join(dir, 'db.sqlite'));
    try {
      db.exec(`ALTER TABLE chat_thread ADD COLUMN extra_marker TEXT`);

      const plansPages = new MarkdownFileStore({ cwd: dir, dir: 'plans', rootId: systemRootId('plans'), kind: 'plans' });
      await expect(backfillPlansToFilesystem({ db, plansPages, backupDb: () => {} })).rejects.toThrow(
        '[plan-migration] chat_thread rebuild would drop column(s): extra_marker',
      );

      const table = (name: string) =>
        db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`).get(name);
      expect(table('plan')).toEqual({ name: 'plan' });
      expect(table('plan_version')).toEqual({ name: 'plan_version' });
      expect(table('chat_thread_new')).toBeUndefined();
      expect(columns(db).map((c) => c.name)).toContain('extra_marker');
    } finally {
      close();
    }
  });
});
