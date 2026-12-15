import { afterEach, describe, expect, it } from 'vitest';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SUPERVISOR_TIMINGS } from '../runner-hosts/supervisor.js';
import { ManualClock, until } from '../../../tests/helpers/runner-host-stub.js';
import {
  createGetRunForListOverHttp,
  RUN_CALL_TIMEOUT_MS,
  type RunnerRunOutcome,
} from './runner-runs-client.js';

/**
 * `getRunForListOverHttp` — `GET /runs/{runId}` for the list of Runs, bounded
 * like the supervisor's single request (M54 `tc3bz2eq`): connection 2 s,
 * status and headers 3 s, body 3 s; the secret boundary (`qc6t2y7m`) as in
 * the other Runs calls. Hosts are local HTTP servers on ephemeral ports;
 * timeouts run on a `ManualClock`, never real waiting.
 */

const TOKEN = 'c4sm_Q1w2E3r4T5y6U7i8O9p0AsDfGhJkL';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

interface TestServer {
  url: string;
  requests: Array<{ method: string; path: string; headers: http.IncomingHttpHeaders }>;
  handler: Handler;
}

describe('getRunForListOverHttp', () => {
  const servers: http.Server[] = [];

  const serve = async (handler: Handler): Promise<TestServer> => {
    const ts: TestServer = { url: '', requests: [], handler };
    const server = http.createServer((req, res) => {
      ts.requests.push({ method: req.method ?? '', path: req.url ?? '', headers: req.headers });
      ts.handler(req, res);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    ts.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return ts;
  };

  const track = (p: Promise<RunnerRunOutcome>) => {
    const state: { outcome: RunnerRunOutcome | null } = { outcome: null };
    void p.then((o) => {
      state.outcome = o;
    });
    return state;
  };

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('uses the supervisor timings, not the 15 s budget of get_run and cancel_run', () => {
    expect(SUPERVISOR_TIMINGS.connectMs).toBe(2_000);
    expect(SUPERVISOR_TIMINGS.headersMs).toBe(3_000);
    expect(RUN_CALL_TIMEOUT_MS).toBe(15_000);
  });

  it('reads GET /runs/{runId} with the token only in Authorization and gives `ok` with the parsed body', async () => {
    const run = { runId: 'r 1', state: 'running' };
    const ts = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(run));
    });
    const outcome = await createGetRunForListOverHttp()({ url: ts.url, token: TOKEN }, 'r 1');
    expect(outcome).toEqual({ kind: 'ok', status: 200, body: run });
    expect(ts.requests).toHaveLength(1);
    expect(ts.requests[0]!.method).toBe('GET');
    expect(ts.requests[0]!.path).toBe('/runs/r%201');
    expect(ts.requests[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(ts.requests[0]!.path).not.toContain(TOKEN);
  });

  it('reads a body larger than a HostInfo in full', async () => {
    const run = { runId: 'r1', state: 'done', handoff: { summary: 'x'.repeat(200_000) } };
    const ts = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(run));
    });
    const outcome = await createGetRunForListOverHttp()({ url: ts.url, token: TOKEN }, 'r1');
    expect(outcome).toEqual({ kind: 'ok', status: 200, body: run });
  });

  it('a body that is not JSON gives `ok` with a null body, as today', async () => {
    const ts = await serve((_req, res) => {
      res.writeHead(200);
      res.end('not json');
    });
    expect(await createGetRunForListOverHttp()({ url: ts.url, token: TOKEN }, 'r1')).toEqual({ kind: 'ok', status: 200, body: null });
  });

  it('no TCP connection within 2 s gives `network`', async () => {
    const ts = await serve((_req, res) => res.end('{}'));
    const clock = new ManualClock();
    // The timers are set synchronously when the request goes out, before the socket can connect.
    const state = track(createGetRunForListOverHttp(clock)({ url: ts.url, token: TOKEN }, 'r1'));
    expect(clock.pending().map((t) => t.ms).sort((a, b) => a - b)).toEqual([2_000, 3_000]);
    // No await in between: the socket cannot connect before the bound passes.
    clock.advance(1_999);
    expect(clock.pending().map((t) => t.ms).sort((a, b) => a - b)).toEqual([2_000, 3_000]);
    clock.advance(1);
    await until(() => state.outcome !== null, 5_000, 'outcome');
    expect(state.outcome).toEqual({ kind: 'network', message: 'no TCP connection within 2 s' });
  });

  it('no status and headers within 3 s of sending gives `network`', async () => {
    const ts = await serve(() => {}); // holds the request without an answer
    const clock = new ManualClock();
    const state = track(createGetRunForListOverHttp(clock)({ url: ts.url, token: TOKEN }, 'r1'));
    await until(() => ts.requests.length === 1, 5_000, 'request');
    // Connected: only the headers bound is left.
    await until(() => clock.pending().length === 1, 5_000, 'connect timer cleared');
    expect(clock.pending()[0]!.ms).toBe(3_000);
    clock.advance(2_999);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(state.outcome).toBeNull();
    clock.advance(1);
    await until(() => state.outcome !== null, 5_000, 'outcome');
    expect(state.outcome).toEqual({ kind: 'network', message: 'no response status and headers within 3 s' });
  });

  it('a body that does not arrive within 3 s of the headers gives `network`', async () => {
    let held: ServerResponse | null = null;
    const ts = await serve((_req, res) => {
      held = res;
    });
    const clock = new ManualClock();
    const state = track(createGetRunForListOverHttp(clock)({ url: ts.url, token: TOKEN }, 'r1'));
    await until(() => held !== null, 5_000, 'request');
    await until(() => clock.pending().length === 1, 5_000, 'connect timer cleared');
    const headersTimer = clock.pending()[0]!.id;
    const res = held as unknown as ServerResponse;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write('{"runId":');
    await until(() => clock.pending().length === 1 && clock.pending()[0]!.id !== headersTimer, 5_000, 'body timer');
    expect(clock.pending()[0]!.ms).toBe(3_000);
    clock.advance(2_999);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(state.outcome).toBeNull();
    clock.advance(1);
    await until(() => state.outcome !== null, 5_000, 'outcome');
    expect(state.outcome).toEqual({ kind: 'network', message: 'the response body did not arrive within 3 s' });
  });

  it('no connection at all gives `network`', async () => {
    const ts = await serve(() => {});
    const url = ts.url;
    const server = servers.pop()!;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const outcome = await createGetRunForListOverHttp()({ url, token: TOKEN }, 'r1');
    expect(outcome.kind).toBe('network');
  });

  it('maps error bodies like today: run_not_found, not_found, unauthenticated', async () => {
    let answer: { status: number; body: unknown } = { status: 404, body: { code: 'run_not_found', message: 'No such run.' } };
    const ts = await serve((_req, res) => {
      res.writeHead(answer.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(answer.body));
    });
    const call = createGetRunForListOverHttp();
    expect(await call({ url: ts.url, token: TOKEN }, 'r1')).toEqual({
      kind: 'error',
      status: 404,
      error: { code: 'run_not_found', message: 'No such run.', field: null },
    });
    answer = { status: 404, body: { code: 'not_found', message: 'Not found.' } };
    expect(await call({ url: ts.url, token: TOKEN }, 'r1')).toEqual({
      kind: 'error',
      status: 404,
      error: { code: 'not_found', message: 'Not found.', field: null },
    });
    answer = { status: 401, body: { code: 'unauthenticated', message: 'Missing or invalid master token.' } };
    expect(await call({ url: ts.url, token: TOKEN }, 'r1')).toEqual({
      kind: 'error',
      status: 401,
      error: { code: 'unauthenticated', message: 'Missing or invalid master token.', field: null },
    });
  });

  it('redacts the token from an error body message', async () => {
    const ts = await serve((_req, res) => {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 'internal', message: `boom with ${TOKEN} inside` }));
    });
    const outcome = await createGetRunForListOverHttp()({ url: ts.url, token: TOKEN }, 'r1');
    expect(outcome).toEqual({ kind: 'error', status: 500, error: { code: 'internal', message: 'boom with [redacted] inside', field: null } });
    expect(JSON.stringify(outcome)).not.toContain(TOKEN);
  });

  it('does not follow a redirect: a 3xx is an answer, nothing goes to its Location', async () => {
    const target = await serve((_req, res) => res.end('{}'));
    const ts = await serve((_req, res) => {
      res.writeHead(302, { location: `${target.url}/runs/r1` });
      res.end();
    });
    const outcome = await createGetRunForListOverHttp()({ url: ts.url, token: TOKEN }, 'r1');
    expect(outcome.kind).toBe('error');
    expect(outcome.kind === 'error' ? outcome.status : null).toBe(302);
    expect(target.requests).toHaveLength(0);
  });
});
