/**
 * 2.2.26 (M13 `no8witqs` — single abstraction rule) — no module outside the
 * plugin host reads the per-project plugin blacklist: the config key's literal
 * appears nowhere in `src/` outside `src/server/core/plugin-host/`. The config
 * type, the loader, the settings registry, the config route, the shared wire
 * contract, the client and every other test name it through
 * `DISABLED_PLUGINS_KEY` and the slice types of `./disabled-plugins.ts`.
 *
 * The test is the `grep -r "<key>" src/` of the acceptance criterion: it walks
 * every file under `src/` and fails listing each occurrence outside this
 * directory.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DISABLED_PLUGINS_KEY } from './disabled-plugins.js';

const HOST_DIR = path.dirname(fileURLToPath(import.meta.url));
const SRC_DIR = path.resolve(HOST_DIR, '..', '..', '..');

function* walk(dir: string): Generator<string> {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      yield* walk(abs);
    } else if (entry.isFile()) {
      yield abs;
    }
  }
}

describe('[ac:ac-pole-config-entities-nie-jest-czytane] the plugin blacklist key is confined to core/plugin-host', () => {
  it('the scan really covers src/ and this directory', () => {
    expect(path.basename(SRC_DIR)).toBe('src');
    expect(path.relative(SRC_DIR, HOST_DIR).split(path.sep)).toEqual(['server', 'core', 'plugin-host']);
  });

  it('[section:no8witqs] no file under src/ outside src/server/core/plugin-host/ names the key', () => {
    const hits: string[] = [];
    for (const file of walk(SRC_DIR)) {
      const rel = path.relative(HOST_DIR, file);
      if (!rel.startsWith('..') && !path.isAbsolute(rel)) continue; // inside the plugin host
      const text = fs.readFileSync(file, 'utf8');
      if (!text.includes(DISABLED_PLUGINS_KEY)) continue;
      text.split('\n').forEach((line, i) => {
        if (line.includes(DISABLED_PLUGINS_KEY)) {
          hits.push(`${path.relative(SRC_DIR, file)}:${i + 1}: ${line.trim()}`);
        }
      });
    }
    expect(hits).toEqual([]);
  });
});
