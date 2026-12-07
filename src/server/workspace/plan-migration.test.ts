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
    } finally {
      close();
    }
  });
});
