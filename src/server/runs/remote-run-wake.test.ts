import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeWorkspaceDbs, openWorkspaceDb } from '../db/workspace-db.js';
import { remoteRunRegistry, type RemoteRunRegistry } from './remote-run-registry.js';
import {
  REMOTE_RUN_WAKE_INTERVAL_MS,
  RemoteRunWakeObserver,
  remoteRunWakeEventKey,
  wakeResultOf,
  type RemoteRunWakeDeps,
} from './remote-run-wake.js';
import { RunReadError, type GetRunResult } from './run-read.js';
import { renderDispatchMessage, type DispatchMessageContent } from '../services/dispatch-message.js';
import type { DispatchDeliveryResult, Dispatcher } from '../services/dispatch-delivery.js';

/**
 * 2.1.193 — M55 `unpryb0o` („Obserwator Remote Runów zleconych z wątku”), `1o8ibyv6`, L10
 * `yopfnuxs`: the observer that brings the end of a Remote Run ordered from a thread back to that
 * thread as a dispatch message (M05 `7eom6hnt`), over the real Runs registry and its wake table, a
 * stub of the `get_run` read and a recording delivery.
 */

const RUN = '01jb3k9x7q2m4n5p6r8s0t1v2w';
const WINDOW_RUN = '01jwindow00000000000000000';

type Delivery = { dispatcher: Dispatcher; eventKey: string; content: DispatchMessageContent };

