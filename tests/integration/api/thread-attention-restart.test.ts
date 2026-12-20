import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PluginRegistryImpl } from '../../../src/server/core/plugin-host/registry.js';
import { loadBuiltinEnvelopes } from '../../../src/server/core/plugin-host/loader.js';
import { FileWatchRuntime } from '../../../src/server/fs/watcher.js';
import { WsGateway } from '../../../src/server/ws/gateway.js';
import { buildProjectContext, type ProjectContext } from '../../../src/server/workspace/project-context.js';
import { WorkspaceRegistry } from '../../../src/server/workspace/registry.js';
import { ATTENTION_GRACE_MS } from '../../../src/server/services/thread-attention.js';
import { bootstrapFixture } from '../../helpers/bootstrap-fixture.js';
import type { PluginLoadRecord } from '../../../src/server/core/plugin-host/loader.js';
import type { ProjectRecord } from '../../../src/server/workspace/types.js';
import type { WsEvent } from '../../../src/shared/types.js';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * M05 (`zyaxeyh8`, „Karencja”; `7jn1p21d`): the grace period lives only in the
 * memory of the project context. A REAL `buildProjectContext`: a person's
 * conversation settles, the context is disposed within the grace period (the
 * release of the context, as on a server restart), and no `thread:attention`
 * follows. A new context built on the same database after the "start" does not
 * restore the grace period either — still no emission — and the thread stays
 * unread on the list (`last_settled_at` > `last_read_at`). A positive control
 * then settles a fresh conversation in the new context and sees exactly one
 * emission for it, so the absence is attributable to the lost grace period.
 */
describe('[ac:ac-restart-serwera-w-karencji-nie-daje-e] a server restart within the grace period gives no thread:attention', () => {
  let home: string;
  let prevHome: string | undefined;
  let registry: WorkspaceRegistry;
  let pluginRegistry: PluginRegistryImpl;
  let pluginRecords: PluginLoadRecord[];
  let httpServer: http.Server;
  let gateway: WsGateway;
  let watchRuntime: FileWatchRuntime;
  let project: ProjectRecord;
  const contexts: ProjectContext[] = [];
  const attentionEvents: WsEvent[] = [];

  const build = async (): Promise<ProjectContext> => {
    const ctx = await buildProjectContext({
      registry,
      pluginRegistry,
      pluginRecords,
      frontendBase: { workspacePackages: [], envelopes: [], resolveWorkspaceRoot: () => null },
      workspace: registry.getWorkspace('default')!,
      projectId: project.id,
      cwd: project.cwd,
      gateway,
      watchRuntime,
      mode: 'prod',
    });
    contexts.push(ctx);
    return ctx;
  };

  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-m05-attention-restart-'));
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = path.join(home, 'registry');
    registry = new WorkspaceRegistry(process.env.C4S_HOME);
    const workspace = registry.selectOrCreate({ name: 'default' });
    project = bootstrapFixture(registry, workspace, path.join(home, 'project')).project;
    pluginRegistry = new PluginRegistryImpl();
    pluginRecords = (await loadBuiltinEnvelopes(pluginRegistry)).records;
    httpServer = http.createServer();
    gateway = new WsGateway(httpServer, () => true);
    const emit = gateway.emit.bind(gateway);
    vi.spyOn(gateway, 'emit').mockImplementation((event, address) => {
      if (event.kind === 'thread:attention') attentionEvents.push(event);
      emit(event, address);
    });
    watchRuntime = new FileWatchRuntime({ broadcaster: { broadcast: () => {} } });
  }, 60_000);

  afterAll(async () => {
    for (const ctx of contexts) {
      if (ctx.db.handle.open) await ctx.dispose();
    }
    vi.restoreAllMocks();
    await watchRuntime.close();
    await gateway.close();
    httpServer.close();
    if (prevHome === undefined) delete process.env.C4S_HOME;
    else process.env.C4S_HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('settle, dispose of the project context within the grace period: no emission after 3 s; a new context on the same db emits nothing and the thread stays unread', async () => {
    const first = await build();
    await first.bootSettled;
    const chat = first.agentTurnDeps!.chatService;

    // A person's conversation, read once before its turn settles.
    const thread = chat.createThread('Conversation cut by a restart');
    chat.markThreadRead(thread.id);
    await sleep(10);
    // The turn settles: the grace period starts in this context's memory.
    chat.settleTurn(thread.id);

    // 1 s into the grace period the context is released (the server restarts).
    await sleep(1000);
    await first.dispose();
    expect(first.db.handle.open).toBe(false);

    // The grace period would have ended: nothing was emitted.
    await sleep(ATTENTION_GRACE_MS);
    expect(attentionEvents).toEqual([]);

    // The new context after the start, on the same database.
    const second = await build();
    await second.bootSettled;
    expect(path.resolve(second.db.handle.name)).toBe(path.resolve(first.db.handle.name));
    await sleep(ATTENTION_GRACE_MS + 500);
    expect(attentionEvents).toEqual([]);

    // The thread stays unread on the list.
    const row = second.db.handle
      .prepare(
        `SELECT t.last_settled_at, r.last_read_at FROM chat_thread t
           LEFT JOIN chat_thread_read r ON r.thread_id = t.id WHERE t.id = ?`,
      )
      .get(thread.id) as { last_settled_at: string | null; last_read_at: string | null };
    expect(row.last_settled_at).not.toBeNull();
    expect(row.last_read_at).not.toBeNull();
    expect(row.last_settled_at! > row.last_read_at!).toBe(true);

    // Positive control: the same path in the new context DOES emit once its
    // grace period runs to the end — so the absence above comes from the grace
    // period lost with the disposed context, not from a broken emission path.
    const secondChat = second.agentTurnDeps!.chatService;
    const control = secondChat.createThread('Conversation settled after the restart');
    secondChat.markThreadRead(control.id);
    await sleep(10);
    secondChat.settleTurn(control.id);
    await sleep(ATTENTION_GRACE_MS + 500);
    expect(attentionEvents).toHaveLength(1);
    const [emitted] = attentionEvents as Array<Extract<WsEvent, { kind: 'thread:attention' }>>;
    expect(emitted.threadId).toBe(control.id);
    expect(attentionEvents.some((e) => e.kind === 'thread:attention' && e.threadId === thread.id)).toBe(false);

    await second.dispose();
  }, 60_000);
});
