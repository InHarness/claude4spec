#!/usr/bin/env node
/**
 * Before/after measurement of the two workspace run lists (brief 2026-12-15,
 * "Pomiar przed/po"): `GET /api/workspace/runs` (M55 `list_runs`) and
 * `GET /api/workspace/workflow-runs` (the "Workflow runs" tab).
 *
 * Against a server already running locally on the same workspace:
 *
 *   node scripts/measure-workspace-runs.mjs --port=<port> [--repeats=5] [--warmup=1] \
 *     [--runs-dir=.claude4spec/workflow-runs]
 *
 * Per endpoint: one warming request (not counted), then `repeats` timed
 * requests and their median. The time is curl's `%{time_total}`, exactly as in
 * the brief (`curl -s -o /dev/null -w '%{time_total}'`); without curl on PATH it
 * falls back to the wall time of `fetch` and says so in `timer`.
 *
 * Context written beside the times, for the change description:
 *   - `/api/workspace/runs`: `total` and the length of `data`, plus how many rows
 *     carry `resultSha` and how many a `readError` (by code);
 *   - `/api/workspace/workflow-runs`: the length of `data`;
 *   - per project of the workspace: the number of run files `*.json` in its
 *     workflow-runs directory (`<cwd>/<runs-dir>`, default
 *     `.claude4spec/workflow-runs`; `null` when the directory is absent);
 *   - every runner host with its supervisor `status` and `lastError` — a host
 *     that is not `connected` is the slow or switched-off host the brief asks about.
 *
 * Prints ONE JSON object on stdout. Exit code 0 on success, 2 when the server
 * does not answer or an endpoint answers with a non-2xx status.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * Reads `--name=value` or `--name value`. A flag given without a value (last
 * argument, or followed by another `--flag`) is refused with exit code 2
 * instead of silently falling back to the default.
 */
function option(name, fallback) {
  const args = process.argv.slice(2);
  const index = args.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (index === -1) return fallback;
  const hit = args[index];
  let raw;
  if (hit.includes('=')) {
    raw = hit.slice(hit.indexOf('=') + 1);
  } else {
    const next = args[index + 1];
    if (next === undefined || next.startsWith('--')) {
      process.stderr.write(`--${name} needs a value: --${name}=<value> or --${name} <value>\n`);
      process.exit(2);
    }
    raw = next;
  }
  if (raw === '') {
    process.stderr.write(`--${name} needs a non-empty value\n`);
    process.exit(2);
  }
  return typeof fallback === 'number' ? Number(raw) : raw;
}

const opts = {
  port: option('port', 0),
  base: option('base', ''),
  repeats: option('repeats', 5),
  warmup: option('warmup', 1),
  runsDir: option('runs-dir', path.join('.claude4spec', 'workflow-runs')),
};

const base = opts.base || (opts.port ? `http://localhost:${opts.port}` : '');
if (!base) {
  process.stderr.write('usage: node scripts/measure-workspace-runs.mjs --port=<port> [--repeats=5] [--warmup=1]\n');
  process.exit(2);
}
if (!Number.isInteger(opts.repeats) || opts.repeats < 1 || !Number.isInteger(opts.warmup) || opts.warmup < 0) {
  process.stderr.write('--repeats must be a positive integer and --warmup a non-negative integer\n');
  process.exit(2);
}

function hasCurl() {
  try {
    execFileSync('curl', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
const curl = hasCurl();

/** Seconds of one request, as curl's `%{time_total}` (or fetch wall time). */
async function timeOnce(url) {
  if (curl) {
    const out = execFileSync('curl', ['-s', '-o', '/dev/null', '-w', '%{http_code} %{time_total}', url], {
      encoding: 'utf-8',
    });
    const [code, seconds] = out.trim().split(' ');
    if (!code.startsWith('2')) throw new Error(`${url} answered ${code}`);
    return Number(seconds);
  }
  const started = performance.now();
  const res = await fetch(url);
  await res.arrayBuffer();
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return (performance.now() - started) / 1000;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

async function measure(pathname) {
  const url = `${base}${pathname}`;
  for (let i = 0; i < opts.warmup; i += 1) await timeOnce(url);
  const samples = [];
  for (let i = 0; i < opts.repeats; i += 1) samples.push(await timeOnce(url));
  return { url, samplesSeconds: samples, medianSeconds: median(samples) };
}

async function getJson(pathname) {
  const res = await fetch(`${base}${pathname}`);
  if (!res.ok) throw new Error(`${pathname} answered ${res.status}`);
  return res.json();
}

function countRunFiles(cwd) {
  const dir = path.resolve(cwd, opts.runsDir);
  try {
    return fs.readdirSync(dir).filter((name) => name.endsWith('.json')).length;
  } catch {
    return null;
  }
}

async function main() {
  const runsTiming = await measure('/api/workspace/runs');
  const workflowRunsTiming = await measure('/api/workspace/workflow-runs');

  const runs = await getJson('/api/workspace/runs');
  const rows = Array.isArray(runs.data) ? runs.data : [];
  const readErrors = {};
  for (const row of rows) {
    if (row.readError) readErrors[row.readError.code] = (readErrors[row.readError.code] ?? 0) + 1;
  }
  const workflowRuns = await getJson('/api/workspace/workflow-runs');

  const workspace = await getJson('/api/workspace');
  const projects = (workspace.projects ?? []).map((p) => ({
    projectId: p.id,
    cwd: p.cwd,
    runFiles: typeof p.cwd === 'string' ? countRunFiles(p.cwd) : null,
  }));

  const hostsBody = await getJson('/api/workspace/runner-hosts?limit=200');
  const hosts = (hostsBody.data ?? []).map((h) => ({
    id: h.id,
    label: h.label,
    url: h.url,
    status: h.status,
    statusSince: h.statusSince,
    lastError: h.lastError,
  }));

  const result = {
    base,
    timer: curl ? 'curl %{time_total}' : 'fetch wall time (curl not found)',
    warmup: opts.warmup,
    repeats: opts.repeats,
    workspaceRuns: {
      ...runsTiming,
      total: runs.total ?? null,
      dataLength: rows.length,
      rowsWithResultSha: rows.filter((r) => typeof r.resultSha === 'string').length,
      readErrors,
    },
    workspaceWorkflowRuns: {
      ...workflowRunsTiming,
      dataLength: Array.isArray(workflowRuns.data) ? workflowRuns.data.length : 0,
    },
    projects,
    runnerHosts: {
      total: hostsBody.total ?? hosts.length,
      notConnected: hosts.filter((h) => h.status !== 'connected').map((h) => h.id),
      hosts,
    },
  };
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(2);
});