describe('RemoteRunWakeObserver (M55 unpryb0o)', () => {
  let tmp: string;
  let registry: RemoteRunRegistry;
  let deliveries: Delivery[];
  let deliverResult: DispatchDeliveryResult;
  let read: (runId: string) => Promise<GetRunResult>;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-remote-run-wake-'));
    const db = openWorkspaceDb({ name: 'ws', home: tmp });
    registry = remoteRunRegistry(() => db);
    deliveries = [];
    deliverResult = 'turn';
    read = async () => ({ runId: RUN, state: 'running' }) as unknown as GetRunResult;
    registry.insert({
      runId: RUN,
      hostId: 'h_a',
      threadId: 't-orderer',
      threadProjectId: 'app',
      projectId: 'docs',
      workflow: 'plan-execution',
      artifactKind: 'plans',
      artifactProjectId: 'docs',
      artifactPath: 'p1.md',
      taskVersion: 1,
    });
    // Ordered from a window: no thread, never observed.
    registry.insert({ runId: WINDOW_RUN, hostId: 'h_a' });
  });

  afterEach(() => {
    closeWorkspaceDbs();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const deps = (over: Partial<RemoteRunWakeDeps> = {}): RemoteRunWakeDeps => ({
    registry: () => registry,
    readRun: (runId) => read(runId),
    deliver: (dispatcher, eventKey, content) => {
      deliveries.push({ dispatcher, eventKey, content });
      return deliverResult;
    },
    ...over,
  });
  const finished = (handoff: Record<string, unknown>, outcome = 'partial') =>
    (async () => ({ runId: RUN, state: 'finished', outcome, handoff }) as unknown as GetRunResult);

  it('[ac:ac-remote-run-zlecony-z-watku-po-finishe] [section:unpryb0o] a Remote Run ordered from a thread, once `finished`, delivers a message to that thread under `remote-run:<runId>:finished`, then writes `delivered` and is not asked again', async () => {
    read = finished({ runState: 'waiting', summary: 'Take A or B?' });
    const readRun = vi.fn((runId: string) => read(runId));
    const observer = new RemoteRunWakeObserver(deps({ readRun }));
    await observer.cycle();
    expect(readRun).toHaveBeenCalledTimes(1);
    expect(readRun).toHaveBeenCalledWith(RUN);
    expect(deliveries).toHaveLength(1);
    const [d] = deliveries;
    expect(d!.dispatcher).toEqual({ project: 'app', threadId: 't-orderer' });
    expect(d!.eventKey).toBe(`remote-run:${RUN}:finished`);
    expect(d!.eventKey).toBe(remoteRunWakeEventKey(RUN));
    expect(d!.content).toMatchObject({
      sourceKind: 'remote-run',
      project: 'docs',
      runId: RUN,
      workflow: 'plan-execution',
      artifact: 'p1.md',
      state: 'finished',
      outcome: 'partial',
      runState: 'waiting',
      question: 'Take A or B?',
      answerHint: { tool: 'run_remote', parameters: { fromRunId: RUN } },
    });
    const message = renderDispatchMessage(d!.content);
    expect(message).toContain('Question: Take A or B?');
    expect(message).toContain('run_remote');
    expect(registry.listUnwoken()).toEqual([]);
    await observer.cycle();
    expect(readRun).toHaveBeenCalledTimes(1);
    expect(deliveries).toHaveLength(1);
  });

  it('[section:unpryb0o] a finished run not waiting carries the report\'s summary, no question', async () => {
    read = finished({ runState: 'done', summary: 'All 6 done.' }, 'done');
    await new RemoteRunWakeObserver(deps()).cycle();
    expect(deliveries[0]!.content).toMatchObject({ outcome: 'done', runState: 'done', reportSummary: 'All 6 done.' });
    expect(deliveries[0]!.content).not.toHaveProperty('question');
  });

  it('[section:unpryb0o] any state other than `finished`, an unreachable host and another refusal write nothing: the row comes back next cycle', async () => {
    const observer = new RemoteRunWakeObserver(deps());
    await observer.cycle();
    read = async () => {
      throw new RunReadError('RUN_HOST_UNREACHABLE', 'unreachable');
    };
    await observer.cycle();
    read = async () => {
      throw new Error('boom');
    };
    await observer.cycle();
    expect(deliveries).toEqual([]);
    expect(registry.listUnwoken().map((r) => r.runId)).toEqual([RUN]);
  });

  it('[section:unpryb0o] a read ending RUN_UNTRACEABLE or RUN_UNKNOWN delivers the unknown state under the same key', async () => {
    read = async () => {
      throw new RunReadError('RUN_UNTRACEABLE', 'gone');
    };
    await new RemoteRunWakeObserver(deps()).cycle();
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]!.eventKey).toBe(`remote-run:${RUN}:finished`);
    expect(deliveries[0]!.content).toMatchObject({ sourceKind: 'remote-run', runId: RUN, state: 'unknown', answerHint: null });
    expect(registry.listUnwoken()).toEqual([]);
  });

  it('[section:1o8ibyv6] `not-ready` writes nothing; `thread-gone` writes `thread-gone`; `turn`, `queued`, `held` and `duplicate` write `delivered`', async () => {
    expect(wakeResultOf('not-ready')).toBeNull();
    expect(wakeResultOf('thread-gone')).toBe('thread-gone');
    for (const r of ['turn', 'queued', 'held', 'duplicate'] as const) expect(wakeResultOf(r), r).toBe('delivered');

    read = finished({ runState: 'interrupted', summary: 'Stopped.' });
    deliverResult = 'not-ready';
    const observer = new RemoteRunWakeObserver(deps());
    await observer.cycle();
    expect(registry.listUnwoken().map((r) => r.runId)).toEqual([RUN]);
    deliverResult = 'thread-gone';
    await observer.cycle();
    expect(registry.listUnwoken()).toEqual([]);
    const db = openWorkspaceDb({ name: 'ws', home: tmp });
    expect(db.prepare('SELECT run_id, result FROM remote_run_wake').all()).toEqual([{ run_id: RUN, result: 'thread-gone' }]);
  });

  it('[ac:ac-restart-mastera-w-trakcie-remote-runu] [section:unpryb0o] a restart of the master during a Remote Run loses no delivery: everything lies in the registry and the wake table, and a retry after a crash is the delivery\'s `duplicate`', async () => {
    // Before the restart: the run is still going — nothing written.
    const before = new RemoteRunWakeObserver(deps());
    await before.cycle();
    before.close();
    expect(deliveries).toEqual([]);
    // After the restart: a new observer over the same registry finds the row and delivers it.
    read = finished({ runState: 'done', summary: 'Done.' }, 'done');
    await new RemoteRunWakeObserver(deps()).cycle();
    expect(deliveries).toHaveLength(1);
    expect(registry.listUnwoken()).toEqual([]);
  });

  it('[ac:ac-restart-mastera-w-trakcie-remote-runu] a crash between the delivery and the wake row: the next cycle delivers again, M05 answers `duplicate`, and the row is written', async () => {
    read = finished({ runState: 'done', summary: 'Done.' }, 'done');
    const crashing = new RemoteRunWakeObserver(
      deps({
        deliver: (dispatcher, eventKey, content) => {
          deliveries.push({ dispatcher, eventKey, content });
          throw new Error('crash after the delivery');
        },
      }),
    );
    await crashing.cycle();
    expect(registry.listUnwoken().map((r) => r.runId)).toEqual([RUN]);
    deliverResult = 'duplicate';
    await new RemoteRunWakeObserver(deps()).cycle();
    expect(deliveries.map((d) => d.eventKey)).toEqual([remoteRunWakeEventKey(RUN), remoteRunWakeEventKey(RUN)]);
    expect(registry.listUnwoken()).toEqual([]);
  });

  it('[ac:ac-wiersz-remote-run-sprzed-migracji-nie] a registry row with a `legacy` wake is never asked for nor delivered', async () => {
    const db = openWorkspaceDb({ name: 'ws', home: tmp });
    db.prepare("INSERT INTO remote_run_wake (run_id, result) VALUES (?, 'legacy')").run(RUN);
    read = finished({ runState: 'done', summary: 'Done.' }, 'done');
    const readRun = vi.fn((runId: string) => read(runId));
    await new RemoteRunWakeObserver(deps({ readRun })).cycle();
    expect(readRun).not.toHaveBeenCalled();
    expect(deliveries).toEqual([]);
  });

  it('[section:yopfnuxs] without a registry (no home) nothing is observed', async () => {
    const readRun = vi.fn((runId: string) => read(runId));
    await new RemoteRunWakeObserver(deps({ registry: () => null, readRun })).cycle();
    expect(readRun).not.toHaveBeenCalled();
  });

  it('[section:yopfnuxs] [section:unpryb0o] start runs a cycle at once and then one per interval (60 s by default); close releases it', async () => {
    expect(REMOTE_RUN_WAKE_INTERVAL_MS).toBe(60_000);
    const readRun = vi.fn((runId: string) => read(runId));
    const observer = new RemoteRunWakeObserver(deps({ readRun, intervalMs: 10 }));
    observer.start();
    await vi.waitFor(() => expect(readRun.mock.calls.length).toBeGreaterThanOrEqual(2));
    observer.close();
    await new Promise((r) => setTimeout(r, 30));
    const calls = readRun.mock.calls.length;
    await new Promise((r) => setTimeout(r, 50));
    expect(readRun.mock.calls.length).toBe(calls);
    // A closed observer does not start again.
    observer.start();
    await new Promise((r) => setTimeout(r, 30));
    expect(readRun.mock.calls.length).toBe(calls);
  });
});
