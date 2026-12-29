import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeWorkspaceDbs, openWorkspaceDb, workspaceDbPath, WorkspaceDbUnavailableError } from './workspace-db.js';
import { runWorkspaceMigrations, WORKSPACE_MIGRATIONS } from './workspace-migrations.js';
import { openDb } from './index.js';
import { WorkspaceRegistry } from '../workspace/registry.js';
import { homeLocalDir, homeRunsDir } from '../workspace/home-workspace.js';
import { listSlotIds } from '../workspace/slot-marker.js';
import { remoteRunRegistry, remoteRunTaskColumns } from '../runs/remote-run-registry.js';

/**
 * 2.1.64 — the workspace database (M41 `zyj684t8`, `8eat4b2c`, `3usphti7`,
 * L10 `ay8og61p`; M31 `t97gncju`, `vzkw903j`) and its first table, M55's
 * `remote_run` (`gsw1z1h3`).
 *
 * Every test runs over a throwaway home — nothing touches a real repo.
 */
describe('M41 openWorkspaceDb — the workspace-scope database', () => {
  let tmp: string;
  let home: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-ws-db-'));
    home = path.join(tmp, 'repo');
    fs.mkdirSync(home, { recursive: true });
  });
  afterEach(() => {
    closeWorkspaceDbs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const ws = (): { name: string; home: string } => ({ name: 'team', home });

  /** The workspace view a start builds before listen (registry entry + workspace.json). */
  const openHomeView = (): void => {
    const registryHome = path.join(tmp, 'registry');
    fs.mkdirSync(registryHome, { recursive: true });
    fs.writeFileSync(
      path.join(registryHome, 'workspaces.json'),
      JSON.stringify({ $schemaVersion: 3, workspaces: [{ name: 'team', mode: 'prod', defaultPort: 4601, home }] }),
    );
    fs.mkdirSync(path.join(home, '.claude4spec'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude4spec', 'workspace.json'), JSON.stringify({ projects: [], plugins: [] }));
    new WorkspaceRegistry(registryHome).openView('team');
  };

  it('[section:zyj684t8] a workspace with a home gets workspace.sqlite in <home>/.claude4spec/local/, next to the slot directories', () => {
    expect(fs.existsSync(workspaceDbPath(home))).toBe(false);
    const db = openWorkspaceDb(ws());
    expect(workspaceDbPath(home)).toBe(path.join(home, '.claude4spec', 'local', 'workspace.sqlite'));
    expect(fs.existsSync(workspaceDbPath(home))).toBe(true);
    expect(db.name).toBe(path.resolve(workspaceDbPath(home)));
  });

  it('[section:zyj684t8] a registry workspace has no workspace database — the call throws, it never yields an empty database', () => {
    expect(() => openWorkspaceDb({ name: 'solo' })).toThrow(WorkspaceDbUnavailableError);
    try {
      openWorkspaceDb({ name: 'solo', home: undefined });
    } catch (err) {
      expect((err as WorkspaceDbUnavailableError).code).toBe('WORKSPACE_DB_UNAVAILABLE');
    }
  });

  it('[section:zyj684t8] lazy and idempotent per workspace: nothing exists before the first request, every later request gets the same handle', () => {
    // Opening the workspace view / its slots does not create the database.
    openHomeView();
    expect(fs.existsSync(workspaceDbPath(home))).toBe(false);

    const a = openWorkspaceDb(ws());
    const b = openWorkspaceDb({ ...ws() });
    expect(b).toBe(a);
    expect(a.open).toBe(true);
  });

  it('[section:zyj684t8] the same pragmas as openDb: WAL and foreign_keys = ON', () => {
    const db = openWorkspaceDb(ws());
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
  });

  it('[section:ay8og61p] the handle lives until the process closes — released explicitly by closeWorkspaceDbs, installed as the process exit hook', () => {
    const db = openWorkspaceDb(ws());
    expect(process.listeners('exit')).toContain(closeWorkspaceDbs);
    closeWorkspaceDbs();
    expect(db.open).toBe(false);
    // A later request after the explicit release opens the file afresh.
    expect(openWorkspaceDb(ws()).open).toBe(true);
  });

  it('[section:8eat4b2c] the workspace DB has its own schema_migrations and its own chain; the two chains never touch each other\'s file', () => {
    const wdb = openWorkspaceDb(ws());
    const versions = (wdb.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{
      version: string;
    }>).map((r) => r.version);
    expect(versions).toEqual(WORKSPACE_MIGRATIONS.map((m) => m.version));

    const tables = (wdb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as Array<{ name: string }>).map((r) => r.name);
    // Only workspace-scope authored tables — no slot host tables, no entity tables.
    expect(tables).toEqual([
      'remote_run',
      'remote_run_outcome',
      'remote_run_wake',
      'schema_migrations',
      'workflow_run_dispatch',
      'workflow_run_queue_entry',
    ]);

    // A project slot in the same local/ directory runs the host chain and gets no remote_run.
    const slot = openDb(path.join(homeLocalDir(home), 'web'));
    try {
      const slotTables = (slot.handle
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>).map((r) => r.name);
      expect(slotTables).not.toContain('remote_run');
      expect(slotTables).not.toContain('remote_run_outcome');
      expect(slotTables).not.toContain('remote_run_wake');
      const slotVersions = (slot.handle.prepare('SELECT version FROM schema_migrations').all() as Array<{
        version: string;
      }>).map((r) => r.version);
      for (const m of WORKSPACE_MIGRATIONS) expect(slotVersions).not.toContain(m.version);
    } finally {
      slot.close();
    }
    // The workspace DB is unchanged by the slot chain.
    expect(
      (wdb.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get() as { n: number }).n,
    ).toBe(WORKSPACE_MIGRATIONS.length);
  });

  it('[section:8eat4b2c] the workspace chain is idempotent and additive: a rerun applies nothing, a new entry applies only itself', () => {
    const db = new Database(':memory:');
    try {
      expect(runWorkspaceMigrations(db)).toEqual(WORKSPACE_MIGRATIONS.map((m) => m.version));
      expect(runWorkspaceMigrations(db)).toEqual([]);
      const extended = [...WORKSPACE_MIGRATIONS, { version: '999_probe', sql: 'CREATE TABLE IF NOT EXISTS probe (x TEXT);' }];
      expect(runWorkspaceMigrations(db, extended)).toEqual(['999_probe']);
    } finally {
      db.close();
    }
  });

  it('[section:vzkw903j] workspace.sqlite (and its WAL sidecars) is never taken for a slot of the local/ directory', () => {
    openWorkspaceDb(ws());
    fs.mkdirSync(path.join(homeLocalDir(home), 'web'), { recursive: true });
    expect(listSlotIds(homeLocalDir(home))).toEqual(['web']);
  });

  it('[section:t97gncju] runs/ is the committed place for Run records: inside <home>/.claude4spec/, not git-ignored, and never written by the server', () => {
    openHomeView();
    openWorkspaceDb(ws());

    expect(homeRunsDir(home)).toBe(path.join(home, '.claude4spec', 'runs'));
    expect(fs.existsSync(homeRunsDir(home))).toBe(false);
    const ignored = fs
      .readFileSync(path.join(home, '.claude4spec', '.gitignore'), 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    expect(ignored).toEqual(['local/']);
  });
});

describe('M55 remote_run — the Run registry table (database-table remote-run)', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-remote-run-'));
  });
  afterEach(() => {
    closeWorkspaceDbs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('[entity:remote-run] PRAGMA table_info matches the entity: run_id TEXT NOT NULL PK, host_id TEXT NOT NULL, parent_run_id TEXT NULL, created_at TEXT NOT NULL DEFAULT datetime(\'now\')', () => {
    const db = openWorkspaceDb({ name: 'team', home: tmp });
    const cols = db.pragma('table_info(remote_run)') as Array<{
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
    }>;
    expect(cols.map((c) => ({ name: c.name, type: c.type, notnull: c.notnull, dflt: c.dflt_value, pk: c.pk }))).toEqual([
      { name: 'run_id', type: 'TEXT', notnull: 1, dflt: null, pk: 1 },
      { name: 'host_id', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
      { name: 'created_at', type: 'TEXT', notnull: 1, dflt: "datetime('now')", pk: 0 },
      // 2.1.68: added by `ALTER TABLE ... ADD COLUMN`, so it follows created_at physically; nullable, no default.
      { name: 'parent_run_id', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      // 2.1.73: the thread pair and the Run's project, nullable TEXT without a default, after parent_run_id.
      { name: 'thread_id', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'thread_project_id', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'project_id', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      // 2.1.116: the task columns, nullable without a default, appended; plan_path and the brief pair are gone.
      { name: 'workflow', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'artifact_kind', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'artifact_project_id', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'artifact_path', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'resume_id', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'task_version', type: 'INTEGER', notnull: 0, dflt: null, pk: 0 },
      // 2.2.30 (migration 009): appended, nullable INTEGER without a default.
      { name: 'progress_requested', type: 'INTEGER', notnull: 0, dflt: null, pk: 0 },
    ]);
  });

  it('[entity:remote-run] a workspace DB created before 2.1.68 (001 only) gets parent_run_id from 002, existing rows keep NULL, and the ledger records both versions', () => {
    const file = path.join(tmp, 'old.sqlite');
    const db = new Database(file);
    try {
      runWorkspaceMigrations(db, WORKSPACE_MIGRATIONS.slice(0, 1));
      db.prepare('INSERT INTO remote_run (run_id, host_id) VALUES (?, ?)').run('01jold00000000000000000000', 'host-a');
      expect(runWorkspaceMigrations(db, WORKSPACE_MIGRATIONS.slice(0, 2))).toEqual(['002_remote_run_parent_run_id']);
      expect(runWorkspaceMigrations(db, WORKSPACE_MIGRATIONS.slice(0, 2))).toEqual([]);
      const row = db.prepare('SELECT run_id, host_id, parent_run_id FROM remote_run').get();
      expect(row).toEqual({ run_id: '01jold00000000000000000000', host_id: 'host-a', parent_run_id: null });
      const versions = (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{ version: string }>).map((r) => r.version);
      expect(versions).toEqual(['001_remote_run', '002_remote_run_parent_run_id']);
    } finally {
      db.close();
    }
  });

  it('[entity:remote-run] 2.1.73: a workspace DB from before (001–002) gets the four thread/plan columns from 003 — an existing row has NULL in all four, and the ledger records 003 once', () => {
    const file = path.join(tmp, 'pre-273.sqlite');
    const db = new Database(file);
    try {
      runWorkspaceMigrations(db, WORKSPACE_MIGRATIONS.slice(0, 2));
      db.prepare('INSERT INTO remote_run (run_id, host_id, parent_run_id) VALUES (?, ?, ?)').run(
        '01jold00000000000000000000',
        'host-a',
        '01jparent00000000000000000',
      );
      expect(runWorkspaceMigrations(db, WORKSPACE_MIGRATIONS.slice(0, 3))).toEqual(['003_remote_run_thread_plan']);
      expect(runWorkspaceMigrations(db, WORKSPACE_MIGRATIONS.slice(0, 3))).toEqual([]);
      expect(db.prepare('SELECT * FROM remote_run').get()).toMatchObject({
        run_id: '01jold00000000000000000000',
        host_id: 'host-a',
        parent_run_id: '01jparent00000000000000000',
        thread_id: null,
        thread_project_id: null,
        project_id: null,
        plan_path: null,
      });
      const versions = (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{ version: string }>).map((r) => r.version);
      expect(versions).toEqual(['001_remote_run', '002_remote_run_parent_run_id', '003_remote_run_thread_plan']);
    } finally {
      db.close();
    }
  });

  it('[entity:remote-run] 2.1.109: a workspace DB from before (001–003) gets brief_project_id and brief_path from 004 — an existing row has NULL in both, and the ledger records 004 once', () => {
    const file = path.join(tmp, 'pre-2109.sqlite');
    const db = new Database(file);
    try {
      runWorkspaceMigrations(db, WORKSPACE_MIGRATIONS.slice(0, 3));
      db.prepare('INSERT INTO remote_run (run_id, host_id, project_id, plan_path) VALUES (?, ?, ?, ?)').run(
        '01jold00000000000000000000',
        'host-a',
        'docs',
        'p1.md',
      );
      expect(runWorkspaceMigrations(db, WORKSPACE_MIGRATIONS.slice(0, 4))).toEqual(['004_remote_run_brief']);
      expect(runWorkspaceMigrations(db, WORKSPACE_MIGRATIONS.slice(0, 4))).toEqual([]);
      expect(db.prepare('SELECT * FROM remote_run').get()).toMatchObject({
        run_id: '01jold00000000000000000000',
        host_id: 'host-a',
        project_id: 'docs',
        plan_path: 'p1.md',
        brief_project_id: null,
        brief_path: null,
      });
      const versions = (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{ version: string }>).map((r) => r.version);
      expect(versions).toEqual(['001_remote_run', '002_remote_run_parent_run_id', '003_remote_run_thread_plan', '004_remote_run_brief']);
    } finally {
      db.close();
    }
  });

  it('[section:gsw1z1h3] [section:8eat4b2c] [entity:remote-run] 2.1.116: a workspace DB from before (001–004) gets the six task columns from ONE new entry 005, which drops plan_path and the brief pair — an existing row keeps its other values and has NULL in the new columns; the ledger records 005 once', () => {
    const file = path.join(tmp, 'pre-2116.sqlite');
    const db = new Database(file);
    try {
      runWorkspaceMigrations(db, WORKSPACE_MIGRATIONS.slice(0, 4));
      db.prepare(
        'INSERT INTO remote_run (run_id, host_id, parent_run_id, thread_id, thread_project_id, project_id, plan_path, brief_project_id, brief_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run('01jold00000000000000000000', 'host-a', '01jparent00000000000000000', 't1', 'app', 'docs', 'p1.md', null, null);
      expect(runWorkspaceMigrations(db, WORKSPACE_MIGRATIONS.slice(0, 5))).toEqual(['005_remote_run_task']);
      expect(runWorkspaceMigrations(db, WORKSPACE_MIGRATIONS.slice(0, 5))).toEqual([]);
      expect(db.prepare('SELECT * FROM remote_run').get()).toEqual({
        run_id: '01jold00000000000000000000',
        host_id: 'host-a',
        created_at: expect.any(String),
        parent_run_id: '01jparent00000000000000000',
        thread_id: 't1',
        thread_project_id: 'app',
        project_id: 'docs',
        workflow: null,
        artifact_kind: null,
        artifact_project_id: null,
        artifact_path: null,
        resume_id: null,
        task_version: null,
      });
      const versions = (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{ version: string }>).map((r) => r.version);
      expect(versions).toEqual([
        '001_remote_run',
        '002_remote_run_parent_run_id',
        '003_remote_run_thread_plan',
        '004_remote_run_brief',
        '005_remote_run_task',
      ]);
    } finally {
      db.close();
    }
  });

  it('[section:8eat4b2c] 2.1.116: shipped entries are never rewritten — the plan and brief columns still come from 003 and 004, and the change is one entry appended at the end of the chain', () => {
    expect(WORKSPACE_MIGRATIONS.map((m) => m.version)).toEqual([
      '001_remote_run',
      '002_remote_run_parent_run_id',
      '003_remote_run_thread_plan',
      '004_remote_run_brief',
      '005_remote_run_task',
      '006_remote_run_outcome',
      '007_workflow_run_dispatch',
      '008_remote_run_wake',
      '009_remote_run_progress',
      '010_workflow_run_queue_entry',
    ]);
    expect(WORKSPACE_MIGRATIONS[2]!.sql).toContain('ADD COLUMN plan_path');
    expect(WORKSPACE_MIGRATIONS[3]!.sql).toContain('ADD COLUMN brief_project_id');
    const last = WORKSPACE_MIGRATIONS[4]!.sql;
    expect(WORKSPACE_MIGRATIONS[5]!.sql).toContain('CREATE TABLE IF NOT EXISTS remote_run_outcome');
    for (const col of ['workflow', 'artifact_kind', 'artifact_project_id', 'artifact_path', 'resume_id', 'task_version']) {
      expect(last).toContain(`ADD COLUMN ${col} `);
    }
    for (const col of ['plan_path', 'brief_project_id', 'brief_path']) expect(last).toContain(`DROP COLUMN ${col};`);
  });

  it('[entity:remote-run] [entity:remote-run-task] 2.1.116: one INSERT writes the task columns from a task — a continuation with resumeId, a first Run without; get reads them back', () => {
    const db = openWorkspaceDb({ name: 'team', home: tmp });
    const registry = remoteRunRegistry(() => db);
    const task = {
      version: 1,
      projectId: 'app-spec',
      workflow: 'plan-execution',
      artifact: { kind: 'plan', projectId: 'app-spec', path: 'jezyk-master-runner.md' },
    };
    registry.insert({ runId: '01jtask000000000000000000a', hostId: 'host-a', threadId: 't1', threadProjectId: 'app', ...remoteRunTaskColumns(task) });
    registry.insert({
      runId: '01jtask000000000000000000b',
      hostId: 'host-a',
      parentRunId: '01jtask000000000000000000a',
      ...remoteRunTaskColumns({ ...task, resumeId: 'wr_01jexample' }),
    });
    const sel = db.prepare(
      'SELECT thread_id, thread_project_id, project_id, workflow, artifact_kind, artifact_project_id, artifact_path, resume_id, task_version FROM remote_run WHERE run_id = ?',
    );
    expect(sel.get('01jtask000000000000000000a')).toEqual({
      thread_id: 't1',
      thread_project_id: 'app',
      project_id: 'app-spec',
      workflow: 'plan-execution',
      artifact_kind: 'plan',
      artifact_project_id: 'app-spec',
      artifact_path: 'jezyk-master-runner.md',
      resume_id: null,
      task_version: 1,
    });
    expect(registry.get('01jtask000000000000000000b')).toEqual({
      runId: '01jtask000000000000000000b',
      hostId: 'host-a',
      parentRunId: '01jtask000000000000000000a',
      projectId: 'app-spec',
      workflow: 'plan-execution',
      artifactKind: 'plan',
      artifactProjectId: 'app-spec',
      artifactPath: 'jezyk-master-runner.md',
      resumeId: 'wr_01jexample',
      taskVersion: 1,
      progressRequested: null,
      createdAt: expect.any(String),
    });
  });

  it('[entity:remote-run] [section:ewyyt9a2] 2.2.30: insert writes progress_requested (1 or 0) and get reads it back; a row without it (restored from the record) and any other value is NULL', () => {
    const db = openWorkspaceDb({ name: 'team', home: tmp });
    const registry = remoteRunRegistry(() => db);
    registry.insert({ runId: '01jprog000000000000000000a', hostId: 'host-a', progressRequested: 1 });
    registry.insert({ runId: '01jprog000000000000000000b', hostId: 'host-a', progressRequested: 0 });
    registry.insert({ runId: '01jprog000000000000000000c', hostId: 'host-a' });
    registry.insert({ runId: '01jprog000000000000000000d', hostId: 'host-a', progressRequested: 2 });
    expect(registry.get('01jprog000000000000000000a')!.progressRequested).toBe(1);
    expect(registry.get('01jprog000000000000000000b')!.progressRequested).toBe(0);
    expect(registry.get('01jprog000000000000000000c')!.progressRequested).toBeNull();
    expect(registry.get('01jprog000000000000000000d')!.progressRequested).toBeNull();
    expect(registry.listWindow({ limit: 10 }).map((r) => [r.runId, r.progressRequested])).toEqual([
      ['01jprog000000000000000000d', null],
      ['01jprog000000000000000000c', null],
      ['01jprog000000000000000000b', 0],
      ['01jprog000000000000000000a', 1],
    ]);
    expect(db.prepare('SELECT progress_requested FROM remote_run WHERE run_id = ?').get('01jprog000000000000000000a')).toEqual({
      progress_requested: 1,
    });
  });

  it('[section:8eat4b2c] [entity:remote-run] [entity:remote-run-outcome] 2.2.30: a workspace DB from before (001–008) gets progress_requested, progress and progress_at from ONE new entry 009 — existing rows have NULL in them; no new index; the ledger records 009 once', () => {
    const file = path.join(tmp, 'pre-2230.sqlite');
    const db = new Database(file);
    try {
      db.pragma('foreign_keys = ON');
      runWorkspaceMigrations(db, WORKSPACE_MIGRATIONS.slice(0, 8));
      db.prepare('INSERT INTO remote_run (run_id, host_id) VALUES (?, ?)').run('01jold00000000000000000000', 'host-a');
      db.prepare('INSERT INTO remote_run_outcome (run_id, state, source) VALUES (?, ?, ?)').run('01jold00000000000000000000', 'finished', 'host');
      expect(WORKSPACE_MIGRATIONS[8]!.sql).toContain('ALTER TABLE remote_run ADD COLUMN progress_requested INTEGER;');
      expect(runWorkspaceMigrations(db, WORKSPACE_MIGRATIONS.slice(0, 9))).toEqual(['009_remote_run_progress']);
      expect(runWorkspaceMigrations(db, WORKSPACE_MIGRATIONS.slice(0, 9))).toEqual([]);
      expect(db.prepare('SELECT progress_requested FROM remote_run').get()).toEqual({ progress_requested: null });
      expect(db.prepare('SELECT progress, progress_at FROM remote_run_outcome').get()).toEqual({ progress: null, progress_at: null });
      expect((db.pragma('index_list(remote_run)') as Array<{ origin: string }>).map((i) => i.origin)).toEqual(['pk']);
      expect((db.pragma('index_list(remote_run_outcome)') as Array<{ origin: string }>).map((i) => i.origin)).toEqual(['pk']);
      const registry = remoteRunRegistry(() => db);
      expect(registry.get('01jold00000000000000000000')!.progressRequested).toBeNull();
      expect(registry.getOutcome('01jold00000000000000000000')).toMatchObject({ progress: null, progressAt: null });
      const versions = (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{ version: string }>).map((r) => r.version);
      expect(versions).toEqual(WORKSPACE_MIGRATIONS.slice(0, 9).map((m) => m.version));
    } finally {
      db.close();
    }
  });

  it('[entity:remote-run] 2.1.116: each missing task field is a NULL column on its own; \'\' is NULL and the thread pair is both-or-neither', () => {
    const db = openWorkspaceDb({ name: 'team', home: tmp });
    const registry = remoteRunRegistry(() => db);
    registry.insert({ runId: '01jpart000000000000000000a', hostId: 'host-a', projectId: 'code', artifactKind: 'brief', artifactPath: '' });
    registry.insert({ runId: '01jhalf000000000000000000b', hostId: 'host-a', threadId: 't1', threadProjectId: null, workflow: '' });
    expect(registry.get('01jpart000000000000000000a')).toMatchObject({
      projectId: 'code',
      workflow: null,
      artifactKind: 'brief',
      artifactProjectId: null,
      artifactPath: null,
      resumeId: null,
      taskVersion: null,
    });
    expect(db.prepare('SELECT thread_id, thread_project_id, workflow FROM remote_run WHERE run_id = ?').get('01jhalf000000000000000000b')).toEqual({
      thread_id: null,
      thread_project_id: null,
      workflow: null,
    });
  });

  it('[entity:remote-run] 2.1.116: listArtifactRuns(projectId) gives the rows of the project with a whole artifact, of any kind, newest first — not another project\'s, not a row without an artifact', () => {
    const db = openWorkspaceDb({ name: 'team', home: tmp });
    const registry = remoteRunRegistry(() => db);
    const at = (runId: string, createdAt: string) => db.prepare('UPDATE remote_run SET created_at = ? WHERE run_id = ?').run(createdAt, runId);
    registry.insert({
      runId: '01jbrief00000000000000000a',
      hostId: 'host-a',
      ...remoteRunTaskColumns({ version: 1, projectId: 'code', workflow: 'brief-implementation', artifact: { kind: 'brief', projectId: 'app-spec', path: 'b1.md' } }),
    });
    registry.insert({
      runId: '01jbrief00000000000000000b',
      hostId: 'host-b',
      ...remoteRunTaskColumns({ version: 1, projectId: 'other', workflow: 'brief-implementation', artifact: { kind: 'brief', projectId: 'app-spec', path: 'b1.md' } }),
    });
    registry.insert({
      runId: '01jplan000000000000000000c',
      hostId: 'host-a',
      ...remoteRunTaskColumns({ version: 1, projectId: 'code', workflow: 'plan-execution', artifact: { kind: 'plan', projectId: 'code', path: 'p1.md' } }),
    });
    registry.insert({ runId: '01jprompt0000000000000000d', hostId: 'host-a', projectId: 'code' });
    at('01jbrief00000000000000000a', '2026-12-01 10:00:00');
    at('01jplan000000000000000000c', '2026-12-02 10:00:00');
    expect(registry.listArtifactRuns('code').map((r) => [r.runId, r.artifactKind, r.artifactProjectId, r.artifactPath])).toEqual([
      ['01jplan000000000000000000c', 'plan', 'code', 'p1.md'],
      ['01jbrief00000000000000000a', 'brief', 'app-spec', 'b1.md'],
    ]);
    expect(registry.listArtifactRuns('docs')).toEqual([]);
  });

  it('[entity:ac-lista-remote-runow-podaje-wiersze-od] [entity:ac-lista-remote-runow-pokazuje-remote-ru] 2.1.124: listWindow gives the rows of every project newest first by run_id, at most limit of them; count is the total', () => {
    const db = openWorkspaceDb({ name: 'team', home: tmp });
    const registry = remoteRunRegistry(() => db);
    registry.insert({ runId: '01jwin0000000000000000000a', hostId: 'host-a', projectId: 'code' });
    registry.insert({ runId: '01jwin0000000000000000000c', hostId: 'host-b', projectId: 'other' });
    registry.insert({ runId: '01jwin0000000000000000000b', hostId: 'host-a' });
    expect(registry.listWindow({ limit: 10 }).map((r) => [r.runId, r.projectId])).toEqual([
      ['01jwin0000000000000000000c', 'other'],
      ['01jwin0000000000000000000b', null],
      ['01jwin0000000000000000000a', 'code'],
    ]);
    expect(registry.listWindow({ limit: 2 }).map((r) => r.runId)).toEqual(['01jwin0000000000000000000c', '01jwin0000000000000000000b']);
    expect(registry.count()).toBe(3);
    expect(registry.listWindow({ runId: '01jwin0000000000000000000b', limit: 10 }).map((r) => r.runId)).toEqual(['01jwin0000000000000000000b']);
    expect(registry.listWindow({ runId: '01jwin000000000000000000zz', limit: 10 })).toEqual([]);
  });

  it('[entity:ac-strona-listy-z-before-zaczyna-sie-od] 2.1.124: listWindow with before starts at the Run older than before', () => {
    const db = openWorkspaceDb({ name: 'team', home: tmp });
    const registry = remoteRunRegistry(() => db);
    for (const s of ['a', 'b', 'c', 'd']) registry.insert({ runId: `01jbef000000000000000000${s}0`, hostId: 'host-a' });
    expect(registry.listWindow({ before: '01jbef000000000000000000c0', limit: 10 }).map((r) => r.runId)).toEqual([
      '01jbef000000000000000000b0',
      '01jbef000000000000000000a0',
    ]);
    expect(registry.listWindow({ before: '01jbef000000000000000000a0', limit: 10 })).toEqual([]);
  });

  it('[entity:ac-lista-czytana-kursorem-nie-powtarza-w] 2.1.124: a Run ordered between two windows repeats no row of the next window', () => {
    const db = openWorkspaceDb({ name: 'team', home: tmp });
    const registry = remoteRunRegistry(() => db);
    for (const s of ['a', 'b', 'c', 'd']) registry.insert({ runId: `01jrep000000000000000000${s}0`, hostId: 'host-a' });
    const first = registry.listWindow({ limit: 2 }).map((r) => r.runId);
    expect(first).toEqual(['01jrep000000000000000000d0', '01jrep000000000000000000c0']);
    registry.insert({ runId: '01jrep000000000000000000e0', hostId: 'host-a', projectId: 'other' });
    const second = registry.listWindow({ before: first[first.length - 1], limit: 2 }).map((r) => r.runId);
    expect(second).toEqual(['01jrep000000000000000000b0', '01jrep000000000000000000a0']);
    expect(second.filter((id) => first.includes(id))).toEqual([]);
    expect(registry.count()).toBe(5);
  });

  it('[entity:remote-run] the registry writes and reads every column: run_id, host_id, parent_run_id (set for a continuation, NULL without a parent) and created_at by default', () => {
    const db = openWorkspaceDb({ name: 'team', home: tmp });
    const registry = remoteRunRegistry(() => db);
    registry.insert({ runId: '01jchild000000000000000000', hostId: 'host-a', parentRunId: '01jparent00000000000000000' });
    registry.insert({ runId: '01jplain000000000000000000', hostId: 'host-b' });
    const child = registry.get('01jchild000000000000000000')!;
    expect(child).toMatchObject({ runId: '01jchild000000000000000000', hostId: 'host-a', parentRunId: '01jparent00000000000000000' });
    expect(child.createdAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(registry.get('01jplain000000000000000000')).toMatchObject({ hostId: 'host-b', parentRunId: null });
    expect(registry.hostOf('01jchild000000000000000000')).toBe('host-a');
    expect(db.prepare('SELECT parent_run_id FROM remote_run WHERE run_id = ?').get('01jchild000000000000000000')).toEqual({
      parent_run_id: '01jparent00000000000000000',
    });
    registry.delete('01jchild000000000000000000');
    expect(registry.get('01jchild000000000000000000')).toBeNull();
  });

  it('[entity:remote-run] PRAGMA index_list holds only the primary key — indexes: [] — and the table has no foreign key', () => {
    const db = openWorkspaceDb({ name: 'team', home: tmp });
    const indexes = db.pragma('index_list(remote_run)') as Array<{ name: string; origin: string; unique: number }>;
    expect(indexes).toHaveLength(1);
    expect(indexes[0]!.origin).toBe('pk');
    expect(indexes[0]!.unique).toBe(1);
    expect(db.pragma('foreign_key_list(remote_run)')).toEqual([]);
  });

  it('[entity:remote-run] an INSERT gets created_at by default, a repeated run_id is refused, a DELETE removes the row', () => {
    const db = openWorkspaceDb({ name: 'team', home: tmp });
    db.prepare('INSERT INTO remote_run (run_id, host_id) VALUES (?, ?)').run('01jabcdefghjkmnpqrstvwxyz0', 'host-a');
    const row = db.prepare('SELECT * FROM remote_run').get() as { run_id: string; host_id: string; created_at: string };
    expect(row.host_id).toBe('host-a');
    expect(row.created_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(() =>
      db.prepare('INSERT INTO remote_run (run_id, host_id) VALUES (?, ?)').run('01jabcdefghjkmnpqrstvwxyz0', 'host-b'),
    ).toThrow(/UNIQUE|PRIMARY KEY/);
    expect(() => db.prepare('INSERT INTO remote_run (run_id) VALUES (?)').run('01jzzz')).toThrow(/NOT NULL/);
    db.prepare('DELETE FROM remote_run WHERE run_id = ?').run('01jabcdefghjkmnpqrstvwxyz0');
    expect((db.prepare('SELECT COUNT(*) AS n FROM remote_run').get() as { n: number }).n).toBe(0);
  });
});

describe('M55 remote_run_outcome — the remembered final state (database-table remote-run-outcome)', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-remote-run-outcome-'));
  });
  afterEach(() => {
    closeWorkspaceDbs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const insertRun = (db: Database.Database, runId: string): void => {
    db.prepare('INSERT INTO remote_run (run_id, host_id) VALUES (?, ?)').run(runId, 'host-a');
  };

  it('[entity:remote-run-outcome] PRAGMA table_info matches the entity: run_id TEXT NOT NULL PK, the state columns, source TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT datetime(\'now\')', () => {
    const db = openWorkspaceDb({ name: 'team', home: tmp });
    const cols = db.pragma('table_info(remote_run_outcome)') as Array<{
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
    }>;
    expect(cols.map((c) => ({ name: c.name, type: c.type, notnull: c.notnull, dflt: c.dflt_value, pk: c.pk }))).toEqual([
      { name: 'run_id', type: 'TEXT', notnull: 1, dflt: null, pk: 1 },
      { name: 'state', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
      { name: 'outcome', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'reason', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'stop_signal', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'handoff', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'result_sha', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'started_at', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'finished_at', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'deadline', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'source', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
      { name: 'created_at', type: 'TEXT', notnull: 1, dflt: "datetime('now')", pk: 0 },
      // 2.2.30 (migration 009): the stages mirror, appended, nullable TEXT without a default.
      { name: 'progress', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'progress_at', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
    ]);
  });

  it('[section:fmkwqu3h] [entity:remote-run-outcome] 2.2.30: insertOutcome writes progress (verbatim JSON text) and progress_at, getOutcome reads them back; NULL without them, progress_at NULL without progress, and both NULL for source record', () => {
    const db = openWorkspaceDb({ name: 'team', home: tmp });
    const registry = remoteRunRegistry(() => db);
    for (const s of ['a', 'b', 'c', 'd']) insertRun(db, `01jprog000000000000000000${s}`);
    const mirror = '{"stages":[{"id":"build","state":"done"}],  "extra": 1}';
    expect(
      registry.insertOutcome({ runId: '01jprog000000000000000000a', state: 'finished', outcome: 'succeeded', source: 'host', progress: mirror, progressAt: '2026-12-22T10:00:00Z' }),
    ).toBe(true);
    registry.insertOutcome({ runId: '01jprog000000000000000000b', state: 'finished', source: 'host' });
    registry.insertOutcome({ runId: '01jprog000000000000000000c', state: 'finished', source: 'host', progress: '', progressAt: '2026-12-22T10:00:00Z' });
    registry.insertOutcome({ runId: '01jprog000000000000000000d', state: 'finished', source: 'record', progress: mirror, progressAt: '2026-12-22T10:00:00Z' });
    expect(registry.getOutcome('01jprog000000000000000000a')).toMatchObject({ progress: mirror, progressAt: '2026-12-22T10:00:00Z' });
    for (const s of ['b', 'c', 'd']) {
      expect(registry.getOutcome(`01jprog000000000000000000${s}`)).toMatchObject({ progress: null, progressAt: null });
    }
    // Write-once: a second insert never overwrites the stored mirror.
    expect(registry.insertOutcome({ runId: '01jprog000000000000000000a', state: 'finished', source: 'host', progress: '{}' })).toBe(false);
    expect(registry.getOutcome('01jprog000000000000000000a')!.progress).toBe(mirror);
  });

  it('[section:fmkwqu3h] [entity:remote-run-outcome] only the primary key, and one FK run_id → remote_run.run_id ON DELETE CASCADE', () => {
    const db = openWorkspaceDb({ name: 'team', home: tmp });
    const indexes = db.pragma('index_list(remote_run_outcome)') as Array<{ origin: string; unique: number }>;
    expect(indexes).toHaveLength(1);
    expect(indexes[0]!.origin).toBe('pk');
    const fks = db.pragma('foreign_key_list(remote_run_outcome)') as Array<{ table: string; from: string; to: string; on_delete: string }>;
    expect(fks.map((f) => ({ table: f.table, from: f.from, to: f.to, on_delete: f.on_delete }))).toEqual([
      { table: 'remote_run', from: 'run_id', to: 'run_id', on_delete: 'CASCADE' },
    ]);
  });

  it('[section:fmkwqu3h] [section:389bd554] a row exists only next to a registry row, a second row for the same run is refused, and deleting the registry row cascades', () => {
    const db = openWorkspaceDb({ name: 'team', home: tmp });
    const insert = db.prepare('INSERT INTO remote_run_outcome (run_id, state, outcome, source) VALUES (?, ?, ?, ?)');
    expect(() => insert.run('01jnoreg000000000000000000', 'finished', 'succeeded', 'host')).toThrow(/FOREIGN KEY/);
    insertRun(db, '01jout0000000000000000000a');
    insert.run('01jout0000000000000000000a', 'finished', 'failed', 'record');
    const row = db.prepare('SELECT * FROM remote_run_outcome').get() as { created_at: string; reason: string | null; source: string };
    expect(row.created_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(row.reason).toBeNull();
    expect(row.source).toBe('record');
    expect(() => insert.run('01jout0000000000000000000a', 'finished', 'succeeded', 'host')).toThrow(/UNIQUE|PRIMARY KEY/);
    db.prepare('DELETE FROM remote_run WHERE run_id = ?').run('01jout0000000000000000000a');
    expect((db.prepare('SELECT COUNT(*) AS n FROM remote_run_outcome').get() as { n: number }).n).toBe(0);
  });

  it('[entity:remote-run-outcome] stop_signal and source hold only their enum values; state and source are required', () => {
    const db = openWorkspaceDb({ name: 'team', home: tmp });
    insertRun(db, '01jenum000000000000000000a');
    const insert = db.prepare('INSERT INTO remote_run_outcome (run_id, state, stop_signal, source) VALUES (?, ?, ?, ?)');
    expect(() => insert.run('01jenum000000000000000000a', 'finished', 'timeout', 'host')).toThrow(/CHECK/);
    expect(() => insert.run('01jenum000000000000000000a', 'finished', null, 'cache')).toThrow(/CHECK/);
    expect(() => insert.run('01jenum000000000000000000a', 'finished', null, null)).toThrow(/NOT NULL/);
    expect(() => insert.run('01jenum000000000000000000a', null, null, 'host')).toThrow(/NOT NULL/);
    insert.run('01jenum000000000000000000a', 'finished', 'deadline', 'host');
    expect(db.prepare('SELECT stop_signal FROM remote_run_outcome').get()).toEqual({ stop_signal: 'deadline' });
  });

  it('[section:8eat4b2c] [entity:remote-run-outcome] 2.1.158: a workspace DB from before (001–005) gets the table from ONE new entry 006; existing registry rows stay, and the ledger records 006 once', () => {
    const file = path.join(tmp, 'pre-2158.sqlite');
    const db = new Database(file);
    try {
      runWorkspaceMigrations(db, WORKSPACE_MIGRATIONS.slice(0, 5));
      insertRun(db, '01jold00000000000000000000');
      expect(runWorkspaceMigrations(db, WORKSPACE_MIGRATIONS.slice(0, 6))).toEqual(['006_remote_run_outcome']);
      expect(runWorkspaceMigrations(db, WORKSPACE_MIGRATIONS.slice(0, 6))).toEqual([]);
      expect(db.prepare('SELECT run_id FROM remote_run').all()).toEqual([{ run_id: '01jold00000000000000000000' }]);
      expect((db.prepare('SELECT COUNT(*) AS n FROM remote_run_outcome').get() as { n: number }).n).toBe(0);
      const versions = (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{ version: string }>).map((r) => r.version);
      expect(versions).toEqual([
        '001_remote_run',
        '002_remote_run_parent_run_id',
        '003_remote_run_thread_plan',
        '004_remote_run_brief',
        '005_remote_run_task',
        '006_remote_run_outcome',
      ]);
    } finally {
      db.close();
    }
  });
});

/**
 * 2.1.193 — M55 `1o8ibyv6`, `unpryb0o` (database-table `remote-run-wake`): the
 * wake of the thread that ordered a Remote Run, next to its registry row.
 */
describe('M55 remote_run_wake — the wake of the ordering thread (database-table remote-run-wake)', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-remote-run-wake-'));
  });
  afterEach(() => {
    closeWorkspaceDbs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const insertRun = (db: Database.Database, runId: string, thread: [string, string] | null = null): void => {
    db.prepare('INSERT INTO remote_run (run_id, host_id, thread_id, thread_project_id) VALUES (?, ?, ?, ?)').run(
      runId,
      'host-a',
      thread?.[0] ?? null,
      thread?.[1] ?? null,
    );
  };

  it('[entity:remote-run-wake] PRAGMA table_info matches the entity: run_id TEXT NOT NULL PK (FK → remote_run, ON DELETE CASCADE), result TEXT NOT NULL of three values, created_at TEXT NOT NULL DEFAULT datetime(\'now\'); no index of its own', () => {
    const db = openWorkspaceDb({ name: 'team', home: tmp });
    const cols = db.pragma('table_info(remote_run_wake)') as Array<{ name: string; type: string; notnull: number; dflt_value: string | null; pk: number }>;
    expect(cols.map((c) => [c.name, c.type, c.notnull, c.pk])).toEqual([
      ['run_id', 'TEXT', 1, 1],
      ['result', 'TEXT', 1, 0],
      ['created_at', 'TEXT', 1, 0],
    ]);
    expect(cols.find((c) => c.name === 'created_at')!.dflt_value).toBe("datetime('now')");
    const fks = db.pragma('foreign_key_list(remote_run_wake)') as Array<{ table: string; from: string; to: string; on_delete: string }>;
    expect(fks).toEqual([expect.objectContaining({ table: 'remote_run', from: 'run_id', to: 'run_id', on_delete: 'CASCADE' })]);
    const indexes = (db.pragma('index_list(remote_run_wake)') as Array<{ origin: string }>).filter((i) => i.origin === 'c');
    expect(indexes).toEqual([]);

    insertRun(db, '01jwake0000000000000000000');
    const insert = db.prepare('INSERT INTO remote_run_wake (run_id, result) VALUES (?, ?)');
    expect(() => insert.run('01jwake0000000000000000000', 'queued')).toThrow(/CHECK/);
    expect(() => insert.run('01jnorow000000000000000000', 'delivered')).toThrow(/FOREIGN KEY/);
    insert.run('01jwake0000000000000000000', 'delivered');
    db.prepare('DELETE FROM remote_run WHERE run_id = ?').run('01jwake0000000000000000000');
    expect((db.prepare('SELECT COUNT(*) AS n FROM remote_run_wake').get() as { n: number }).n).toBe(0);
  });

  it('[ac:ac-wiersz-remote-run-sprzed-migracji-nie] [section:1o8ibyv6] the migration 008 writes `legacy` for every registry row with a thread from before it — none for a row without a thread; such a row is never observed', () => {
    const file = path.join(tmp, 'pre-2193.sqlite');
    const db = new Database(file);
    try {
      db.pragma('foreign_keys = ON');
      runWorkspaceMigrations(db, WORKSPACE_MIGRATIONS.slice(0, 7));
      insertRun(db, '01jold0000000000000000000a', ['t-old', 'app']);
      insertRun(db, '01jold0000000000000000000b');
      expect(runWorkspaceMigrations(db, WORKSPACE_MIGRATIONS.slice(0, 8))).toEqual(['008_remote_run_wake']);
      expect(runWorkspaceMigrations(db, WORKSPACE_MIGRATIONS.slice(0, 8))).toEqual([]);
      // The rest of the chain (009, 010) applies after it, touching no wake row.
      expect(runWorkspaceMigrations(db)).toEqual(['009_remote_run_progress', '010_workflow_run_queue_entry']);
      expect(db.prepare('SELECT run_id, result FROM remote_run_wake').all()).toEqual([{ run_id: '01jold0000000000000000000a', result: 'legacy' }]);
      const registry = remoteRunRegistry(() => db);
      expect(registry.listUnwoken()).toEqual([]);
      // A row with a thread written after the migration is observed.
      insertRun(db, '01jnew0000000000000000000a', ['t-new', 'app']);
      expect(registry.listUnwoken()).toEqual([{ runId: '01jnew0000000000000000000a', threadId: 't-new', threadProjectId: 'app' }]);
    } finally {
      db.close();
    }
  });

  it('[section:1o8ibyv6] [section:a7zq1uuk] the registry: threadOf gives the thread pair (both null without a thread, null without a row); insertWake writes once, never over a row and never without a registry row', () => {
    const db = openWorkspaceDb({ name: 'team', home: tmp });
    const registry = remoteRunRegistry(() => db);
    insertRun(db, '01jthread00000000000000000', ['t1', 'app']);
    insertRun(db, '01jwindow00000000000000000');
    expect(registry.threadOf('01jthread00000000000000000')).toEqual({ threadId: 't1', threadProjectId: 'app' });
    expect(registry.threadOf('01jwindow00000000000000000')).toEqual({ threadId: null, threadProjectId: null });
    expect(registry.threadOf('01jnone000000000000000000')).toBeNull();

    expect(registry.listUnwoken()).toEqual([{ runId: '01jthread00000000000000000', threadId: 't1', threadProjectId: 'app' }]);
    expect(registry.insertWake('01jthread00000000000000000', 'delivered')).toBe(true);
    expect(registry.insertWake('01jthread00000000000000000', 'thread-gone')).toBe(false);
    expect(registry.insertWake('01jnone000000000000000000', 'delivered')).toBe(false);
    expect(db.prepare('SELECT run_id, result FROM remote_run_wake').all()).toEqual([{ run_id: '01jthread00000000000000000', result: 'delivered' }]);
    expect(registry.listUnwoken()).toEqual([]);
  });
});

/**
 * 2.2.43 — M66 `666gobpq`, `be15nmos` (database-table `workflow-run-queue-entry`):
 * the register of the start queue in the workspace DB.
 */
describe('M66 workflow_run_queue_entry — the start queue register (database-table workflow-run-queue-entry)', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-wf-queue-'));
  });
  afterEach(() => {
    closeWorkspaceDbs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('[section:666gobpq] [entity:workflow-run-queue-entry] PRAGMA table_info matches the entity: id INTEGER PK AUTOINCREMENT, the run pair, the markers, created_at/updated_at TEXT NOT NULL DEFAULT datetime(\'now\'); no FK', () => {
    const db = openWorkspaceDb({ name: 'team', home: tmp });
    const cols = db.pragma('table_info(workflow_run_queue_entry)') as Array<{
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
      pk: number;
    }>;
    expect(cols.map((c) => ({ name: c.name, type: c.type, notnull: c.notnull, dflt: c.dflt_value, pk: c.pk }))).toEqual([
      { name: 'id', type: 'INTEGER', notnull: 0, dflt: null, pk: 1 },
      { name: 'run_project_id', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
      { name: 'run_id', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
      { name: 'workflow_project_id', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'kind', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
      { name: 'exit', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'exited_at', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'delivered_at', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
      { name: 'created_at', type: 'TEXT', notnull: 1, dflt: "datetime('now')", pk: 0 },
      { name: 'updated_at', type: 'TEXT', notnull: 1, dflt: "datetime('now')", pk: 0 },
    ]);
    expect(db.pragma('foreign_key_list(workflow_run_queue_entry)')).toEqual([]);
    const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'workflow_run_queue_entry'").get() as { sql: string }).sql;
    expect(sql).toMatch(/AUTOINCREMENT/);
  });

  it('[section:666gobpq] [entity:workflow-run-queue-entry] indexes: the partial unique (run_project_id, run_id) WHERE exit IS NULL and (exit, id)', () => {
    const db = openWorkspaceDb({ name: 'team', home: tmp });
    const indexes = (db.pragma('index_list(workflow_run_queue_entry)') as Array<{ name: string; unique: number; partial: number }>)
      .map((i) => ({ name: i.name, unique: i.unique, partial: i.partial }))
      .sort((a, b) => a.name.localeCompare(b.name));
    expect(indexes).toEqual([
      { name: 'idx_workflow_run_queue_entry_exit_id', unique: 0, partial: 0 },
      { name: 'uq_workflow_run_queue_entry_run_project_id_run_id', unique: 1, partial: 1 },
    ]);
    const cols = (name: string) => (db.pragma(`index_info(${name})`) as Array<{ name: string }>).map((c) => c.name);
    expect(cols('uq_workflow_run_queue_entry_run_project_id_run_id')).toEqual(['run_project_id', 'run_id']);
    expect(cols('idx_workflow_run_queue_entry_exit_id')).toEqual(['exit', 'id']);
  });

  it('[section:666gobpq] [entity:workflow-run-queue-entry] a run has at most one live entry; traces of exits without start may stand next to it; ids are FIFO and never reused', () => {
    const db = openWorkspaceDb({ name: 'team', home: tmp });
    const insert = db.prepare('INSERT INTO workflow_run_queue_entry (run_project_id, run_id, workflow_project_id, kind) VALUES (?, ?, ?, ?)');
    const first = Number(insert.run('app', 'r1', 'wf', 'start').lastInsertRowid);
    expect(() => insert.run('app', 'r1', null, 'resume')).toThrow(/UNIQUE/);
    // The same run id in another project is another run.
    insert.run('docs', 'r1', 'wf', 'start');
    db.prepare("UPDATE workflow_run_queue_entry SET exit = 'refused', exited_at = datetime('now') WHERE id = ?").run(first);
    const second = Number(insert.run('app', 'r1', null, 'resume').lastInsertRowid);
    expect(second).toBeGreaterThan(first);
    db.prepare('DELETE FROM workflow_run_queue_entry WHERE id = ?').run(second);
    const third = Number(insert.run('app', 'r2', 'wf', 'start').lastInsertRowid);
    expect(third).toBeGreaterThan(second);
    expect(() => db.prepare('INSERT INTO workflow_run_queue_entry (run_project_id, run_id) VALUES (?, ?)').run('app', 'r3')).toThrow(/NOT NULL/);
  });

  it('[section:8eat4b2c] [entity:workflow-run-queue-entry] a workspace DB from before (001–009) gets the table from ONE new entry 010; existing rows stay, and the ledger records 010 once', () => {
    const file = path.join(tmp, 'pre-2243.sqlite');
    const db = new Database(file);
    try {
      db.pragma('foreign_keys = ON');
      runWorkspaceMigrations(db, WORKSPACE_MIGRATIONS.slice(0, 9));
      db.prepare('INSERT INTO remote_run (run_id, host_id) VALUES (?, ?)').run('01jold00000000000000000000', 'host-a');
      expect(runWorkspaceMigrations(db)).toEqual(['010_workflow_run_queue_entry']);
      expect(runWorkspaceMigrations(db)).toEqual([]);
      expect(db.prepare('SELECT run_id FROM remote_run').all()).toEqual([{ run_id: '01jold00000000000000000000' }]);
      expect((db.prepare('SELECT COUNT(*) AS n FROM workflow_run_queue_entry').get() as { n: number }).n).toBe(0);
      const versions = (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{ version: string }>).map((r) => r.version);
      expect(versions).toEqual(WORKSPACE_MIGRATIONS.map((m) => m.version));
    } finally {
      db.close();
    }
  });
});
