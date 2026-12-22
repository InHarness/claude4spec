import { FIXTURE_DATA, FIXTURE_SLUG_PATTERN } from '../../../tests/helpers/fixture-module.js';
/**
 * A rename fans out to one listener per module, and since 2.0.0 the host GENERATES
 * those listeners from the modules' `ref` flags.
 *
 * Two rounds of removing per-type knowledge got here. 0.2.2 took three hardcoded
 * branches out of ReferencesService, each naming another module's table
 * (`type === 'dto'` re-persisted endpoint files, `type === 'design-system'`
 * repointed `ui_view.design_system_slug`, any rename rewrote `ac.verifies[]`),
 * and gave each module a `backend.onEntityRenamed` hook instead. 2.0.0 removes
 * the hook too: the three hooks were three spellings of one rule, and
 * `data.schema` already says which fields hold a reference.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createTestApp } from '../../../tests/helpers/test-app.js';
import { createTestDb } from '../../../tests/helpers/test-db.js';
import { applyProjection } from '../db/projection.js';
import { PluginRegistryImpl } from '../core/plugin-host/registry.js';
import { registerRefRewriteListeners, synthesizeMount } from '../core/plugin-host/manifest-adapter.js';
import type { EntityStore } from './entity-store.js';
import type { DataDeclaration } from '../../shared/plugin-host/data-schema.js';
import type { BackendModule, EntityRenamedEvent, MountContext } from '../core/plugin-host/types.js';
import { registerFixtureEnvelope } from '../../../tests/helpers/fixture-envelope.js';
import { DISABLED_PLUGINS_KEY } from '../core/plugin-host/disabled-plugins.js';
import { SPEC_PROJECT_TYPE } from '../project-types/entries.js';

/** `FIXTURE_DATA` plus one scalar reference to `dto` — the minimum that earns a listener. */
const REFERENCING_DATA: DataDeclaration = {
  schema: {
    title: { type: 'string', required: true, maxLength: 200, default: 'Untitled' },
...FIXTURE_DATA.schema,
    dtoSlug: { type: 'string', ref: 'dto', onMissing: 'warn', onDelete: 'leave-dangling' },
  },
};

function fixture(type: string, data: DataDeclaration): BackendModule {
  return synthesizeMount({
    type,
    data,
    slugPattern: FIXTURE_SLUG_PATTERN,
    payloadVersion: 1,
    label: type,
    labelPlural: `${type}s`,
    pathPrefix: `/${type}s`,
    systemPrompt: { roleNoun: type },
  } as BackendModule);
}

/**
 * Each module in its own fixture envelope (`@fixture/envelope-<type>`); with
 * `activeTypes`, the envelopes of every other type are disabled.
 */
function mountWith(modules: BackendModule[], activeTypes?: string[]) {
  const registry = new PluginRegistryImpl();
  for (const m of modules) registerFixtureEnvelope(registry, m);
  const disabled = activeTypes
    ? modules.filter((m) => !activeTypes.includes(m.type)).map((m) => `@fixture/envelope-${m.type}`)
    : [];
  const host = registry.consolidate({ [DISABLED_PLUGINS_KEY]: disabled }, SPEC_PROJECT_TYPE);
  const db = createTestDb();
  applyProjection(db, modules);
  // The generated listener re-persists the files of whatever it changed; these
  // fixture types have no directory in the file store, so the store is a spy.
  const entityStore = { persist: () => {} } as unknown as EntityStore;
  const ctx = {
    host,
    entityStore,
    registerRenameListener: (fn: (ev: EntityRenamedEvent) => void) => host.registerRenameListener(fn),
    registerMcpServer: () => {},
    registerEntityService: () => {},
  } as unknown as MountContext;
  for (const m of modules) m.backend?.mount?.(ctx);
  /**
   * 2.0.0 (A.8) — the rename listeners are registered HERE, once over every
   * module, not from inside each type's synthesized `mount`. Mirrors what
   * `ProjectContext` does immediately after `mountBackend`.
   */
  registerRefRewriteListeners(host, db, entityStore);
  return { host, db };
}

