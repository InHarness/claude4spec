import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildC4sToolsServer } from './c4s-tools.js';
import { runAsk_cli } from '../../bin/c4s/commands/ask.js';
import { parseArgs } from '../../bin/c4s/args.js';
import { WorkspaceRegistry } from '../workspace/registry.js';
import { consultationContextType } from '../services/context-types/registry.js';
import { startConsultationPeer, type ConsultationPeer } from '../../../tests/helpers/consultation-peer.js';
import type { CellMode } from '../../shared/project-types.js';
import type { AccessConfig } from '../config.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';
import { createCrossProjectReader, type ProjectAddressingDeps } from '../workspace/project-addressing.js';
import type { ProjectRecord } from '../workspace/types.js';

/**
 * 2.1.88 (M11 `m11dcore`) — the two consultation transports run one engine
 * (`runAgent`) against a live peer: real thread routes and store; only the
 * agent turn is mocked. Neither transport writes a context-type value: the
 * peer founds the thread through the consultation entry.
 */
const turnMock = vi.hoisted(() =>
  vi.fn(async (_deps: unknown, input: { thread: { id: string } }) => ({
    threadId: input.thread.id,
    answer: 'POST /api/things returns 201 with the created thing.',
    messages: [{ role: 'assistant', content: 'POST /api/things returns 201 with the created thing.' }],
  })),
);
vi.mock('../routes/agent-turn.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../routes/agent-turn.js')>();
  return { ...actual, runAgentTurn: turnMock };
});

