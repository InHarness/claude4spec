import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDbAt } from '../db/index.js';
import { backfillPlansToFilesystem } from '../workspace/plan-migration.js';
import { MarkdownFileStore } from './pages.js';
import { systemRootId } from '../../shared/root-kinds.js';
import { ChatService } from './chat.js';

/**
 * A fresh slot boots the way every new project (and every Remote Run
 * container) does: `openDbAt` on an empty file runs the whole migration chain,
 * then the plan cutover rebuilds `chat_thread`. Founding a thread through the
 * chat service right after that must work with and without a delegation
 * marker — before the fix the rebuild dropped `delegated_by` and every insert
 * failed with `table chat_thread has no column named delegated_by`.
 */
describe('founding threads on a fresh slot after the plan cutover', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-fresh-slot-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('founds a thread without and with delegated_by, no error', async () => {
    const { handle: db, close } = openDbAt(path.join(dir, 'db.sqlite'), { workspace: 'ws', project: 'proj' });
    try {
      const plansPages = new MarkdownFileStore({ cwd: dir, dir: 'plans', rootId: systemRootId('plans'), kind: 'plans' });
      await backfillPlansToFilesystem({ db, plansPages, backupDb: () => {} });
      expect(db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='plan'`).get()).toBeUndefined();

      const chat = new ChatService(db);
      const plain = chat.createThread('plain', { contextType: 'chat' });
      expect(plain.delegatedBy).toBeNull();

      const delegated = chat.createThread('delegated', { delegatedBy: `ws/proj/${plain.id}` });
      expect(delegated.delegatedBy).toBe(`ws/proj/${plain.id}`);
      expect(chat.getThreadMeta(delegated.id)?.delegatedBy).toBe(`ws/proj/${plain.id}`);
      expect(
        (db.prepare('SELECT delegated_by FROM chat_thread WHERE id = ?').get(delegated.id) as { delegated_by: string | null })
          .delegated_by,
      ).toBe(`ws/proj/${plain.id}`);
    } finally {
      close();
    }
  });
});