describe('rename listeners', () => {
  it('[ac:ac-rename-encji-docelowej-gdy-typ-ze-wsk] a rename of the target, while the type holding the ref field is inactive, leaves the old value in that field', () => {
    // 2.1.41 — propagation walks ACTIVE types only. The old value is not repaired
    // on reactivation either: it simply no longer finds its record, so its
    // refLookup entry is `broken: 'deleted'` (or absent) and it draws broken.
    const dto = fixture('dto', FIXTURE_DATA);
    const widget = fixture('widget', REFERENCING_DATA);
    const { host, db } = mountWith([dto, widget], ['dto']);
    try {
      expect(host.isActive('widget')).toBe(false);
      db.prepare('INSERT INTO widget (slug, title, dto_slug) VALUES (?, ?, ?)').run('w1', 'W', 'user-dto');

      for (const fn of host.listRenameListeners()) fn({ type: 'dto', oldSlug: 'user-dto', newSlug: 'account-dto' });

      expect(db.prepare('SELECT dto_slug FROM widget WHERE slug = ?').get('w1')).toEqual({ dto_slug: 'user-dto' });
    } finally {
      db.close();
    }
  });

  it('generates a listener for a module that declares a ref, and repoints it', () => {
    const { host, db } = mountWith([fixture('widget', REFERENCING_DATA)]);
    try {
      expect(host.listRenameListeners()).toHaveLength(1);
      db.prepare('INSERT INTO widget (slug, title, dto_slug) VALUES (?, ?, ?)').run('w1', 'W', 'user-dto');

      for (const fn of host.listRenameListeners()) fn({ type: 'dto', oldSlug: 'user-dto', newSlug: 'account-dto' });

      expect(db.prepare('SELECT dto_slug FROM widget WHERE slug = ?').get('w1')).toEqual({
        dto_slug: 'account-dto',
      });
    } finally {
      db.close();
    }
  });

  it('still generates the listener for a module with its own backend.mount', () => {
    // The escape hatch replaces the slots `synthesizeMount` synthesizes. Rename
    // propagation is not one of them — it is derived from `data.schema`, which a
    // hand-written `mount` does not override, and there is no `onEntityRenamed`
    // slot left to opt back in with.
    //
    // 2.0.0 (A.8): this used to be true only because `synthesizeMount` COMPOSED
    // a closure around the hand-written mount to bolt the listener on. Now that
    // registration is a separate pass over every module, a `mount` module gets
    // it by the same path as everything else — and this test proves the escape
    // hatch still runs alongside it rather than instead of it.
    let ownMountRan = false;
    const withMount = synthesizeMount({
      type: 'widget',
      data: REFERENCING_DATA,
      slugPattern: FIXTURE_SLUG_PATTERN,
      payloadVersion: 1,
      label: 'widget',
      labelPlural: 'widgets',
      pathPrefix: '/widgets',
      systemPrompt: { roleNoun: 'widget' },
      backend: {
        mount: () => {
          ownMountRan = true;
        },
      },
    } as BackendModule);

    const { host, db } = mountWith([withMount]);
    try {
      expect(ownMountRan).toBe(true);
      expect(host.listRenameListeners()).toHaveLength(1);
      db.prepare('INSERT INTO widget (slug, title, dto_slug) VALUES (?, ?, ?)').run('w1', 'W', 'user-dto');

      for (const fn of host.listRenameListeners()) fn({ type: 'dto', oldSlug: 'user-dto', newSlug: 'account-dto' });

      expect(db.prepare('SELECT dto_slug FROM widget WHERE slug = ?').get('w1')).toEqual({
        dto_slug: 'account-dto',
      });
    } finally {
      db.close();
    }
  });

  it('generates NO listener for a module that references nothing', () => {
    // The declaration is the whole condition. A type with no `ref` has nothing to
    // repoint, and registering a listener that can only ever no-op would put every
    // active type on the path of every rename.
    const { host, db } = mountWith([fixture('gadget', FIXTURE_DATA)]);
    try {
      expect(host.listRenameListeners()).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it('tells every referencing module about every rename — the ref flag does the filtering', () => {
    const { host, db } = mountWith([
      fixture('widget', REFERENCING_DATA),
      fixture('gadget', REFERENCING_DATA),
    ]);
    try {
      expect(host.listRenameListeners()).toHaveLength(2);
      db.prepare('INSERT INTO widget (slug, title, dto_slug) VALUES (?, ?, ?)').run('w1', 'W', 'user-dto');
      db.prepare('INSERT INTO gadget (slug, title, dto_slug) VALUES (?, ?, ?)').run('g1', 'G', 'user-dto');

      // A rename of a type NEITHER module references must leave both alone —
      // that filtering used to be an `if (type !== 'dto') return;` in each hook.
      for (const fn of host.listRenameListeners()) fn({ type: 'ac', oldSlug: 'user-dto', newSlug: 'account-dto' });
      expect(db.prepare('SELECT dto_slug FROM widget WHERE slug = ?').get('w1')).toEqual({ dto_slug: 'user-dto' });

      for (const fn of host.listRenameListeners()) fn({ type: 'dto', oldSlug: 'user-dto', newSlug: 'account-dto' });
      expect(db.prepare('SELECT dto_slug FROM widget WHERE slug = ?').get('w1')).toEqual({ dto_slug: 'account-dto' });
      expect(db.prepare('SELECT dto_slug FROM gadget WHERE slug = ?').get('g1')).toEqual({ dto_slug: 'account-dto' });
    } finally {
      db.close();
    }
  });
});

describe('ReferencesService fan-out', () => {
  it('propagates a dto rename into endpoint files, without naming the pair', async () => {
    // End-to-end through the real modules: the endpoint module's listener is what
    // re-persists the file, and the host never mentions dto, endpoint or the
    // junction. Asserted on the effect, not on the branch that used to exist.
    const app = await createTestApp();
    try {
      // 2.0.0 tier K: written through the REST surface rather than through
      // `requireService`, which no longer hands back a write door for either
      // type. Same production path a client takes.
      await request(app.app).post('/api/dtos').send({ title: 'UserDto', fields: [] }).expect(201);
      await request(app.app)
        .post('/api/endpoints')
        .send({ method: 'GET', path: '/users', summary: 'list' })
        .expect(201);
      await request(app.app)
        .post('/api/endpoints/get-users/dtos')
        .send({ dtoSlug: 'user-dto', relation: 'response', statusCode: 200 })
        .expect(201);

      // Production order: the row rename lands first (the junction follows it
      // through ON UPDATE CASCADE), and only then is the change propagated into
      // other entities' FILES — which still embed the old slug.
      app.db.prepare('UPDATE dto SET slug = ? WHERE slug = ?').run('account-dto', 'user-dto');
      expect(
        app.db.prepare("SELECT dto_slug FROM endpoint_dto WHERE endpoint_slug = 'get-users'").get(),
      ).toEqual({ dto_slug: 'account-dto' });

      const persist = vi.spyOn(app.entityStore, 'persist');
      await app.referencesService.propagateSlugChange('dto', 'user-dto', 'account-dto');

      // If nothing else, the endpoint file must have been rewritten — that is
      // the whole point of the listener.
      const persisted = persist.mock.calls.map((c) => `${String(c[0])}:${String(c[1])}`);
      expect(persisted).toContain('endpoint:get-users');
      persist.mockRestore();
    } finally {
      app.cleanup();
    }
  });
});

describe('propagateSlugChange — backtick in caption (0.2.92)', () => {
  it('[ac:m19-caption-backtick-slug-rename] rewrites the slug of a tag whose caption carries a backtick', async () => {
    const app = await createTestApp();
    try {
      const pagePath = path.join(app.cwd, 'pages', 'guide.md');
      fs.writeFileSync(
        pagePath,
        '# Guide\n\n' +
          'Pair: <single_element type="dto" slug="user-dto" caption="call `GET /users`"/>\n\n' +
          'Lone: <inline_mention type="dto" slug="user-dto"/> after <single_element type="dto" slug="user-dto" caption="the ` key"/> and a later `span`.\n',
      );

      await app.referencesService.propagateSlugChange('dto', 'user-dto', 'account-dto');

      const body = fs.readFileSync(pagePath, 'utf8');
      expect(body).not.toContain('slug="user-dto"');
      expect(body.match(/slug="account-dto"/g)).toHaveLength(3);
      expect(body).toContain('caption="call `GET /users`"');
      expect(body).toContain('caption="the ` key"');
    } finally {
      app.cleanup();
    }
  });
});