describe('c4s-tools.ask and c4s ask — one engine, the consultation entry (2.1.88)', () => {
  let home: string;
  let prevHome: string | undefined;
  let peer: ConsultationPeer;
  let workspace: string;

  beforeEach(async () => {
    turnMock.mockClear();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-consult-home-'));
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = home;
    peer = await startConsultationPeer({ projectId: 'peer' });
    // The peer registered in a workspace whose local address is the live server.
    const registry = new WorkspaceRegistry(home);
    const ws = registry.selectOrCreate({ name: 'ws-peer', port: peer.port });
    workspace = ws.name;
    const record = registry.registerProject(ws, path.join(home, 'projects', 'peer'));
    expect(record.id).toBe(peer.projectId);
  });
  afterEach(async () => {
    await peer.close();
    if (prevHome === undefined) delete process.env.C4S_HOME;
    else process.env.C4S_HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  async function mcpAsk(args: Record<string, unknown>): Promise<{ isError: boolean; body: Record<string, unknown> }> {
    const { server } = buildC4sToolsServer(workspace);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const res = await client.callTool({ name: 'ask', arguments: args });
    const text = (res.content as Array<{ text: string }>)[0]!.text;
    return { isError: res.isError === true, body: JSON.parse(text) as Record<string, unknown> };
  }

  async function cliAsk(message: string): Promise<Record<string, unknown>> {
    const out: string[] = [];
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
      out.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
    try {
      await runAsk_cli(parseArgs(['ask', message, '--project', peer.projectId, '--workspace', workspace]));
    } finally {
      spy.mockRestore();
    }
    return JSON.parse(out.join('')) as Record<string, unknown>;
  }

  it('[ac:ac-mcp-tool-c4s-tools-ask-z-minimalnym-ws] `{ message, project }` returns `{ threadId, answer }` exactly like `c4s ask "msg" --project <id>`', async () => {
    const viaMcp = await mcpAsk({ message: 'What does POST /api/things return?', project: peer.projectId });
    expect(viaMcp.isError).toBe(false);
    const viaCli = await cliAsk('What does POST /api/things return?');

    const [mcpThread, cliThread] = peer.threads();
    expect(viaMcp.body).toEqual({ threadId: mcpThread!.id, answer: 'POST /api/things returns 201 with the created thing.' });
    expect(viaCli).toEqual({ threadId: cliThread!.id, answer: 'POST /api/things returns 201 with the created thing.' });
    // Same shape, same answer; each call founded its own consultation thread in
    // the same value — the one the peer's registry gives the consultation entry.
    expect(Object.keys(viaMcp.body).sort()).toEqual(Object.keys(viaCli).sort());
    expect(viaMcp.body.answer).toBe(viaCli.answer);
    for (const row of [mcpThread!, cliThread!]) {
      expect(row.context_type).toBe(consultationContextType());
      expect(row.consultation).toBe(1);
    }
  });

  it('[entity:c4s-tools-ask] a peer without a `Wejście: konsultacja` value refuses with PROJECT_WITHOUT_CONSULTATION, as the logic states', async () => {
    await peer.close();
    // No value of this registry carries `Wejście: konsultacja` (not `ask`, nor — since
    // 2.1.151, M74 — `codebase_chat`; the retired `brief` is no registry value at all).
    peer = await startConsultationPeer({ projectId: 'peer', contextTypes: ['chat', 'patch'] });
    const registry = new WorkspaceRegistry(home);
    // Re-point the workspace at the new server.
    registry.registerProject(
      registry.selectOrCreate({ name: 'ws-peer-2', port: peer.port }),
      path.join(home, 'projects2', 'peer'),
    );
    workspace = 'ws-peer-2';

    const res = await mcpAsk({ message: 'q', project: peer.projectId });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('PROJECT_WITHOUT_CONSULTATION');
    expect(peer.threads()).toHaveLength(0);
    expect(turnMock).not.toHaveBeenCalled();
  });

  it('[ac:ac-narzedzie-mcp-ask-na-projekt-typu-cod] MCP `ask` on a codebase-type project passes the health-check and founds a thread (create-thread)', async () => {
    await peer.close();
    // A codebase project's config read: the identity triple and `onboarding`,
    // none of the `pages`-gated keys (`roots`, `writingStyle`, `language`).
    peer = await startConsultationPeer({
      projectId: 'peer',
      configBody: { name: 'peer', $schemaVersion: 4, configHash: 'sha256:codebase', onboarding: { completed: true } },
    });
    const registry = new WorkspaceRegistry(home);
    registry.registerProject(
      registry.selectOrCreate({ name: 'ws-codebase', port: peer.port }),
      path.join(home, 'projects-codebase', 'peer'),
    );
    workspace = 'ws-codebase';

    const res = await mcpAsk({ message: 'Where is the config route?', project: peer.projectId });
    // Not refused by the health-check …
    expect(res.isError).toBe(false);
    expect(res.body.code).toBeUndefined();
    // … and the peer founded exactly one thread, the one the answer names.
    const threads = peer.threads();
    expect(threads).toHaveLength(1);
    expect(res.body.threadId).toBe(threads[0]!.id);
    expect(turnMock).toHaveBeenCalledTimes(1);
  });
});

/**
 * 2.2.8 — criterion 5.6-05 (M11 `m11askdsc`, `m11krit0`; M77 `tz2eshcu`,
 * `q7663nq1`, `3wkpfj2n`): consulting a project excluded by a `deny` entry for
 * `consultations:dispatch` ends with ACCESS_DENIED, and no thread is founded at
 * the peer. The MCP tool is wired as the turn wires it — its admission is the
 * real access evaluation over the caller's own relation (the `access` key of
 * its config; the peer gets no entry) — against a live peer with a consultation
 * value, so the refusal can only be the caller's.
 */
describe('c4s-tools.ask toward a peer excluded by a deny entry (2.2.8, criterion 5.6-05)', () => {
  let home: string;
  let prevHome: string | undefined;
  let peer: ConsultationPeer;
  let workspace: string;

  const record = (id: string): ProjectRecord => ({ id, cwd: `/projects/${id}`, projectType: 'spec' });
  const capabilitiesOfCopy = () => projectCapabilitySet(['pages', 'entities']);
  /** The caller A, in the peer's workspace, with `consultations:dispatch` toward others in `mode`. */
  const callerDeps = (mode: CellMode, access?: AccessConfig): ProjectAddressingDeps => ({
    currentProjectId: 'A',
    currentCapabilities: capabilitiesOfCopy(),
    currentOthers: { 'consultations:dispatch': mode },
    readAccess: () => access,
    workspaceProjects: () => [record('A'), record(peer.projectId), record('other')],
    capabilitiesOfCopy,
  });

  beforeEach(async () => {
    turnMock.mockClear();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-consult-deny-'));
    prevHome = process.env.C4S_HOME;
    process.env.C4S_HOME = home;
    peer = await startConsultationPeer({ projectId: 'peer' });
    const registry = new WorkspaceRegistry(home);
    const ws = registry.selectOrCreate({ name: 'ws-peer', port: peer.port });
    workspace = ws.name;
    expect(registry.registerProject(ws, path.join(home, 'projects', 'peer')).id).toBe(peer.projectId);
  });
  afterEach(async () => {
    await peer.close();
    if (prevHome === undefined) delete process.env.C4S_HOME;
    else process.env.C4S_HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  async function askAs(
    deps: ProjectAddressingDeps,
    args: Record<string, unknown>,
  ): Promise<{ isError: boolean; body: Record<string, unknown> }> {
    const reader = createCrossProjectReader(deps);
    const { server } = buildC4sToolsServer(workspace, {
      admitConsultation: (project, outsideWorkspace) => reader.admitConsultation(project, undefined, { outsideWorkspace }),
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const res = await client.callTool({ name: 'ask', arguments: args });
    const text = (res.content as Array<{ text: string }>)[0]!.text;
    return { isError: res.isError === true, body: JSON.parse(text) as Record<string, unknown> };
  }

  it('[section:m11krit0] [section:q7663nq1] [section:3wkpfj2n] a deny entry for consultations:dispatch → ACCESS_DENIED with details, and the peer founds no thread', async () => {
    const res = await askAs(callerDeps('open', { [peer.projectId]: { deny: ['consultations:dispatch'] } }), {
      message: 'q',
      project: peer.projectId,
    });
    expect(res.isError).toBe(true);
    expect(res.body.code).toBe('ACCESS_DENIED');
    expect(res.body.details).toMatchObject({ level: 2, cell: 'consultations:dispatch', target: peer.projectId });
    expect(peer.threads()).toHaveLength(0);
    expect(turnMock).not.toHaveBeenCalled();
  });

  it('[section:q7663nq1] the same peer without the deny entry — or with it for another target — is consulted and founds its thread', async () => {
    const open = await askAs(callerDeps('open'), { message: 'q', project: peer.projectId });
    expect(open.isError).toBe(false);
    const otherTarget = await askAs(callerDeps('open', { other: { deny: ['consultations:dispatch'] } }), {
      message: 'q',
      project: peer.projectId,
    });
    expect(otherTarget.isError).toBe(false);
    expect(peer.threads()).toHaveLength(2);
    expect(turnMock).toHaveBeenCalledTimes(2);
  });

  it('[section:q7663nq1] a `"*"` deny entry excludes the peer too: ACCESS_DENIED, no thread', async () => {
    const res = await askAs(callerDeps('open', { '*': { deny: ['consultations:dispatch'] } }), {
      message: 'q',
      project: peer.projectId,
    });
    expect(res.body.code).toBe('ACCESS_DENIED');
    expect(peer.threads()).toHaveLength(0);
    expect(turnMock).not.toHaveBeenCalled();
  });

  it('[section:3wkpfj2n] a continuation (`threadId`) is refused the same way: the peer\'s thread gets no turn', async () => {
    const first = await askAs(callerDeps('open'), { message: 'q', project: peer.projectId });
    expect(first.isError).toBe(false);
    turnMock.mockClear();
    const res = await askAs(callerDeps('open', { [peer.projectId]: { deny: ['consultations:dispatch'] } }), {
      message: 'again',
      project: peer.projectId,
      threadId: first.body.threadId,
    });
    expect(res.body.code).toBe('ACCESS_DENIED');
    expect(peer.threads()).toHaveLength(1);
    expect(turnMock).not.toHaveBeenCalled();
  });
});
