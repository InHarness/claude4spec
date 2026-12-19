import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CATALOG } from './operations/catalog.js';
import { registerCoreOperations } from './operations/core-operations.js';
import { KIND_DECLARATIONS } from '../shared/root-kinds.js';
import { configPath, readConfig, writeConfig } from './config.js';
import { writeStarterContent } from './workspace/bootstrap.js';
import type { ProjectTypeEntry } from './project-types/registry.js';

/**
 * 2.2.8 — criterion 2.7-11 (M77 `gbqgqnm6`, M26 `ournm78e`): the access
 * relation is edited by the user only — through the feature cards and the
 * project config write (`PATCH /api/config`), with the same validation. The
 * agent has no operation that changes it, because it would grant itself access.
 *
 * The audit is held here as an enumeration, so a writer added tomorrow fails it:
 *
 *  - every operation of the catalog (every channel the agent reaches, `internal`
 *    and `mcp` included) — none takes an `access` input, none is a config or
 *    access-relation operation;
 *  - every production module that writes `.claude4spec/config.json` — only the
 *    config module itself (its activation migrations and `writeConfig`), and
 *    `writeConfig` is called only by the two user routes of `/api/config` and
 *    by the activation's starter content, which drops any `access` key;
 *  - the MCP servers, the operation catalog, the c4s CLI and the plugins never
 *    reach the config writer at all;
 *  - the code-write tools of an agent turn exclude `.claude4spec/**`, so the
 *    file cannot be rewritten through them either.
 */

registerCoreOperations();

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(SERVER_DIR, '..', '..');

/** Production sources (no tests, no declarations, no build output) under `dir`, as POSIX paths relative to the app. */
function productionSources(dir: string): string[] {
  const out: string[] = [];
  const walk = (abs: string): void => {
    if (!fs.existsSync(abs)) return;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue;
      const child = path.join(abs, entry.name);
      if (entry.isDirectory()) {
        walk(child);
        continue;
      }
      if (!/\.(ts|tsx|mts|js|mjs)$/.test(entry.name)) continue;
      if (/\.test\.(ts|tsx|mts|js|mjs)$/.test(entry.name) || entry.name.endsWith('.d.ts')) continue;
      out.push(path.relative(APP_DIR, child).split(path.sep).join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

const SERVER_SOURCES = productionSources(path.join(APP_DIR, 'src', 'server'));
const AGENT_FACING_SOURCES = [
  ...productionSources(path.join(APP_DIR, 'src', 'server', 'mcp')),
  ...productionSources(path.join(APP_DIR, 'src', 'server', 'operations')),
  ...productionSources(path.join(APP_DIR, 'src', 'bin')),
  ...productionSources(path.join(APP_DIR, 'plugins')),
];
const read = (rel: string): string => fs.readFileSync(path.join(APP_DIR, rel), 'utf8');

describe('[ac:2.7-11] no agent operation changes the `access` key', () => {
  it('the audit sees the sources it claims to audit', () => {
    expect(SERVER_SOURCES).toContain('src/server/config.ts');
    expect(SERVER_SOURCES).toContain('src/server/routes/config.ts');
    expect(AGENT_FACING_SOURCES.some((f) => f.startsWith('src/server/mcp/'))).toBe(true);
    expect(AGENT_FACING_SOURCES).toContain('src/server/operations/core-operations.ts');
    expect(CATALOG.list().length).toBeGreaterThan(0);
  });

  it('no catalog operation takes an `access` input, nor is a config or access-relation operation', () => {
    const offenders: string[] = [];
    for (const op of CATALOG.list()) {
      if (Object.prototype.hasOwnProperty.call(op.inputSchema, 'access')) offenders.push(`${op.name}: input 'access'`);
      if (/(^|_)(access|config|configs|configuration|settings?)(_|$)/.test(op.name)) offenders.push(`${op.name}: name`);
    }
    expect(offenders).toEqual([]);
  });

  it('only the config module writes `.claude4spec/config.json`', () => {
    const writes = /(atomicWrite|writeFileSync|appendFileSync|renameSync|copyFileSync)\([^\n]*(configPath\(|config\.json)/;
    const writers = SERVER_SOURCES.filter((f) => writes.test(read(f)));
    expect(writers).toEqual(['src/server/config.ts']);
  });

  it('`writeConfig` is called only by the user routes of `/api/config` and the activation', () => {
    const callers = SERVER_SOURCES.filter((f) => f !== 'src/server/config.ts' && /\bwriteConfig\s*\(/.test(read(f)));
    // PATCH /api/config (the settings page and the feature cards), the root
    // rename (`POST /api/config/roots/:rootId/rename`, which writes `roots` only)
    // and the activation's starter content (its type entry's keys, `access` dropped).
    expect(callers).toEqual([
      'src/server/routes/config-rename.ts',
      'src/server/routes/config.ts',
      'src/server/workspace/bootstrap.ts',
    ]);
    expect(read('src/server/routes/config-rename.ts')).toMatch(/writeConfig\(cwd, \{ roots \}\)/);
  });

  it('MCP servers, the operation catalog, the c4s CLI and the plugins never reach the config writer', () => {
    const reach = /\b(writeConfig|atomicWrite|migrateConfigToV\d|loadOrCreateConfig)\b|configPath\(/;
    expect(AGENT_FACING_SOURCES.filter((f) => reach.test(read(f)))).toEqual([]);
  });

  it('the code-write tools exclude `.claude4spec/**`, so the config file is out of their reach', () => {
    expect(KIND_DECLARATIONS.sources.exclusions).toContain('**/.claude4spec/**');
  });
});

describe('[ac:2.7-11] server-side config writes outside PATCH /api/config leave `access` as it was', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-access-agent-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('a write of `roots` alone keeps the stored relation byte-for-byte', () => {
    writeConfig(dir, { name: 'App', access: { b: { allow: ['skills:read'] }, a: { allow: ['consultations:dispatch'] } } });
    const before = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as { access: unknown };
    writeConfig(dir, { roots: readConfig(dir).roots });
    const after = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as { access: unknown };
    expect(JSON.stringify(after.access)).toBe(JSON.stringify(before.access));
  });

  it('the starter content of a type entry never writes a key under `access`, and still writes the others', () => {
    writeConfig(dir, { name: 'App', access: { b: { allow: ['skills:read'] } } });
    const before = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as { access: unknown };
    const entry = {
      starterContent: { path: 'index.md', template: '# Start\n', entryKeys: ['access.evil.allow', 'description'] },
    } as unknown as ProjectTypeEntry;
    writeStarterContent(dir, 'starter', entry);
    const after = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as { access: unknown; description?: unknown };
    expect(fs.existsSync(path.join(dir, 'starter', 'index.md'))).toBe(true);
    expect(after.description).toBe('index.md');
    expect(JSON.stringify(after.access)).toBe(JSON.stringify(before.access));
  });
});
