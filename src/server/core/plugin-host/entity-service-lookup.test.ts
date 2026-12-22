/**
 * 2.1.118 (M13, "Serwisy encji" cciudwhl) — the host reaches a type's service
 * only through `getEntityService(type)` / `requireService(type)`, and never by
 * importing the service class.
 *
 * Two halves, because the sentence has two: the lookup is the door (it answers
 * the registered instance, `null` for an inactive type, and `requireService`
 * throws where `getEntityService` would answer `null`), and no host source file
 * imports a class a plugin contributes as its `backend.service`.
 *
 * 2.2.26 (M13 `m13actv0`) — plugin model: a type is inactive because the
 * plugin that contributed it is listed in the project's `disabledPlugins`; the
 * type stays available, its service follows activity.
 */

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXTURE_DATA, FIXTURE_SLUG_PATTERN } from '../../../../tests/helpers/fixture-module.js';
import { registerFixtureEnvelope } from '../../../../tests/helpers/fixture-envelope.js';
import { PluginRegistryImpl } from './registry.js';
import type { BackendModule } from './types.js';
import { SPEC_PROJECT_TYPE } from '../../project-types/entries.js';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

function mod(type: string): BackendModule {
  return {
    type,
    data: FIXTURE_DATA,
    slugPattern: FIXTURE_SLUG_PATTERN,
    payloadVersion: 1,
    label: type,
    labelPlural: `${type}s`,
    pathPrefix: `/${type}s`,
    systemPrompt: { roleNoun: type },
  };
}

function walk(dir: string, accept: (file: string) => boolean, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, accept, out);
    else if (entry.isFile() && accept(full)) out.push(full);
  }
  return out;
}

const isSource = (file: string): boolean => /\.(ts|tsx)$/.test(file) && !/\.test\.tsx?$/.test(file);

describe('entity services are resolved by lookup, never by import (M13, 2.1.118)', () => {
  it('[ac:ac-serwis-encji-wystawia-dwie-rozlaczne-za-5] the host resolves a type\'s service only through getEntityService / requireService, never by importing the service class', () => {
    // ── the door ──────────────────────────────────────────────────────────
    const registry = new PluginRegistryImpl();
    registerFixtureEnvelope(registry, mod('helper'));
    registerFixtureEnvelope(registry, mod('dormant'));
    const host = registry.consolidate({ disabledPlugins: ['@fixture/envelope-dormant'] }, SPEC_PROJECT_TYPE);

    class HelperService {
      resolve(): string {
        return 'resolved';
      }
    }
    const instance = new HelperService();
    host.registerEntityService('helper', instance);
    host.registerEntityService('dormant', new HelperService());

    // The very instance the type registered — consumed by shape, not by class.
    expect(host.getEntityService('helper')).toBe(instance);
    expect(host.requireService('helper')).toBe(instance);
    expect((host.getEntityService('helper') as { resolve(): string }).resolve()).toBe('resolved');
    // The disabled plugin's type stays available but is not active in this context.
    expect(host.getAvailable('dormant')).not.toBeNull();
    expect(host.isActive('dormant')).toBe(false);
    // An inactive type has no service, however it was registered; `requireService` says so loudly.
    expect(host.getEntityService('dormant')).toBeNull();
    expect(() => host.requireService('dormant')).toThrow(/dormant/);
    expect(host.getEntityService('never-registered')).toBeNull();

    // ── no import of a service class ──────────────────────────────────────
    // Every class a plugin package exports under a `*Service` name — the shape
    // a `backend.service` contribution takes (`DesignSystemService`, …).
    const pluginsDir = path.join(APP_ROOT, 'plugins');
    const serviceClasses = new Set<string>();
    for (const file of walk(pluginsDir, isSource)) {
      for (const m of fs.readFileSync(file, 'utf8').matchAll(/export\s+(?:abstract\s+)?class\s+(\w+Service)\b/g)) {
        serviceClasses.add(m[1]!);
      }
    }
    expect(serviceClasses.size).toBeGreaterThan(0);

    const hits: string[] = [];
    for (const file of walk(path.join(APP_ROOT, 'src'), isSource)) {
      const text = fs.readFileSync(file, 'utf8');
      const rel = path.relative(APP_ROOT, file);
      for (const m of text.matchAll(/import\s+(?:type\s+)?([^;]*?)\s+from\s+['"]([^'"]+)['"]/g)) {
        const [, clause, specifier] = m;
        // A host file importing plugin source at all is a class reaching the host by import.
        if (/(^|\/)plugins\/c4s-plugin-[^/]+\/src\//.test(specifier!)) hits.push(`${rel}: ${specifier}`);
        for (const name of serviceClasses) {
          if (new RegExp(`\\b${name}\\b`).test(clause!)) hits.push(`${rel}: ${name} from ${specifier}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });
});
