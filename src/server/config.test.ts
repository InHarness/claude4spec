import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  readConfig,
  writeConfig,
  loadOrCreateConfig,
  configPath,
  migrateConfigToV4,
  migrateConfigToV3,
  migrateConfigToV5,
  migrateConfigToV6,
  configMigrationPending,
  normalizeCodeConfig,
  accessTargetsWith,
  SKILLS_PACKAGE,
  normalizeCommandsConfig,
  normalizeImplementationConfig,
  setInactiveConfigPaths,
  setRegisteredConfigPaths,
  setProjectTypeCapabilities,
  setProjectTypeAccessFacts,
  checkAccessConfig,
  mergeConfigPatch,
  validateRootDirs,
  parseRootsArray,
  builtinPagesRoot,
  bootstrapCodeRoot,
  CURRENT_SCHEMA_VERSION,
  type Config,
} from './config.js';
import { DISABLED_PLUGINS_KEY, readDisabledPlugins } from './core/plugin-host/disabled-plugins.js';
import type { Root } from '../shared/types.js';

// 0.1.58: additive `description` field (string | null, 0–200). Type validation
// lives in config.ts `validate()` (mirrors `language`); the 0–200 length cap is
// enforced at the PATCH /api/config route, not here.
describe('config — description field (0.1.58)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const write = (cfg: Record<string, unknown>) => {
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ $schemaVersion: 3, name: 'X', ...cfg }));
  };

  it('rejects a non-string, non-null description with a typed error', () => {
    write({ description: 42 });
    expect(() => readConfig(dir)).toThrow(
      "config.json: field 'description' expected string | null, got number",
    );
  });

  it('accepts a string description', () => {
    write({ description: 'An elevator pitch.' });
    expect(readConfig(dir).description).toBe('An elevator pitch.');
  });

  it('accepts a null description', () => {
    write({ description: null });
    expect(readConfig(dir).description).toBeNull();
  });

  // 0.2.8 (C23): a missing description is normalized to the default `null`
  // (previously `undefined` — every consumer re-defaulted it with `?? null`).
  it('normalizes a missing description to null', () => {
    write({});
    expect(readConfig(dir).description).toBeNull();
  });
});

// 2.1.142 (M24, code-snippet `config-json-shape`): `remoteApiUrl` left the file —
// the remote address is the production constant, overridden only by the
// `--remote-url` start flag. A legacy key is an unknown key: whatever its value,
// it neither fails the load nor reaches the loaded config, and a write drops it.
describe('config — legacy remoteApiUrl key (2.1.142)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const write = (cfg: Record<string, unknown>) => {
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ $schemaVersion: 3, name: 'X', ...cfg }));
  };

  it('[ac:ac-projekt-ze-starym-kluczem-remoteapiur] a file with a legacy remoteApiUrl loads without an error, whatever the value, and the key is not read', () => {
    for (const value of ['https://api.example.com', 'not-a-url', 'ftp://example.com', 'https://user@api.example.com', 42, null, { x: 1 }]) {
      write({ remoteApiUrl: value });
      const cfg = readConfig(dir) as unknown as Record<string, unknown>;
      expect('remoteApiUrl' in cfg, JSON.stringify(value)).toBe(false);
    }
  });

  it('[ac:ac-projekt-ze-starym-kluczem-remoteapiur] the next write drops the legacy key', () => {
    write({ remoteApiUrl: 'not-a-url' });
    writeConfig(dir, { description: 'after' });
    const after = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as Record<string, unknown>;
    expect(after).not.toHaveProperty('remoteApiUrl');
    expect(after.description).toBe('after');
  });
});

// 2.1.21 (M26 `vm9rajvn` / `m26plset`): `plugins` is no longer a key of the
// file — no reserved per-plugin settings namespace. A legacy key is an unknown
// key: ignored on read (whatever its shape), never persisted by a write.
describe('config — no plugins namespace (2.1.21)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const write = (cfg: Record<string, unknown>) => {
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ $schemaVersion: 4, name: 'X', ...cfg }));
  };

  it('[section:m26plset] a missing plugins key is not defaulted — the normalized config has no plugins branch', () => {
    write({});
    expect('plugins' in readConfig(dir)).toBe(false);
  });

  it('[section:m26plset] a legacy plugins key is ignored on read — any shape, no error', () => {
    write({ plugins: { '@c4s/foo': { a: 1 } } });
    expect('plugins' in readConfig(dir)).toBe(false);
    write({ plugins: 42 });
    expect(() => readConfig(dir)).not.toThrow();
    expect('plugins' in readConfig(dir)).toBe(false);
  });

  it('[section:m26plset] a write never persists a plugins key', () => {
    write({});
    const merged = writeConfig(dir, { name: 'Y', plugins: { '@c4s/foo': { a: 1 } } } as never);
    expect('plugins' in merged).toBe(false);
    const onDisk = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as Record<string, unknown>;
    expect(onDisk.name).toBe('Y');
    expect(onDisk).not.toHaveProperty('plugins');
  });
});

// 0.1.90: additive agent FS path-scope fields (string[]). Type validation lives in
// config.ts `validate()` (same shape check as `entities`); path normalization happens
// later in the M05 runtime resolver, not here.
describe('config — agent path scope (0.1.90)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const write = (agent: Record<string, unknown>) => {
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ $schemaVersion: 3, name: 'X', agent }));
  };

  it('accepts string[] allowedPaths and disallowedPaths', () => {
    write({ allowedPaths: ['/a', '/b'], disallowedPaths: ['/a/secret'] });
    const cfg = readConfig(dir);
    expect(cfg.agent?.allowedPaths).toEqual(['/a', '/b']);
    expect(cfg.agent?.disallowedPaths).toEqual(['/a/secret']);
  });

  // 0.2.8 (C23): missing path-scope fields normalize to empty lists — an empty
  // scope reads as "no user scope", exactly what `?? []` meant at each call site.
  it('normalizes missing path-scope fields to empty arrays', () => {
    write({ claudeUsePreset: true });
    expect(readConfig(dir).agent.allowedPaths).toEqual([]);
    expect(readConfig(dir).agent.disallowedPaths).toEqual([]);
  });

  it('rejects a non-array allowedPaths', () => {
    write({ allowedPaths: '/a' });
    expect(() => readConfig(dir)).toThrow("config.json: field 'agent.allowedPaths' expected string[]");
  });

  it('rejects a non-string element in disallowedPaths', () => {
    write({ disallowedPaths: ['/a', 42] });
    expect(() => readConfig(dir)).toThrow(
      "config.json: field 'agent.disallowedPaths' expected string[], got non-string element",
    );
  });

  // 0.2.112: the brief's criterion uses a value DIFFERENT from the default — a
  // preserved default proves nothing — so these seed an explicit `true`.
  it('deep-merges agent: writing allowedPaths alone preserves claudeUsePreset', () => {
    write({ claudeUsePreset: true });
    const merged = writeConfig(dir, { agent: { allowedPaths: ['/extra'] } });
    expect(merged.agent).toEqual({
      claudeUsePreset: true,
      allowedPaths: ['/extra'],
      // 0.2.8: writeConfig returns the NORMALIZED view, so untouched fields
      // carry their defaults; the file itself keeps only the two written keys.
      conversationalLanguage: null,
      disallowedPaths: [],
      // 0.2.53: absent from the file, so the normalizer supplies the default.
      disableDirectFilesystemAccess: true,
    });
  });
});

// 0.2.112: `agent.claudeUsePreset` default flipped to `false`, with no
// `$schemaVersion` bump and no migration — every project without the field,
// including ones created before this version, now runs without the preset.
describe('config — agent.claudeUsePreset default (0.2.112)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-preset-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const writeRaw = (cfg: Record<string, unknown>) => {
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ $schemaVersion: 4, name: 'X', ...cfg }));
  };

  it('no `agent` object ⇒ false', () => {
    writeRaw({});
    expect(readConfig(dir).agent.claudeUsePreset).toBe(false);
  });

  it('`agent` without `claudeUsePreset` ⇒ false', () => {
    writeRaw({ agent: { conversationalLanguage: 'Polski' } });
    expect(readConfig(dir).agent.claudeUsePreset).toBe(false);
  });

  it('explicit true stays true, and the file is not migrated', () => {
    writeRaw({ agent: { claudeUsePreset: true } });
    expect(readConfig(dir).agent.claudeUsePreset).toBe(true);
    const onDisk = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as Record<string, unknown>;
    expect(onDisk.$schemaVersion).toBe(4);
  });

  it('onboarding [Continue] (agent: { conversationalLanguage }) keeps an explicit non-default true', () => {
    writeRaw({ agent: { claudeUsePreset: true } });
    const merged = writeConfig(dir, { agent: { conversationalLanguage: 'Polski' } });
    expect(merged.agent.claudeUsePreset).toBe(true);
    expect(readConfig(dir).agent.claudeUsePreset).toBe(true);
  });
});

// 0.1.96 multiroot — config v4 (pagesDir → roots[]) migration + roots validation.
describe('config — roots[] / v4 migration (0.1.96)', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const writeRaw = (cfg: Record<string, unknown>) => {
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(cfg));
  };
  /** A user page root: 2.1.169 (M01 `nai0sy86`) `id, name, dir, kind, builtin`. */
  const userRoot = (id: string, dir: string): Root => ({ id, name: id, dir, kind: 'pages', builtin: false });

  it('migrateConfigToV4 maps a legacy pagesDir to the built-in pages root', () => {
    writeRaw({ $schemaVersion: 3, name: 'X', pagesDir: 'docs', briefsDir: '.claude4spec/briefs' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { migrated, config } = migrateConfigToV4(dir);
      expect(migrated).toBe(true);
      // The file is at 4 (the step `4 → 5` is its own migration); the read
      // view is the current version (2.2.8: 6).
      expect(JSON.parse(fs.readFileSync(configPath(dir), 'utf8')).$schemaVersion).toBe(4);
      expect(config.$schemaVersion).toBe(6);
      const pages = config.roots.find((r) => r.id === 'pages');
      expect(pages).toEqual({ id: 'pages', name: 'Pages', dir: 'docs', kind: 'pages', builtin: true });
      // pagesDir is physically removed; the legacy briefsDir is an unknown field
      // left in the file untouched.
      const raw = JSON.parse(fs.readFileSync(configPath(dir), 'utf8'));
      expect('pagesDir' in raw).toBe(false);
      expect(raw.briefsDir).toBe('.claude4spec/briefs');
      // idempotent: a second run is a no-op.
      expect(migrateConfigToV4(dir).migrated).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  // 2.1.8: roots[] entries are no longer materialized — legacy per-root flags are
  // unknown fields, left in the file and dropped from the parsed root.
  it('migrateConfigToV4 leaves an already-v4 config with legacy per-root flags untouched', () => {
    const roots = [
      { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true, sidebar: 'accordion', releasable: true },
      { id: 'guides', name: 'Guides', dir: 'guides', kind: 'pages', builtin: false, linkTargets: [] },
    ];
    writeRaw({ $schemaVersion: 4, name: 'X', roots });
    const { migrated, config } = migrateConfigToV4(dir);
    expect(migrated).toBe(false);
    expect(config.roots).toEqual([
      { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true },
      { id: 'guides', name: 'Guides', dir: 'guides', kind: 'pages', builtin: false },
    ]);
    expect(JSON.parse(fs.readFileSync(configPath(dir), 'utf8')).roots).toEqual(roots);
  });

  it('migrateConfigToV4 does NOT invent a root identity field', () => {
    // A missing `dir` must stay the loud `roots[0].dir` error, not become './pages'.
    writeRaw({
      $schemaVersion: 4,
      name: 'X',
      roots: [{ id: 'pages', name: 'Pages', kind: 'pages', builtin: true }],
      git: { syncCommitOnRelease: true },
    });
    expect(() => migrateConfigToV4(dir)).toThrow(/roots\[0\]\.dir/);
    // ...and the unrepairable file is left exactly as it was, not half-written.
    const raw = JSON.parse(fs.readFileSync(configPath(dir), 'utf8'));
    expect(raw.roots[0]).toEqual({ id: 'pages', name: 'Pages', kind: 'pages', builtin: true });
    expect(raw.git).toEqual({ syncCommitOnRelease: true });
  });

  it('migrateConfigToV4 refuses a config from a NEWER schema version', () => {
    writeRaw({ $schemaVersion: 99, name: 'X', roots: [builtinPagesRoot('pages')] });
    expect(() => migrateConfigToV4(dir)).toThrow(/schema version 99 not supported/);
    // Not downgraded to 4 on the way out.
    expect(JSON.parse(fs.readFileSync(configPath(dir), 'utf8')).$schemaVersion).toBe(99);
  });

  it('2.1.111: migrateConfigToV4 no longer carries a legacy git.syncCommitOnRelease onto git.enabled — the git branch is untouched', () => {
    const text =
      JSON.stringify(
        { $schemaVersion: 4, name: 'X', roots: [builtinPagesRoot('pages')], git: { syncCommitOnRelease: true, syncPushOnRelease: false } },
        null,
        2,
      ) + '\n';
    fs.mkdirSync(path.dirname(configPath(dir)), { recursive: true });
    fs.writeFileSync(configPath(dir), text);
    expect(migrateConfigToV4(dir).migrated).toBe(false);
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(text);
    expect('git' in readConfig(dir)).toBe(false);
  });

  it('2.1.111: the v4 migration of a pre-v4 file never writes git.enabled', () => {
    writeRaw({ $schemaVersion: 3, name: 'X', pagesDir: 'pages', git: { syncCommitOnRelease: true } });
    expect(migrateConfigToV4(dir).migrated).toBe(true);
    const raw = JSON.parse(fs.readFileSync(configPath(dir), 'utf8'));
    expect(raw.git).not.toHaveProperty('enabled');
  });

  // 2.1.158 (M26 `hozcm4w5`): the rows the unregistered-key warning checks against.
  const ROWS = [['name'], ['roots'], ['writingStyle'], ['language'], ['agent', 'claudeUsePreset']];

  it('[ac:ac-m28-config-git-enabled-wczytuje-sie] a config.json carrying git.enabled loads without an error and the key has no effect', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setRegisteredConfigPaths(ROWS);
    try {
      for (const value of [true, false, 'yes']) {
        writeRaw({ $schemaVersion: 4, name: 'X', roots: [builtinPagesRoot('pages')], git: { enabled: value, syncPushOnRelease: true } });
        const cfg = readConfig(dir);
        expect('git' in cfg).toBe(false);
      }
      // 2.1.158: the whole `git` branch has no registry row, so the warning names `git`.
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("'git' has no row in the settings registry"));
    } finally {
      setRegisteredConfigPaths(null);
      warn.mockRestore();
    }
  });

  it('[ac:ac-plik-config-json-z-kluczem-git-syncpu] a config.json carrying git.syncPushOnRelease loads without an error, whatever its value, and the key is not read', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (const value of [true, false, 'yes', null, { x: 1 }]) {
        writeRaw({ $schemaVersion: 5, name: 'X', roots: [builtinPagesRoot('pages')], git: { syncPushOnRelease: value } });
        expect('git' in readConfig(dir), JSON.stringify(value)).toBe(false);
        expect('git' in loadOrCreateConfig(dir).config, JSON.stringify(value)).toBe(false);
      }
      // A `git` of the wrong shape is no load error either.
      writeRaw({ $schemaVersion: 5, name: 'X', roots: [builtinPagesRoot('pages')], git: 'on' });
      expect(() => readConfig(dir)).not.toThrow();
    } finally {
      warn.mockRestore();
    }
  });

  it('[ac:ac-wczytanie-pliku-config-json-z-kluczem-2] reading and migrating a config.json carrying git.syncPushOnRelease does not rewrite it', () => {
    const text =
      JSON.stringify({ $schemaVersion: 6, name: 'X', roots: [builtinPagesRoot('pages')], git: { syncPushOnRelease: true } }, null, 2) + '\n';
    fs.mkdirSync(path.dirname(configPath(dir)), { recursive: true });
    fs.writeFileSync(configPath(dir), text);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setRegisteredConfigPaths(ROWS);
    try {
      readConfig(dir);
      loadOrCreateConfig(dir);
      expect(configMigrationPending(dir)).toBe(false);
      expect(migrateConfigToV4(dir).migrated).toBe(false);
      expect(migrateConfigToV3(dir).migrated).toBe(false);
      expect(migrateConfigToV5(dir).migrated).toBe(false);
      expect(migrateConfigToV6(dir).migrated).toBe(false);
    } finally {
      setRegisteredConfigPaths(null);
      warn.mockRestore();
    }
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(text);
  });

  it('[ac:ac-wczytanie-pliku-config-json-z-kluczem-3] loading a config.json with a key that has no registry row logs a warning, once per key, and leaves the file untouched', () => {
    const text =
      JSON.stringify(
        {
          $schemaVersion: 5,
          name: 'X',
          roots: [builtinPagesRoot('pages')],
          agent: { claudeUsePreset: true, legacyFlag: 1 },
          git: { syncPushOnRelease: true },
          somethingNew: { a: 1 },
        },
        null,
        2,
      ) + '\n';
    fs.mkdirSync(path.dirname(configPath(dir)), { recursive: true });
    fs.writeFileSync(configPath(dir), text);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setRegisteredConfigPaths(ROWS);
    try {
      readConfig(dir);
      readConfig(dir);
      const messages = warn.mock.calls.map(([m]) => String(m));
      for (const key of ['git', 'somethingNew', 'agent.legacyFlag']) {
        expect(messages.filter((m) => m.includes(`'${key}' has no row in the settings registry`)), key).toHaveLength(1);
      }
      // Registered rows, containers on the way to them, entries inside a row
      // and the file's own version give no warning.
      for (const key of ['name', 'roots', 'agent', 'agent.claudeUsePreset', '$schemaVersion']) {
        expect(messages.some((m) => m.includes(`'${key}' has no row`)), key).toBe(false);
      }
    } finally {
      setRegisteredConfigPaths(null);
      warn.mockRestore();
    }
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(text);
  });

  it('[section:hozcm4w5] a key of an inactive capability has its row, so it gives no unregistered-key warning', () => {
    writeRaw({ $schemaVersion: 5, name: 'X', roots: [builtinPagesRoot('pages')], language: 'English' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setRegisteredConfigPaths(ROWS);
    setInactiveConfigPaths(() => [['language']]);
    try {
      expect(readConfig(dir).language).toBeNull();
      expect(warn.mock.calls.some(([m]) => String(m).includes("'language' has no row"))).toBe(false);
    } finally {
      setInactiveConfigPaths(() => []);
      setRegisteredConfigPaths(null);
      warn.mockRestore();
    }
  });

  it('[ac:ac-m28-config-git-enabled-nie-przepisany] reading and migrating a config.json carrying git.enabled does not rewrite it', () => {
    const text =
      JSON.stringify({ $schemaVersion: 6, name: 'X', roots: [builtinPagesRoot('pages')], git: { enabled: true } }, null, 2) + '\n';
    fs.mkdirSync(path.dirname(configPath(dir)), { recursive: true });
    fs.writeFileSync(configPath(dir), text);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      readConfig(dir);
      expect(migrateConfigToV4(dir).migrated).toBe(false);
      expect(migrateConfigToV3(dir).migrated).toBe(false);
      expect(migrateConfigToV5(dir).migrated).toBe(false);
    } finally {
      warn.mockRestore();
    }
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(text);
  });

  it('[ac:ac-plik-config-json-z-kluczem-git-commit] a config.json carrying git.commitTarget or git.switchAfterRelease loads without an error and the keys have no effect', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setRegisteredConfigPaths(ROWS);
    try {
      const legacy: Record<string, unknown>[] = [
        // First: the once-per-directory warning names both keys.
        { commitTarget: { mode: 'named', branch: 'release' }, switchAfterRelease: true },
        { commitTarget: { mode: 'named', branch: 'release' } },
        { commitTarget: { mode: 'bogus', template: 42 } },
        { commitTarget: 'not-an-object' },
        { switchAfterRelease: true },
        { switchAfterRelease: 'yes' },
        { commitTarget: { mode: 'new', template: 'r-{release_name}', base: null }, switchAfterRelease: true },
      ];
      for (const keys of legacy) {
        writeRaw({ $schemaVersion: 5, name: 'X', roots: [builtinPagesRoot('pages')], git: { ...keys, syncPushOnRelease: true } });
        expect('git' in readConfig(dir)).toBe(false);
        expect('git' in loadOrCreateConfig(dir).config).toBe(false);
      }
      // 2.1.158: `git` has no registry row at all — one unregistered-key warning per project directory.
      expect(warn.mock.calls.filter(([m]) => String(m).includes("'git' has no row in the settings registry"))).toHaveLength(1);
    } finally {
      setRegisteredConfigPaths(null);
      warn.mockRestore();
    }
  });

  it('[ac:ac-wczytanie-pliku-config-json-z-kluczem] reading and migrating a config.json carrying git.commitTarget or git.switchAfterRelease does not rewrite it', () => {
    const text =
      JSON.stringify(
        {
          $schemaVersion: 6,
          name: 'X',
          roots: [builtinPagesRoot('pages')],
          git: { commitTarget: { mode: 'named', branch: 'release' }, switchAfterRelease: true },
        },
        null,
        2,
      ) + '\n';
    fs.mkdirSync(path.dirname(configPath(dir)), { recursive: true });
    fs.writeFileSync(configPath(dir), text);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      readConfig(dir);
      loadOrCreateConfig(dir);
      expect(migrateConfigToV4(dir).migrated).toBe(false);
      expect(migrateConfigToV3(dir).migrated).toBe(false);
      expect(migrateConfigToV5(dir).migrated).toBe(false);
    } finally {
      warn.mockRestore();
    }
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(text);
  });

  it('readConfig synthesizes the pages root from a legacy pagesDir (in-memory forward-compat)', () => {
    writeRaw({ $schemaVersion: 3, name: 'X', pagesDir: '.' });
    const cfg = readConfig(dir);
    expect(cfg.roots.find((r) => r.id === 'pages')?.dir).toBe('.');
  });

  it('builtinPagesRoot returns exactly the five fields of a pages entry', () => {
    expect(builtinPagesRoot('docs')).toEqual({ id: 'pages', name: 'Pages', dir: 'docs', kind: 'pages', builtin: true });
  });

  it('validateRootDirs flags a hard overlap between a user root and a system root', () => {
    const { errors } = validateRootDirs([builtinPagesRoot('pages'), userRoot('ent', '.claude4spec/entities')]);
    expect(errors).toContain("config.json: 'ent' overlaps write-target 'entities'");
  });

  it('validateRootDirs rejects a root overlapping the .claude4spec/plugins write-target', () => {
    const { errors } = validateRootDirs([builtinPagesRoot('pages'), userRoot('gen', '.claude4spec/plugins')]);
    expect(errors).toContain("config.json: 'gen' overlaps write-target '.claude4spec/plugins'");
  });

  it('validateRootDirs returns only errors', () => {
    expect(Object.keys(validateRootDirs([builtinPagesRoot('pages')]))).toEqual(['errors']);
  });

  it('[ac:ac-korzen-uzytkownika-z-dir-przechodzi-w] dir: "." passes validateRootDirs — the namespace of "." excludes .claude4spec/', () => {
    expect(validateRootDirs([builtinPagesRoot('.')]).errors).toEqual([]);
  });

  it('[ac:ac-korzen-uzytkownika-z-dir-rownym-claud] dir under .claude4spec/plans is an overlap error', () => {
    const { errors } = validateRootDirs([builtinPagesRoot('pages'), userRoot('x', '.claude4spec/plans/x')]);
    expect(errors).toContain("config.json: 'x' overlaps write-target 'plans'");
    // …and a root AT the system root's dir too.
    expect(validateRootDirs([builtinPagesRoot('.claude4spec/plans')]).errors).toContain(
      "config.json: 'pages' overlaps write-target 'plans'",
    );
  });

  it('validateRootDirs flags two user roots on the same dir', () => {
    const { errors } = validateRootDirs([builtinPagesRoot('shared'), userRoot('b', 'shared')]);
    expect(errors).toContain("config.json: 'pages' overlaps write-target 'b'");
  });

  it('validateRootDirs allows a root nested under another root inside a dot-directory', () => {
    // Two roots that never see each other's files: the namespace of '.' skips the
    // dot-dir, and the one inside it never climbs out.
    // (2.1.9: not `.claude4spec/skills` — that is the `skills` system root's own dir now.)
    const notes = userRoot('notes', '.notes');
    expect(validateRootDirs([builtinPagesRoot('.'), notes]).errors).toEqual([]);
    // Order must not change the verdict either.
    expect(validateRootDirs([notes, builtinPagesRoot('.')]).errors).toEqual([]);

    expect(validateRootDirs([userRoot('docs', 'docs'), userRoot('arch', 'docs/.archive')]).errors).toEqual([]);
  });

  it('validateRootDirs still flags a root nested under another when the namespace DOES reach it', () => {
    const docs = userRoot('docs', 'docs');
    // No dot segment on the way down — both namespaces hold the same files.
    expect(validateRootDirs([docs, userRoot('sub', 'docs/sub')]).errors).toHaveLength(1);
    // And a root at '.' still swallows an ordinary sibling directory.
    expect(validateRootDirs([builtinPagesRoot('.'), docs]).errors).toHaveLength(1);
  });

  it('validateRootDirs verdict does not depend on the order of roots[]', () => {
    const a = userRoot('a', 'shared');
    const b = userRoot('b', 'shared/nested');
    const forward = validateRootDirs([builtinPagesRoot('pages'), a, b]).errors.length;
    const reversed = validateRootDirs([builtinPagesRoot('pages'), b, a]).errors.length;
    expect(forward).toBeGreaterThan(0);
    expect(reversed).toBe(forward);
  });

  it('validateRootDirs refuses .claude4spec/skills as a user root — 2.1.9: the fixed dir of the `skills` system root (M52), a D4 overlap', () => {
    expect(validateRootDirs([builtinPagesRoot('pages'), userRoot('gen', '.claude4spec/skills')]).errors).toEqual([
      "config.json: 'gen' overlaps write-target 'skills'",
    ]);
  });

  it('validateRootDirs allows .notes and docs as user roots next to the base root', () => {
    expect(
      validateRootDirs([builtinPagesRoot('pages'), userRoot('notes', '.notes'), userRoot('docs', 'docs')]).errors,
    ).toHaveLength(0);
  });

  it('[ac:ac-korzen-uzytkownika-o-identyfikatorze] roots[] entry with id plans is a reserved-identifier error', () => {
    expect(() => parseRootsArray([builtinPagesRoot(), userRoot('plans', 'my-plans')])).toThrow(
      /root id 'plans' is reserved for a system root/,
    );
    // Every system-root id, on read as well as on write.
    for (const id of ['plans', 'briefs', 'patches', 'entities', 'releases']) {
      expect(() => parseRootsArray([builtinPagesRoot(), userRoot(id, `x-${id}`)], { reservedIds: 'warn', idShape: 'warn' })).toThrow(
        /reserved for a system root/,
      );
    }
    writeRaw({ $schemaVersion: 4, name: 'X', roots: [builtinPagesRoot(), userRoot('plans', 'my-plans')] });
    expect(() => readConfig(dir)).toThrow(/root id 'plans' is reserved for a system root/);
    fs.rmSync(configPath(dir));
    expect(() => writeConfig(dir, { roots: [builtinPagesRoot(), userRoot('plans', 'my-plans')] })).toThrow(
      /reserved for a system root/,
    );
  });

  it('[ac:ac-projekt-ktorego-roots-zawiera-wpis-o] a project whose roots[] holds an entry with id skills does not start — reading its config fails with the reserved-identifier error', () => {
    writeRaw({ $schemaVersion: 4, name: 'X', roots: [builtinPagesRoot(), userRoot('skills', 'my-skills')] });
    expect(() => readConfig(dir)).toThrow(/root id 'skills' is reserved for a system root/);
    // Even under the lenient read options, the reserved id stays an error.
    expect(() =>
      parseRootsArray([builtinPagesRoot(), userRoot('skills', 'my-skills')], { reservedIds: 'warn', idShape: 'warn' }),
    ).toThrow(/reserved for a system root/);
  });

  it('[ac:ac-konfiguracja-ktorej-roots-nie-ma-dokl] config without exactly one builtin is rejected on read and on write', () => {
    writeRaw({ $schemaVersion: 4, name: 'X', roots: [userRoot('docs', 'docs')] });
    expect(() => readConfig(dir)).toThrow(/exactly one root must have builtin: true \(found 0\)/);
    writeRaw({ $schemaVersion: 4, name: 'X', roots: [builtinPagesRoot(), { ...builtinPagesRoot('docs'), id: 'docs' }] });
    expect(() => readConfig(dir)).toThrow(/exactly one root must have builtin: true \(found 2\)/);

    fs.rmSync(configPath(dir));
    expect(() => writeConfig(dir, { roots: [userRoot('docs', 'docs')] })).toThrow(/found 0/);
    expect(() =>
      writeConfig(dir, { roots: [builtinPagesRoot(), { ...builtinPagesRoot('docs'), id: 'docs' }] }),
    ).toThrow(/found 2/);
    // Nothing was written by the refused writes.
    expect(fs.existsSync(configPath(dir))).toBe(false);
  });

  it('[ac:ac-wpis-roots-z-polem-spoza-id-name-dir] unknown field on a roots[] entry loads without error and the root keeps exactly its own keys', () => {
    writeRaw({
      $schemaVersion: 4,
      name: 'X',
      roots: [{ ...builtinPagesRoot(), releasable: false, foo: 1 }, { ...userRoot('docs', 'docs'), sidebar: 'hidden', linkTargets: ['ghost'] }],
    });
    const cfg = readConfig(dir);
    expect(cfg.roots).toEqual([
      { id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true },
      { id: 'docs', name: 'docs', dir: 'docs', kind: 'pages', builtin: false },
    ]);
    for (const r of cfg.roots) expect(Object.keys(r).sort()).toEqual(['builtin', 'dir', 'id', 'kind', 'name']);
  });

  it('[ac:ac-config-json-z-kluczem-dir-dla-planow] plansDir in config.json is ignored with a warning and absent from the read config', () => {
    writeRaw({ $schemaVersion: 4, name: 'X', roots: [builtinPagesRoot()], plansDir: 'docs/plans' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const cfg = readConfig(dir);
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/plansDir/));
      expect('plansDir' in cfg).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  it('a legacy *Dir equal to the fixed system dir is ignored silently', () => {
    writeRaw({ $schemaVersion: 4, name: 'X', roots: [builtinPagesRoot()], briefsDir: '.claude4spec/briefs' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const cfg = readConfig(dir);
      expect(warn).not.toHaveBeenCalled();
      expect('briefsDir' in cfg).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  it('parseRootsArray rejects a root id that a route already claims', () => {
    /**
     * 0.2.13 mounts the cross-root `search_pages` rendering at
     * `GET /api/pages/search`, ahead of `/api/pages/:rootId`. A root called
     * `search` would lose that path SILENTLY, so the id is refused at config
     * validation, where the collision is visible.
     */
    const search = userRoot('search', 'search');
    expect(() => parseRootsArray([builtinPagesRoot(), search])).toThrow(/reserved/);
    // Only the ids a route actually claims — this is a reserved LIST, not a
    // blanket restriction on what a root may be called.
    expect(() => parseRootsArray([builtinPagesRoot(), { ...search, id: 'searches', dir: 'searches' }])).not.toThrow();
  });

  /**
   * 0.2.101 — rule 5 rewritten: the base root is the entry carrying
   * `builtin: true`, and there must be exactly one. The identifier `'pages'`
   * became nothing but the default a new project starts with.
   */
  it('parseRootsArray requires exactly one builtin root, whatever its id', () => {
    // `skills` is a reserved system-root id since 2.1.9 — use an ordinary user id.
    const notes = userRoot('notes', 'notes');
    expect(() => parseRootsArray([notes])).toThrow(/exactly one root must have builtin: true \(found 0\)/);
    expect(() =>
      parseRootsArray([builtinPagesRoot(), { ...builtinPagesRoot(), id: 'docs', dir: 'docs' }]),
    ).toThrow(/exactly one root must have builtin: true \(found 2\)/);
    // The BASE root renamed away from `pages`, with no entry of that name left,
    // is a perfectly ordinary config — this is the whole point of 0.2.101.
    expect(() => parseRootsArray([{ ...builtinPagesRoot(), id: 'docs' }, notes])).not.toThrow();
  });

  it('parseRootsArray requires builtin on every entry', () => {
    expect(() => parseRootsArray([builtinPagesRoot(), { id: 'docs', name: 'Docs', dir: 'docs', kind: 'pages' }])).toThrow(
      /roots\[1\]\.builtin/,
    );
  });

  it('parseRootsArray rejects a root id that is not a kebab-case slug', () => {
    for (const bad of ['', 'Pages', 'my pages', 'a/b', '-lead', 'trail-', 'double--dash']) {
      expect(() => parseRootsArray([{ ...builtinPagesRoot(), id: bad }])).toThrow(
        bad === '' ? /expected non-empty string/ : /must be a kebab-case slug/,
      );
    }
  });

  /**
   * The slug rule arrived in 0.2.101; earlier releases accepted any non-empty
   * id. A config already on disk must keep loading — the read path warns, only
   * a write refuses.
   */
  it('readConfig still loads a config written before the slug rule, with a warning', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-legacy-id-'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const file = configPath(dir);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const legacy = userRoot('api_docs', 'api_docs');
      fs.writeFileSync(
        file,
        JSON.stringify({ $schemaVersion: 4, name: 'X', roots: [builtinPagesRoot(), legacy] }, null, 2),
      );
      expect(readConfig(dir).roots.map((r) => r.id)).toEqual(['pages', 'api_docs']);
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/invalid root id 'api_docs'/));
      // …while a write carrying a non-slug id is still refused.
      expect(() => parseRootsArray([builtinPagesRoot(), legacy])).toThrow(/must be a kebab-case slug/);
    } finally {
      warn.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  /**
   * Rule 7 — an identifier a rename retired stays taken forever. Supplied by the
   * WRITE paths only; the boot read never passes it, so a project already on
   * disk cannot become unloadable because of the sidecar registry.
   */
  it('parseRootsArray refuses a retired id when the caller supplies the retired set', () => {
    const roots = [{ ...builtinPagesRoot(), id: 'docs', dir: 'docs' }];
    expect(() => parseRootsArray(roots)).not.toThrow();
    expect(() => parseRootsArray(roots, { retiredIds: new Set(['docs']) })).toThrow(
      /root id 'docs' was retired by an earlier rename/,
    );
  });

  it('parseRootsArray rejects a root dir escaping cwd', () => {
    expect(() => parseRootsArray([{ ...builtinPagesRoot('../evil') }])).toThrow(/relative path inside cwd/);
  });

  // 2.1.169 (M01 `nai0sy86`, `m01rootsval`): every roots[] entry carries a
  // mandatory `kind`; the rules bound to it and to the project's capabilities.
  const codeRoot = (id: string, d: string): Root => ({ id, name: id, dir: d, kind: 'sources' });
  const CODEBASE = new Set(['sources', 'multi-root']);
  const SPEC = new Set(['pages', 'multi-root']);
  const SKILL = new Set(['pages']);

  it('[ac:ac-wczytanie-config-json-ktorego-wpis-ro] reading a config.json whose roots[] entry has no kind fails validation — the project does not start', () => {
    writeRaw({ $schemaVersion: 5, name: 'X', roots: [{ id: 'pages', name: 'Pages', dir: 'pages', builtin: true }] });
    expect(() => readConfig(dir)).toThrow(/root 'pages' \(roots\[0\]\) has no kind/);
    // No default either for an unknown value.
    writeRaw({ $schemaVersion: 5, name: 'X', roots: [{ ...builtinPagesRoot(), kind: 'code' }] });
    expect(() => readConfig(dir)).toThrow(/has kind "code"/);
  });

  it('[ac:ac-zapis-konfiguracji-z-wpisem-roots-kin] a roots[] write with a `kind: sources` entry carrying builtin is refused', () => {
    expect(() => parseRootsArray([{ ...codeRoot('code', '.'), builtin: false }], { capabilities: CODEBASE })).toThrow(
      /must not carry builtin/,
    );
    expect(() => writeConfig(dir, { roots: [builtinPagesRoot(), { ...codeRoot('code', 'src'), builtin: true }] })).toThrow(
      /must not carry builtin/,
    );
    expect(fs.existsSync(configPath(dir))).toBe(false);
  });

  it('[ac:ac-zapis-roots-bez-zadnego-wpisu-kind-so] a roots[] write without any `kind: sources` entry in a codebase project is refused', () => {
    expect(() => parseRootsArray([], { capabilities: CODEBASE })).toThrow(/at least one root of kind 'sources'/);
    expect(() => parseRootsArray([codeRoot('code', '.')], { capabilities: CODEBASE })).not.toThrow();
    // A `pages` entry is not admitted there at all.
    expect(() => parseRootsArray([builtinPagesRoot()], { capabilities: CODEBASE })).toThrow(/does not admit/);
  });

  // 2.2.8 (M01 `m01rootsval` pt 5): rule 5 covers every subject of the type
  // whose root kind has the source config — rule 10 is withdrawn as a separate
  // rule (its number reserved), the `sources` case is rule 5's general form.
  it('rule 5: a type with `pages` and `sources` needs a `sources` root beside the builtin `pages` root', () => {
    const both = new Set(['pages', 'sources']);
    expect(() => parseRootsArray([builtinPagesRoot()], { capabilities: both })).toThrow(
      /a project with the subject "sources" needs at least one root of kind 'sources'/,
    );
    expect(() => parseRootsArray([builtinPagesRoot(), codeRoot('code', 'src')], { capabilities: both })).not.toThrow();
  });

  it('rule 5: a type with `pages` and `sources` needs the builtin `pages` root beside a `sources` root', () => {
    const both = new Set(['pages', 'sources']);
    expect(() => parseRootsArray([codeRoot('code', 'src')], { capabilities: both })).toThrow(
      /exactly one root must have builtin: true \(found 0\)/,
    );
  });

  it('rule 5 is a hard error on load for a type subject without its root', () => {
    const both = new Set(['pages', 'sources']);
    setProjectTypeCapabilities((t) => (t === 'mixed' ? both : undefined));
    try {
      writeRaw({ $schemaVersion: 5, name: 'X', projectType: 'mixed', roots: [builtinPagesRoot()] });
      expect(() => readConfig(dir)).toThrow(/a project with the subject "sources" needs at least one root of kind 'sources'/);
      writeRaw({ $schemaVersion: 5, name: 'X', projectType: 'mixed', roots: [codeRoot('code', 'src')] });
      expect(() => readConfig(dir)).toThrow(/exactly one root must have builtin: true \(found 0\)/);
    } finally {
      setProjectTypeCapabilities(() => undefined);
    }
  });

  it('[ac:ac-zapis-roots-w-ktorym-wpis-o-juz-zapis] a roots[] write in which an already saved id carries another kind is refused', () => {
    const caps = new Set(['pages', 'sources', 'multi-root']);
    const previous = [builtinPagesRoot(), userRoot('docs', 'docs')];
    expect(() =>
      parseRootsArray([builtinPagesRoot(), codeRoot('docs', 'docs')], { capabilities: caps, previous }),
    ).toThrow(/root 'docs' cannot change its kind from 'pages' to 'sources'/);
    // The same kind, or a new id, passes. (Rule 5: the subject `sources` needs its root beside them.)
    expect(() =>
      parseRootsArray([builtinPagesRoot(), userRoot('docs', 'guides'), codeRoot('code', 'src')], { capabilities: caps, previous }),
    ).not.toThrow();
    expect(() => parseRootsArray([builtinPagesRoot(), codeRoot('api', 'api')], { capabilities: caps, previous })).not.toThrow();
  });

  it('[ac:ac-zapis-roots-z-drugim-wpisem-w-projekc] a second entry of the same kind without multi-root is a validation error', () => {
    expect(() => parseRootsArray([builtinPagesRoot(), userRoot('docs', 'docs')], { capabilities: SKILL })).toThrow(
      /at most one root of each kind .*\(extra: "docs" \(pages\)\)/,
    );
    expect(() => parseRootsArray([builtinPagesRoot(), userRoot('docs', 'docs')], { capabilities: SPEC })).not.toThrow();
  });

  it('[ac:ac-zapis-roots-z-korzeniami-kodu-api-dir] code roots `api` and `frontend` in a codebase project are accepted', () => {
    const roots = [codeRoot('api', 'api'), codeRoot('frontend', 'frontend')];
    expect(parseRootsArray(roots, { capabilities: CODEBASE })).toEqual(roots);
    expect(validateRootDirs(roots, CODEBASE).errors).toEqual([]);
  });

  it('[ac:ac-zapis-roots-z-korzeniem-kodu-na-dir-i] a code root on `.` and a second one on `api` overlap', () => {
    const { errors } = validateRootDirs([codeRoot('code', '.'), codeRoot('api', 'api')], CODEBASE);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/overlaps/);
  });

  it('[ac:ac-dir-rootu-nie-moze-overlappowac-write-ta] a user root of any kind overlapping a system root or .claude4spec/plugins is an error', () => {
    expect(validateRootDirs([codeRoot('code', '.claude4spec/briefs')], CODEBASE).errors).toContain(
      "config.json: 'code' overlaps write-target 'briefs'",
    );
    expect(validateRootDirs([codeRoot('gen', '.claude4spec/plugins')], CODEBASE).errors).toContain(
      "config.json: 'gen' overlaps write-target '.claude4spec/plugins'",
    );
    expect(validateRootDirs([builtinPagesRoot('pages'), codeRoot('pages-code', 'pages/src')]).errors).toHaveLength(1);
    expect(validateRootDirs([codeRoot('notes', '.notes'), codeRoot('docs', 'docs')], CODEBASE).errors).toEqual([]);
  });

  it('[ac:ac-projekt-ktorego-konfiguracja-nie-zawi] a config with no `pages` id and the base root `docs` loads without a validation error', () => {
    writeRaw({ $schemaVersion: 5, name: 'X', roots: [{ ...builtinPagesRoot('docs'), id: 'docs' }] });
    expect(readConfig(dir).roots).toEqual([{ id: 'docs', name: 'Pages', dir: 'docs', kind: 'pages', builtin: true }]);
  });

  it('[ac:ac-get-api-config-w-projekcie-typu-codeb] a codebase config reads back its `kind: sources` roots without builtin', () => {
    writeRaw({ $schemaVersion: 5, name: 'X', projectType: 'codebase', roots: [codeRoot('code', '.')] });
    const cfg = readConfig(dir);
    expect(cfg.roots).toEqual([{ id: 'code', name: 'code', dir: '.', kind: 'sources' }]);
    // A write keeps the file shape: `builtin` on `pages` entries only.
    writeConfig(dir, { roots: [codeRoot('api', 'api'), codeRoot('frontend', 'frontend')] });
    const raw = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as { roots: Record<string, unknown>[] };
    for (const r of raw.roots) expect(Object.keys(r)).toEqual(['id', 'name', 'dir', 'kind']);
  });

  it('[ac:ac-get-api-config-w-projekcie-typu-codeb] a codebase file without roots reads no default base root of kind pages; a spec file keeps it', () => {
    setProjectTypeCapabilities((t) => (t === 'codebase' ? CODEBASE : t === 'spec' ? SPEC : undefined));
    try {
      writeRaw({ $schemaVersion: 5, name: 'X', projectType: 'codebase' });
      expect(readConfig(dir).roots.some((r) => r.kind === 'pages')).toBe(false);
      writeRaw({ $schemaVersion: 5, name: 'X' });
      expect(readConfig(dir).roots).toEqual([builtinPagesRoot()]);
    } finally {
      setProjectTypeCapabilities(() => undefined);
    }
  });

  it('[ac:ac-get-api-config-w-projekcie-typu-codeb] a codebase file without the roots key reads the one bootstrap code root', () => {
    setProjectTypeCapabilities((t) => (t === 'codebase' ? CODEBASE : t === 'spec' ? SPEC : undefined));
    try {
      writeRaw({ $schemaVersion: 5, name: 'X', projectType: 'codebase' });
      expect(readConfig(dir).roots).toEqual([bootstrapCodeRoot()]);
      expect(bootstrapCodeRoot()).toEqual({ id: 'code', name: 'Code', dir: '.', kind: 'sources' });
      // A file that holds `roots` keeps exactly what it holds.
      writeRaw({ $schemaVersion: 5, name: 'X', projectType: 'codebase', roots: [codeRoot('api', 'api')] });
      expect(readConfig(dir).roots).toEqual([codeRoot('api', 'api')]);
      // A spec file without `roots` gets no code root.
      writeRaw({ $schemaVersion: 5, name: 'X' });
      expect(readConfig(dir).roots.some((r) => r.kind === 'sources')).toBe(false);
    } finally {
      setProjectTypeCapabilities(() => undefined);
    }
  });
});

// 0.2.8 (C23): one central normalizer applies default values deeply at read
// time, so consumers never re-apply them with `??`. These cases pin the four
// rules the normalizer must obey — the fourth (arrays replace wholesale) is the
// one a naive deep-merge gets wrong.
describe('config — central default normalizer (C23, 0.2.8)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-norm-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const write = (cfg: Record<string, unknown>) => {
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ $schemaVersion: 4, name: 'X', ...cfg }));
  };

  it('fills every nested branch a config omits entirely', () => {
    write({});
    const cfg = readConfig(dir);
    expect(cfg.agent).toEqual({
      // 0.2.112: absent = OFF (was `true`) — no migration, no schema bump.
      claudeUsePreset: false,
      conversationalLanguage: null,
      allowedPaths: [],
      disallowedPaths: [],
      disableDirectFilesystemAccess: true,
    });
    // 2.1.158 (M28): no `git` branch — git sync has no settings.
    expect('git' in cfg).toBe(false);
    expect(cfg.consistency).toEqual({ requireAcCoverage: 'off', requireModuleAc: 'off', requireTagConsumer: 'off' });
    // 2.1.21: no plugins branch is defaulted.
    expect('plugins' in cfg).toBe(false);
  });

  it('merges a partial branch instead of replacing it', () => {
    write({ agent: { conversationalLanguage: 'Polski' } });
    const cfg = readConfig(dir);
    expect(cfg.agent.conversationalLanguage).toBe('Polski');
    expect(cfg.agent.claudeUsePreset).toBe(false);
    expect(cfg.agent.disableDirectFilesystemAccess).toBe(true);
  });

  it('keeps an explicit null where null carries meaning (writingStyle)', () => {
    write({ writingStyle: null });
    const cfg = readConfig(dir);
    expect(cfg.writingStyle).toBeNull();
  });

  it('keeps an explicit null inside a nested branch', () => {
    write({ agent: { conversationalLanguage: null } });
    const cfg = readConfig(dir);
    expect(cfg.agent.conversationalLanguage).toBeNull();
  });

  it('replaces arrays wholesale — never element-wise', () => {
    write({
      roots: [{ ...builtinPagesRoot('docs') }],
      agent: { allowedPaths: ['/only'] },
    });
    const cfg = readConfig(dir);
    expect(cfg.roots).toHaveLength(1);
    expect(cfg.roots[0]!.dir).toBe('docs');
    expect(cfg.agent.allowedPaths).toEqual(['/only']);
  });

  it('[section:o4ju2d7m] the plugin blacklist: absent reads as [] (no plugin disabled), [] and any names are kept, a non-list stops the load', () => {
    write({});
    expect(readDisabledPlugins(readConfig(dir))).toEqual([]);
    write({ [DISABLED_PLUGINS_KEY]: [] });
    expect(readDisabledPlugins(readConfig(dir))).toEqual([]);
    write({ [DISABLED_PLUGINS_KEY]: ['@c4s/plugin-api-contracts', 'not-in-the-pool'] });
    expect(readDisabledPlugins(readConfig(dir))).toEqual(['@c4s/plugin-api-contracts', 'not-in-the-pool']);
    write({ [DISABLED_PLUGINS_KEY]: 'all' });
    expect(() => readConfig(dir)).toThrow(new RegExp(DISABLED_PLUGINS_KEY));
  });

  it('a leftover `entities` key (the removed type whitelist) is ignored with a warning and left in the file untouched', () => {
    write({ entities: ['endpoint'] });
    const before = fs.readFileSync(configPath(dir), 'utf8');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setRegisteredConfigPaths([['name'], ['roots'], [DISABLED_PLUGINS_KEY]]);
    try {
      const cfg = readConfig(dir) as unknown as Record<string, unknown>;
      expect(cfg.entities).toBeUndefined();
      expect(cfg[DISABLED_PLUGINS_KEY]).toEqual([]);
      expect(warn.mock.calls.map(([m]) => String(m)).some((m) => m.includes("'entities' has no row in the settings registry"))).toBe(true);
    } finally {
      setRegisteredConfigPaths(null);
      warn.mockRestore();
    }
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(before);
  });

  it('does not persist the normalized branches — defaults stay live for the project', () => {
    write({ writingStyle: null });
    writeConfig(dir, { name: 'Renamed' });
    const onDisk = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as Record<string, unknown>;
    expect(onDisk.name).toBe('Renamed');
    expect(onDisk.git).toBeUndefined();
    expect(onDisk.agent).toBeUndefined();
    expect(onDisk.consistency).toBeUndefined();
    // …while the read-back view still carries them.
    expect(readConfig(dir).agent.claudeUsePreset).toBe(false);
  });

  it('a fresh bootstrap writes only the historical key set', () => {
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-boot-'));
    try {
      const { config, created } = loadOrCreateConfig(fresh);
      expect(created).toBe(true);
      // Normalized in memory…
      expect('git' in config).toBe(false);
      expect(config.agent.claudeUsePreset).toBe(false);
      // …absent on disk.
      const onDisk = JSON.parse(fs.readFileSync(configPath(fresh), 'utf8')) as Record<string, unknown>;
      expect(onDisk.git).toBeUndefined();
      expect(onDisk.agent).toBeUndefined();
      expect(onDisk.plugins).toBeUndefined();
      expect(onDisk.onboardingCompleted).toBe(false);
      expect(onDisk.roots).toEqual([{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }]);
      // 2.1.8: the artifact dir keys are gone — system roots live in code.
      for (const k of ['plansDir', 'briefsDir', 'patchesDir', 'entitiesDir', 'releasesDir']) {
        expect(k in onDisk).toBe(false);
      }
    } finally {
      fs.rmSync(fresh, { recursive: true, force: true });
    }
  });
});

/**
 * 2.1.8 — the envelope of `.claude4spec/config.json` (code-snippet
 * `config-json-shape`): the current version and the top-level keys; `roots[]`
 * entries are `{ id, name, dir, kind }` (+ `builtin` on a `pages` entry, 2.1.169),
 * and the system roots have no keys.
 */
describe('config — the config.json envelope (2.1.8)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-shape-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const ENVELOPE_KEYS = [
    '$schemaVersion',
    'name',
    'description',
    'language',
    'writingStyle',
    'roots',
    // 2.2.26: `entities` (the removed type whitelist) is no envelope key any more.
    'elementsMenu',
    'agent',
    'git',
    'consistency',
    // 2.1.117 (snippet `config-json-shape`, v5): the project's command registry.
    'commands',
    // 2.2.8 (M77 `m5rt1n64`, v6): the access relation, right before `onboardingCompleted`.
    'access',
    'onboardingCompleted',
    // 2.1.77 (M01 `v878dqht`, M26 key table): the bootstrap set writes `projectType`
    // even when it is the default; the snippet does not list it yet — ASSUMPTION:dev-0808.
    'projectType',
  ];

  it('[entity:config-json-shape] a fresh file is version 6, uses only envelope keys, roots entries carry id, name, dir, kind and builtin, no system-root key exists and plugins is neither scaffolded nor reserved', () => {
    loadOrCreateConfig(dir);
    const raw = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as Record<string, unknown>;
    expect(raw.$schemaVersion).toBe(6);
    for (const key of Object.keys(raw)) expect(ENVELOPE_KEYS, key).toContain(key);
    for (const key of ['plansDir', 'briefsDir', 'patchesDir', 'entitiesDir', 'releasesDir']) expect(raw).not.toHaveProperty(key);
    const roots = raw.roots as Array<Record<string, unknown>>;
    expect(roots).toEqual([{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true }]);

    // A full write keeps to the same envelope: every key it persists is one of the snippet's.
    writeConfig(dir, {
      description: 'd',
      language: 'English',
      agent: { claudeUsePreset: true } as never,
      git: { enabled: true } as never,
    });
    const after = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as Record<string, unknown>;
    for (const key of Object.keys(after)) expect(ENVELOPE_KEYS, key).toContain(key);
    expect(after.$schemaVersion).toBe(6);

    // 2.1.50: `elementsMenu` — type entries (visible or hidden) and groups with
    // label/icon/types — round-trips through the loader as the file holds it.
    const menu = [
      { type: 'endpoint' },
      { group: 'Data', icon: 'database', types: ['dto', 'db-table'] },
      { group: 'Tests', types: ['ac'] },
      { type: 'code-snippet', hidden: true },
    ];
    writeConfig(dir, { elementsMenu: menu } as never);
    const withMenu = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as Record<string, unknown>;
    for (const key of Object.keys(withMenu)) expect(ENVELOPE_KEYS, key).toContain(key);
    expect(withMenu.elementsMenu).toEqual(menu);
    expect(readConfig(dir).elementsMenu).toEqual(menu);
    expect(withMenu.$schemaVersion).toBe(6);

    // 2.1.21: `plugins` left the envelope — not scaffolded, and not a reserved key a write keeps.
    expect(ENVELOPE_KEYS).not.toContain('plugins');
    expect(raw).not.toHaveProperty('plugins');
    writeConfig(dir, { plugins: { 'c4s-plugin-x': { on: true } } } as never);
    expect(JSON.parse(fs.readFileSync(configPath(dir), 'utf8'))).not.toHaveProperty('plugins');
    expect('plugins' in readConfig(dir)).toBe(false);
  });

  it('[entity:config-json-shape] 2.1.55: `remoteProjectId` is not an envelope key — neither scaffolded nor read, and a write drops a legacy one', () => {
    expect(ENVELOPE_KEYS).not.toContain('remoteProjectId');
    loadOrCreateConfig(dir);
    expect(JSON.parse(fs.readFileSync(configPath(dir), 'utf8'))).not.toHaveProperty('remoteProjectId');

    // A legacy file still carrying the key (from before 2.1.55) loads without an
    // error — even a value of the wrong type is not validated any more — and the
    // loaded config does not expose it.
    const file = configPath(dir);
    const legacy = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(file, JSON.stringify({ ...legacy, remoteProjectId: 42 }));
    expect('remoteProjectId' in readConfig(dir)).toBe(false);

    // The next write persists only envelope keys: the legacy key is gone.
    writeConfig(dir, { description: 'after' });
    const after = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    expect(after).not.toHaveProperty('remoteProjectId');
    expect(after.description).toBe('after');
  });

  it('a legacy file with *Dir keys and extra per-root fields is not rewritten and stays at version 4', () => {
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const text = JSON.stringify({
      $schemaVersion: 4,
      name: 'X',
      roots: [{ id: 'pages', name: 'Pages', dir: 'pages', kind: 'pages', builtin: true, briefTarget: true }],
      briefsDir: 'docs/briefs',
    });
    fs.writeFileSync(file, text);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      loadOrCreateConfig(dir);
      readConfig(dir);
    } finally {
      warn.mockRestore();
    }
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
  });
});

/**
 * 2.1.50 (M13 `5kkkih9i`, `o4ju2d7m`) — `elementsMenu` on LOAD: the save rules
 * (2–5) do not apply — a file breaking them (typically after a git merge) loads
 * without an error and is not rewritten — while a bad SHAPE (rule 1: not an
 * array, an entry with neither or both of `type`/`group`, `hidden` on a group)
 * stays a hard load error, as for any key.
 */
describe('config — elementsMenu on load (2.1.50)', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-menu-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const write = (elementsMenu: unknown): string => {
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const text = JSON.stringify({ $schemaVersion: 4, name: 'X', elementsMenu });
    fs.writeFileSync(file, text);
    return text;
  };

  it('[ac:ac-plik-z-typem-obecnym-w-elementsmenu-d] a file with a type present twice in elementsMenu loads without an error and is not rewritten', () => {
    const menu = [{ type: 'endpoint' }, { group: 'API', types: ['endpoint', 'dto'] }, { type: 'dto', hidden: true }];
    const text = write(menu);
    expect(() => readConfig(dir)).not.toThrow();
    expect(readConfig(dir).elementsMenu).toEqual(menu);
    expect(() => loadOrCreateConfig(dir)).not.toThrow();
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(text);
  });

  it('[section:5kkkih9i] empty, blank or duplicated group labels and a group without types load without an error', () => {
    const menu = [
      { group: '', types: ['endpoint'] },
      { group: '   ', types: ['dto'] },
      { group: 'Data', types: [] },
      { group: 'API', types: ['ac'] },
      { group: 'api', types: ['db-table'] },
    ];
    write(menu);
    expect(readConfig(dir).elementsMenu).toEqual(menu);
  });

  it('[section:5kkkih9i] a bad shape of the key stays a hard load error', () => {
    for (const bad of [
      { menu: { type: 'endpoint' }, message: /elementsMenu must be an array/ },
      { menu: 'endpoint', message: /elementsMenu must be an array/ },
      { menu: [{ icon: 'folder' }], message: /elementsMenu\[0\] must have exactly one of 'type' and 'group'/ },
      { menu: [{ type: 'a' }, { type: 'b', group: 'G', types: ['b'] }], message: /elementsMenu\[1\] must have exactly one/ },
      { menu: [{ group: 'G', types: ['a'], hidden: true }], message: /elementsMenu\[0\]\.hidden is allowed only on a type entry/ },
      { menu: [{ group: 'G', types: 'a' }], message: /elementsMenu\[0\]\.types must be string\[\]/ },
      { menu: ['endpoint'], message: /elementsMenu\[0\] must be an object/ },
    ]) {
      write(bad.menu);
      expect(() => readConfig(dir), JSON.stringify(bad.menu)).toThrow(bad.message);
    }
  });

  it('an absent key stays absent — no default layout is materialized', () => {
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ $schemaVersion: 4, name: 'X' }));
    expect('elementsMenu' in readConfig(dir)).toBe(false);
  });
});

// 2.1.117 (M26 `hozcm4w5`, M68 `v38b9gxj`, snippet `config-json-shape`): file
// version 5 — the envelope carries the command registry `commands`; a v4 file is
// migrated lazily, at activation, moving `implementation.checks` into it.
describe('config — v5: the command registry `commands` (2.1.117)', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-v5-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const writeRaw = (cfg: Record<string, unknown>) => {
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
  };
  const onDisk = () => JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as Record<string, unknown>;
  const base = { name: 'X', roots: [builtinPagesRoot('pages')] };

  it('[section:hozcm4w5] the step 4 → 5 moves every check into `commands` (kind check, kebab-case id, same run and timeout) and drops `implementation.checks`', () => {
    writeRaw({
      $schemaVersion: 4,
      ...base,
      implementation: {
        gates: 'unit',
        checks: [
          { name: 'Type Check', run: './node_modules/.bin/tsc --noEmit', timeoutSeconds: 300 },
          { name: 'lint', run: 'npm run lint', timeoutSeconds: 120 },
        ],
      },
    });
    expect(configMigrationPending(dir)).toBe(true);
    const { migrated, config } = migrateConfigToV5(dir);
    expect(migrated).toBe(true);
    const raw = onDisk();
    expect(raw.$schemaVersion).toBe(5);
    expect(raw.commands).toEqual([
      { id: 'type-check', kind: 'check', run: './node_modules/.bin/tsc --noEmit', timeoutSeconds: 300 },
      { id: 'lint', kind: 'check', run: 'npm run lint', timeoutSeconds: 120 },
    ]);
    expect(raw.implementation).toEqual({ gates: 'unit' });
    expect(config.$schemaVersion).toBe(6);
    expect(normalizeCommandsConfig(config)).toEqual(raw.commands);
    // Idempotent: a second step `4 → 5` migrates nothing; only the step `5 → 6` is pending.
    expect(migrateConfigToV5(dir).migrated).toBe(false);
    expect(configMigrationPending(dir)).toBe(true);
    expect(migrateConfigToV6(dir).migrated).toBe(true);
    expect(configMigrationPending(dir)).toBe(false);
  });

  it('[section:v38b9gxj] colliding kebab-case ids get the suffix -2, -3…; an emptied `implementation` leaves the file', () => {
    writeRaw({
      $schemaVersion: 4,
      ...base,
      implementation: {
        checks: [
          { name: 'Unit tests', run: 'a', timeoutSeconds: 10 },
          { name: 'unit_tests', run: 'b', timeoutSeconds: 20 },
          { name: 'UNIT TESTS!', run: 'c', timeoutSeconds: 30 },
        ],
      },
    });
    migrateConfigToV5(dir);
    const raw = onDisk();
    expect((raw.commands as Array<{ id: string }>).map((c) => c.id)).toEqual(['unit-tests', 'unit-tests-2', 'unit-tests-3']);
    expect(raw).not.toHaveProperty('implementation');
  });

  it('[section:hozcm4w5] a v4 file without checks is still stamped 5 by the activation — once; a second activation leaves it byte for byte', () => {
    writeRaw({ $schemaVersion: 4, ...base, language: 'Polski' });
    expect(readConfig(dir).$schemaVersion).toBe(6);
    expect(configMigrationPending(dir)).toBe(true);
    expect(migrateConfigToV5(dir).migrated).toBe(true);
    expect(onDisk()).toEqual({ $schemaVersion: 5, ...base, language: 'Polski' });
    const text = fs.readFileSync(configPath(dir), 'utf8');
    expect(migrateConfigToV5(dir).migrated).toBe(false);
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(text);
    // 2.2.8: the step `5 → 6` follows; then nothing is pending.
    expect(migrateConfigToV6(dir).migrated).toBe(true);
    expect(configMigrationPending(dir)).toBe(false);
    writeConfig(dir, { language: 'English' });
    expect(onDisk()).toEqual({ $schemaVersion: 6, ...base, language: 'English' });
  });

  it('[section:hozcm4w5] a file already at 5 and a file from a newer version are not touched', () => {
    writeRaw({ $schemaVersion: 5, ...base, commands: [] });
    const text = fs.readFileSync(configPath(dir), 'utf8');
    expect(migrateConfigToV5(dir).migrated).toBe(false);
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(text);

    writeRaw({ $schemaVersion: 99, ...base });
    expect(() => migrateConfigToV5(dir)).toThrow(/schema version 99 not supported/);
    expect(onDisk().$schemaVersion).toBe(99);
  });

  it('[section:hozcm4w5] a check that breaks the rule of `commands` refuses the migration and leaves the file untouched', () => {
    writeRaw({ $schemaVersion: 4, ...base, implementation: { checks: [{ name: 'slow', run: 'npm test', timeoutSeconds: 7200 }] } });
    const text = fs.readFileSync(configPath(dir), 'utf8');
    expect(() => migrateConfigToV5(dir)).toThrow(/commands\[0\]\.timeoutSeconds/);
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(text);
  });

  it('[section:hozcm4w5] before the activation, a write to a v4 file still holding checks keeps it at 4 with its checks', () => {
    const checks = [{ name: 'lint', run: 'npm run lint', timeoutSeconds: 60 }];
    writeRaw({ $schemaVersion: 4, ...base, implementation: { checks } });
    writeConfig(dir, { language: 'English' });
    const raw = onDisk();
    expect(raw.$schemaVersion).toBe(4);
    expect(raw.implementation).toEqual({ checks });
    expect(raw).not.toHaveProperty('commands');
  });

  it('[section:v38b9gxj] `commands` is validated whole on read: id non-empty, unique, kebab-case; kind check|setup|other; run non-empty; timeoutSeconds 1..3600', () => {
    const ok = { id: 'typecheck', kind: 'check', run: 'tsc --noEmit', timeoutSeconds: 300 };
    writeRaw({ $schemaVersion: 5, ...base, commands: [ok, { id: 'install', kind: 'setup', run: 'npm ci', timeoutSeconds: 3600 }, { id: 'e2e-1', kind: 'other', run: 'x', timeoutSeconds: 1 }] });
    expect(normalizeCommandsConfig(readConfig(dir)).map((c) => c.id)).toEqual(['typecheck', 'install', 'e2e-1']);
    for (const [bad, message] of [
      ['nope', /commands must be a list/],
      [[null], /commands\[0\] must be an object/],
      [[{ ...ok, id: '' }], /commands\[0\]\.id must be a non-empty string/],
      [[{ ...ok, id: 'Type Check' }], /commands\[0\]\.id 'Type Check' must be in kebab-case/],
      [[{ ...ok, id: 'a--b' }], /kebab-case/],
      [[ok, { ...ok }], /commands\[1\]\.id 'typecheck' is not unique/],
      [[{ ...ok, kind: 'test' }], /commands\[0\]\.kind must be one of 'check' \| 'setup' \| 'other'/],
      [[{ ...ok, run: '  ' }], /commands\[0\]\.run must be a non-empty string/],
      [[{ ...ok, timeoutSeconds: 0 }], /commands\[0\]\.timeoutSeconds/],
      [[{ ...ok, timeoutSeconds: 3601 }], /commands\[0\]\.timeoutSeconds/],
      [[{ ...ok, timeoutSeconds: 1.5 }], /commands\[0\]\.timeoutSeconds/],
    ] as const) {
      writeRaw({ $schemaVersion: 5, ...base, commands: bad });
      expect(() => readConfig(dir), JSON.stringify(bad)).toThrow(message);
    }
  });

  it('[section:v38b9gxj] absent `commands` reads as [] and a fresh file writes no `commands` key', () => {
    writeRaw({ $schemaVersion: 5, ...base });
    expect(normalizeCommandsConfig(readConfig(dir))).toEqual([]);
    fs.rmSync(configPath(dir));
    loadOrCreateConfig(dir);
    expect(onDisk()).not.toHaveProperty('commands');
  });

  it('[section:v38b9gxj] `commands` is not writable through a config write of another key — the file keeps it as written', () => {
    const commands = [{ id: 'typecheck', kind: 'check', run: 'tsc', timeoutSeconds: 300 }];
    writeRaw({ $schemaVersion: 5, ...base, commands });
    writeConfig(dir, { language: 'English' });
    expect(onDisk().commands).toEqual(commands);
  });

  it('the check commands answer `implementation.checks` in the read view only, so the brief implementation keeps its checks after the move', () => {
    writeRaw({
      $schemaVersion: 5,
      ...base,
      commands: [
        { id: 'install', kind: 'setup', run: 'npm ci', timeoutSeconds: 600 },
        { id: 'typecheck', kind: 'check', run: 'tsc', timeoutSeconds: 300 },
      ],
    });
    expect(normalizeImplementationConfig(readConfig(dir)).checks).toEqual([{ name: 'typecheck', run: 'tsc', timeoutSeconds: 300 }]);
    writeConfig(dir, { language: 'English' });
    expect(onDisk()).not.toHaveProperty('implementation');
    // Where `implementation.checks` is inactive (no brief implementation), nothing is derived.
    setInactiveConfigPaths(() => [['implementation', 'checks']]);
    try {
      expect(normalizeImplementationConfig(readConfig(dir)).checks).toEqual([]);
    } finally {
      setInactiveConfigPaths(() => []);
    }
  });
});

// 2.2.47 (M26 `hozcm4w5`, M68 `v38b9gxj`; brief §2.6): version 7 — `params`
// needs it, a write stamps the version its content requires.
describe('config — $schemaVersion 7 and content-derived stamping (2.2.47)', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-v7-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const writeRaw = (cfg: Record<string, unknown>) => {
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
  };
  const onDisk = () => JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as Record<string, unknown>;
  const base = { name: 'X', roots: [builtinPagesRoot('pages')] };
  const plain = { id: 'typecheck', kind: 'check', run: 'tsc --noEmit', timeoutSeconds: 300 };
  const withParams = {
    id: 'test-files',
    kind: 'other',
    run: 'npx vitest run {{files}}',
    timeoutSeconds: 600,
    params: [{ name: 'files', description: 'Test files to run', required: false, multiple: true }],
  };

  it('the newest known version is 7; a file with params at 7 loads them', () => {
    expect(CURRENT_SCHEMA_VERSION).toBe(7);
    writeRaw({ $schemaVersion: 7, ...base, commands: [plain, withParams] });
    const config = readConfig(dir);
    expect(config.$schemaVersion).toBe(7);
    expect(normalizeCommandsConfig(config)[1]).toEqual(withParams);
  });

  it('[ac:ac-plik-z-schemaversion-6-i-wpisem-comma] a file at $schemaVersion 6 with a commands entry with non-empty params does not load', () => {
    writeRaw({ $schemaVersion: 6, ...base, commands: [plain, withParams] });
    expect(() => readConfig(dir)).toThrow();
    expect(() => loadOrCreateConfig(dir)).toThrow();
    // Empty `params` needs no version 7.
    writeRaw({ $schemaVersion: 6, ...base, commands: [{ ...plain, params: [] }] });
    expect(() => readConfig(dir)).not.toThrow();
  });

  it('[ac:ac-odmowa-wczytania-pliku-z-schemaversio] [ac:ac-odmowa-wczytania-pliku-z-schemaversio-2] the refusal names the key `params` with the command id, the file version and the required version 7', () => {
    writeRaw({ $schemaVersion: 6, ...base, commands: [plain, withParams] });
    const message = 'config.json: commands[1].params (id "test-files") requires "$schemaVersion": 7, file has 6';
    expect(() => readConfig(dir)).toThrow(message);
  });

  it('a file below 6 with params is refused on its own version, before any migration step — and left untouched', () => {
    writeRaw({ $schemaVersion: 5, ...base, commands: [withParams] });
    const text = fs.readFileSync(configPath(dir), 'utf8');
    const message = 'config.json: commands[0].params (id "test-files") requires "$schemaVersion": 7, file has 5';
    expect(() => configMigrationPending(dir)).toThrow(message);
    expect(() => migrateConfigToV6(dir)).toThrow(message);
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(text);
  });

  it('[ac:ac-zapis-pliku-config-json-bez-kluczy-wy] a write without keys needing more stamps $schemaVersion 6 — also from a file at 7 without params, and a fresh file', () => {
    writeRaw({ $schemaVersion: 6, ...base, commands: [plain] });
    writeConfig(dir, { language: 'English' });
    expect(onDisk().$schemaVersion).toBe(6);

    writeRaw({ $schemaVersion: 7, ...base, commands: [plain] });
    writeConfig(dir, { language: 'Polski' });
    expect(onDisk().$schemaVersion).toBe(6);

    fs.rmSync(configPath(dir));
    loadOrCreateConfig(dir);
    expect(onDisk().$schemaVersion).toBe(6);
  });

  it('[ac:ac-zapis-pliku-w-ktorym-ktorys-wpis-comm] a write of a file where some commands entry has non-empty params stamps $schemaVersion 7; removing the last params stamps 6 again', () => {
    writeRaw({ $schemaVersion: 7, ...base, commands: [plain, withParams] });
    writeConfig(dir, { language: 'English' });
    expect(onDisk().$schemaVersion).toBe(7);

    writeConfig(dir, { commands: [plain, withParams] as Config['commands'] });
    expect(onDisk().$schemaVersion).toBe(7);
    writeConfig(dir, { commands: [plain, { ...withParams, run: 'npx vitest run', params: [] }] as Config['commands'] });
    expect(onDisk().$schemaVersion).toBe(6);
  });

  it('[ac:ac-zapis-innego-klucza-w-pliku-z-niepust] a write of another key keeps `params` in the file', () => {
    writeRaw({ $schemaVersion: 7, ...base, commands: [plain, withParams] });
    writeConfig(dir, { language: 'English' });
    const raw = onDisk();
    expect(raw.commands).toEqual([plain, withParams]);
    expect(raw.language).toBe('English');
    expect(normalizeCommandsConfig(readConfig(dir))).toEqual([plain, withParams]);
  });

  it('a write in a project whose type lacks `commands` stamps the content as written — the inactive commands with params keep 7', () => {
    setInactiveConfigPaths((projectType) => (projectType === 'spec' ? [['commands']] : []));
    try {
      writeRaw({ $schemaVersion: 7, ...base, projectType: 'spec', commands: [withParams] });
      writeConfig(dir, { language: 'English' });
      const raw = onDisk();
      expect(raw.$schemaVersion).toBe(7);
      expect(raw.commands).toEqual([withParams]);
      expect(raw.language).toBe('English');
    } finally {
      setInactiveConfigPaths(() => []);
    }
  });

  it('[ac:ac-config-json-schemaversion-nowsza-ni] a file above 7 is refused with its version and update advice — not migrated, not written', () => {
    writeRaw({ $schemaVersion: 8, ...base, commands: [withParams] });
    const text = fs.readFileSync(configPath(dir), 'utf8');
    expect(() => readConfig(dir)).toThrow(/schema version 8 not supported .*update claude4spec/);
    for (const step of [migrateConfigToV3, migrateConfigToV4, migrateConfigToV5, migrateConfigToV6] as Array<(cwd: string) => unknown>) {
      expect(() => step(dir)).toThrow(/schema version 8/);
    }
    expect(() => configMigrationPending(dir)).toThrow(/schema version 8/);
    expect(() => writeConfig(dir, { language: 'English' })).toThrow(/schema version 8/);
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(text);
  });
});

// 2.2.8 (M77 `m5rt1n64`, `q7663nq1`, `9ck78djl`; brief §2.2): the `access` key.
describe('config — the `access` key (2.2.8, M77)', () => {
  let dir: string;
  // The modes every type carries (entries.ts `COMMON_OTHERS`).
  const others = { 'consultations:dispatch': 'open', 'workflow:dispatch': 'open', 'skills:read': 'pick' } as const;
  const facts = { others, contextTypes: ['chat', 'plan'] };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-access-'));
    setProjectTypeAccessFacts(() => facts);
  });
  afterEach(() => {
    setProjectTypeAccessFacts(() => undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const writeRaw = (cfg: Record<string, unknown>) => {
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
  };

  it('defaults to `{}` when the file has no key', () => {
    writeRaw({ $schemaVersion: 5, name: 'X' });
    expect(readConfig(dir).access).toEqual({});
  });

  it('[ac:2.7-01] a read keeps the entries in the file\'s order', () => {
    writeRaw({
      $schemaVersion: 5,
      name: 'X',
      access: {
        zeta: { allow: ['skills:read'] },
        '*': { deny: ['consultations:dispatch'] },
        alpha: { allow: { 'skills:read': ['chat'] }, deny: ['workflow:dispatch'] },
      },
    });
    const access = readConfig(dir).access;
    expect(Object.keys(access)).toEqual(['zeta', '*', 'alpha']);
    expect(access.alpha).toEqual({ allow: { 'skills:read': ['chat'] }, deny: ['workflow:dispatch'] });
  });

  it('wildcards `subject:*`, `*:action` and `*:*` are accepted', () => {
    writeRaw({ $schemaVersion: 5, name: 'X', access: { a: { allow: ['skills:*', '*:read'] }, b: { allow: '*' }, c: { deny: ['*:*'] } } });
    expect(Object.keys(readConfig(dir).access)).toEqual(['a', 'b', 'c']);
  });

  it('a target outside the workspace is kept — no error', () => {
    writeRaw({ $schemaVersion: 5, name: 'X', access: { 'no-such-project': { allow: ['skills:read'] } } });
    expect(readConfig(dir).access).toEqual({ 'no-such-project': { allow: ['skills:read'] } });
  });

  it.each([
    ['a `none` cell in allow', { t: { allow: ['pages:write'] } }, /none/],
    ['an unknown subject', { t: { allow: ['gizmos:read'] } }, /unknown subject "gizmos"/],
    ['an unknown action', { t: { deny: ['pages:delete'] } }, /unknown action "delete"/],
    ['a host subject cell', { t: { allow: ['host:read'] } }, /host subject/],
    ['an unknown context type in the attachment map', { t: { allow: { 'skills:read': ['nope'] } } }, /unknown context type "nope"/],
    ['a malformed entry', { t: { allow: 42 } }, /access\.t\.allow/],
  ])('[ac:2.7-03] %s is a hard load error', (_label, access, message) => {
    writeRaw({ $schemaVersion: 5, name: 'X', access });
    expect(() => readConfig(dir)).toThrow(message);
  });

  it('[ac:2.7-03] an entry keyed by the project\'s own id is an error', () => {
    const r = checkAccessConfig({ me: { allow: ['skills:read'] } }, { ownId: 'me', others });
    expect(r.errors).toEqual([expect.stringMatching(/access\.me: the project's own id/)]);
  });

  it('[ac:2.7-04] `allow` of an effectively open cell and `deny` of an effectively pick cell are warnings, not errors', () => {
    const r = checkAccessConfig(
      { t: { allow: ['consultations:dispatch'], deny: ['skills:read'] } },
      { others },
    );
    expect(r.errors).toEqual([]);
    expect(r.warnings).toHaveLength(2);
    expect(r.warnings[0]).toMatch(/access\.t\.allow: "consultations:dispatch"/);
    expect(r.warnings[1]).toMatch(/access\.t\.deny: "skills:read"/);
  });

  it('[ac:2.7-04] the effective mode counts the `"*"` entry; a concrete target wins over it', () => {
    // `"*"` denies an open cell (open → pick) and allows a pick one (pick → open).
    const star = { '*': { allow: ['skills:read'], deny: ['consultations:dispatch'] } };
    const r = checkAccessConfig(
      { ...star, t: { allow: ['consultations:dispatch'], deny: ['skills:read'] } },
      { others },
    );
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    // The `"*"` entry from the stored file counts when the value carries none.
    const partial = checkAccessConfig({ t: { allow: ['consultations:dispatch'] } }, { others, starEntry: star['*'] });
    expect(partial.warnings).toEqual([]);
    // A `none` cell is never changed — not even by `"*"`.
    const none = checkAccessConfig({ '*': { allow: '*' }, t: { allow: ['pages:write'] } }, { others });
    expect(none.errors).toEqual([expect.stringMatching(/access\.t\.allow: "pages:write".*none/)]);
  });

  it('writeConfig keeps the entries in order and the semantics unchanged by a no-op entry', () => {
    writeRaw({ $schemaVersion: 5, name: 'X' });
    writeConfig(dir, { access: { b: { allow: ['consultations:dispatch'] }, a: { allow: ['skills:read'] } } });
    const onDisk = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as { access: Record<string, unknown> };
    expect(Object.keys(onDisk.access)).toEqual(['b', 'a']);
    expect(readConfig(dir).access.b).toEqual({ allow: ['consultations:dispatch'] });
  });

  it('[ac:2.7-01] writeConfig appends a new target last and keeps a changed one in place', () => {
    writeRaw({ $schemaVersion: 5, name: 'X', access: { b: { allow: ['skills:read'] }, a: { deny: ['workflow:dispatch'] } } });
    writeConfig(dir, { access: { c: { allow: ['skills:read'] } } });
    writeConfig(dir, { access: { b: { deny: ['consultations:dispatch'] } } });
    const onDisk = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as { access: Record<string, unknown> };
    expect(Object.keys(onDisk.access)).toEqual(['b', 'a', 'c']);
    expect(onDisk.access.b).toEqual({ allow: ['skills:read'], deny: ['consultations:dispatch'] });
    expect(Object.keys(readConfig(dir).access)).toEqual(['b', 'a', 'c']);
  });

  it('[ac:2.7-02] writeConfig: null deletes one target, the others stay as they were', () => {
    writeRaw({
      $schemaVersion: 5,
      name: 'X',
      access: { a: { allow: ['skills:read'] }, b: { allow: ['skills:read'] }, c: { deny: ['workflow:dispatch'] } },
    });
    writeConfig(dir, { access: { b: null } } as never);
    const onDisk = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as { access: Record<string, unknown> };
    expect(onDisk.access).toEqual({ a: { allow: ['skills:read'] }, c: { deny: ['workflow:dispatch'] } });
    expect(Object.keys(onDisk.access)).toEqual(['a', 'c']);
  });

  it('writeConfig keeps null for a nullable key and the file key order', () => {
    writeRaw({ $schemaVersion: 5, name: 'X', writingStyle: 'house', language: 'English', agent: { claudeUsePreset: true } });
    writeConfig(dir, { writingStyle: null, agent: { conversationalLanguage: null } } as never);
    const onDisk = JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as Record<string, unknown>;
    expect(onDisk.writingStyle).toBeNull();
    expect(onDisk.language).toBe('English');
    expect(onDisk.agent).toEqual({ claudeUsePreset: true, conversationalLanguage: null });
    const keys = Object.keys(onDisk);
    expect(keys.indexOf('name')).toBeLessThan(keys.indexOf('writingStyle'));
    expect(keys.indexOf('writingStyle')).toBeLessThan(keys.indexOf('language'));
  });
});

describe('config — mergeConfigPatch (2.2.8, M26 `hozcm4w5`)', () => {
  it('keeps the target key order, appends a new key, merges objects deeply and replaces arrays', () => {
    const out = mergeConfigPatch(
      { a: 1, b: { x: 1, y: [1, 2] }, c: 3 },
      { d: 4, b: { y: [9], z: 2 }, a: 5 },
    );
    expect(out).toEqual({ a: 5, b: { x: 1, y: [9], z: 2 }, c: 3, d: 4 });
    expect(Object.keys(out)).toEqual(['a', 'b', 'c', 'd']);
    expect(Object.keys(out.b as object)).toEqual(['x', 'y', 'z']);
  });

  it('null deletes a key, nested too, only where the type does not admit null', () => {
    const target = { writingStyle: 's', access: { a: { allow: ['x'], deny: ['y'] }, b: {} } };
    const out = mergeConfigPatch(target, { writingStyle: null, access: { a: { deny: null }, b: null } });
    expect(out).toEqual({ writingStyle: null, access: { a: { allow: ['x'] } } });
    // A custom predicate: every null deletes (plain RFC 7396).
    expect(mergeConfigPatch({ k: 1, n: { m: 2 } }, { k: null, n: { m: null } }, () => false)).toEqual({ n: {} });
    // The arguments are not mutated.
    expect(target.access.b).toEqual({});
  });
});

// 2.2.8 (M77 `m5rt1n64`, M26 `hozcm4w5`, M01 `qp426hfl`; brief §2.3): the step `5 → 6`.
describe('config — migration to v6: code.specProjects and skill.uses into access (2.2.8)', () => {
  let dir: string;
  // A code project's modes toward others (entries.ts: `COMMON_OTHERS` + the spec-projects cells).
  const codebase = {
    'consultations:dispatch': 'open',
    'workflow:dispatch': 'open',
    'skills:read': 'pick',
    'releases:read': 'pick',
    'patches:write': 'pick',
  } as const;
  const SPEC_PKG = ['releases:read', 'patches:write'];
  const exposers: Record<string, string[]> = {
    'billing-rules': ['billing'],
    'house-style': ['style'],
    'twice': ['a', 'b'],
    'own-skill': ['me'],
  };
  const resolveSkillName = (name: string) => exposers[name] ?? [];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-cfg-v6-'));
    setProjectTypeAccessFacts(() => ({ others: codebase, contextTypes: ['chat', 'codebase_chat'] }));
  });
  afterEach(() => {
    setProjectTypeAccessFacts(() => undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const writeRaw = (cfg: Record<string, unknown>) => {
    const file = configPath(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
  };
  const onDisk = () => JSON.parse(fs.readFileSync(configPath(dir), 'utf8')) as Record<string, unknown>;

  it('[ac:2.7-12a] each id of code.specProjects becomes an access entry with the #spec-projects package, in list order, and code.specProjects leaves the file', () => {
    writeRaw({ $schemaVersion: 5, name: 'X', projectType: 'codebase', code: { specProjects: ['spec-b', 'spec-a', 'spec-c'] }, onboardingCompleted: true });
    expect(configMigrationPending(dir, { pages: false })).toBe(true);
    const { migrated, config } = migrateConfigToV6(dir, { projectId: 'me', resolveSkillName });
    expect(migrated).toBe(true);
    const raw = onDisk();
    expect(raw.$schemaVersion).toBe(6);
    expect(raw).not.toHaveProperty('code');
    expect(raw.access).toEqual({
      'spec-b': { allow: SPEC_PKG },
      'spec-a': { allow: SPEC_PKG },
      'spec-c': { allow: SPEC_PKG },
    });
    expect(Object.keys(raw.access as object)).toEqual(['spec-b', 'spec-a', 'spec-c']);
    // `access` sits right before `onboardingCompleted`.
    const keys = Object.keys(raw);
    expect(keys.indexOf('access')).toBe(keys.indexOf('onboardingCompleted') - 1);
    // The readers' thin adapter sees the same list.
    expect(normalizeCodeConfig(config).specProjects).toEqual(['spec-b', 'spec-a', 'spec-c']);
  });

  it('[ac:2.7-12b] an unresolved or ambiguous skill.uses name is skipped with a log warning; the rest are written with skills:read and no attachment map', () => {
    writeRaw({ $schemaVersion: 5, name: 'X', projectType: 'codebase', skill: { uses: ['ghost', 'billing-rules', 'twice', 'house-style'] } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { config } = migrateConfigToV6(dir, { projectId: 'me', resolveSkillName });
      const raw = onDisk();
      expect(raw.access).toEqual({ billing: { allow: ['skills:read'] }, style: { allow: ['skills:read'] } });
      expect(raw).not.toHaveProperty('skill');
      const messages = warn.mock.calls.map(([m]) => String(m));
      expect(messages.some((m) => m.includes('"ghost"') && m.includes('skipped'))).toBe(true);
      expect(messages.some((m) => m.includes('"twice"') && m.includes('ambiguous'))).toBe(true);
      expect(accessTargetsWith(config.access, SKILLS_PACKAGE)).toEqual(['billing', 'style']);
    } finally {
      warn.mockRestore();
    }
  });

  it('[section:m5rt1n64] code.specProjects entries come first, then skill.uses; a target with an entry gets the next package without moving; own id and repetitions are skipped', () => {
    writeRaw({
      $schemaVersion: 5,
      name: 'X',
      projectType: 'codebase',
      access: { style: { deny: ['workflow:dispatch'] } },
      code: { specProjects: ['billing', 'me', 'spec-a', 'billing'] },
      skill: { uses: ['house-style', 'billing-rules', 'own-skill', 'house-style'] },
    });
    migrateConfigToV6(dir, { projectId: 'me', resolveSkillName });
    const access = onDisk().access as Record<string, unknown>;
    expect(Object.keys(access)).toEqual(['style', 'billing', 'spec-a']);
    expect(access.style).toEqual({ allow: ['skills:read'], deny: ['workflow:dispatch'] });
    expect(access.billing).toEqual({ allow: [...SPEC_PKG, 'skills:read'] });
    expect(access['spec-a']).toEqual({ allow: SPEC_PKG });
    expect(access).not.toHaveProperty('me');
  });

  it('[section:wqvq1esb] skill.contextTypes leaves the file and is not carried over; the exposure fields stay', () => {
    writeRaw({
      $schemaVersion: 5,
      name: 'X',
      projectType: 'codebase',
      skill: { name: 'mine', description: 'd', contextTypes: ['chat'] },
    });
    migrateConfigToV6(dir, { projectId: 'me', resolveSkillName });
    const raw = onDisk();
    expect(raw.skill).toEqual({ name: 'mine', description: 'd' });
    expect(raw).not.toHaveProperty('access');
    expect(raw.$schemaVersion).toBe(6);
  });

  it('[section:hozcm4w5] idempotent at v6: a second activation migrates nothing and leaves the file byte for byte; nothing is pending', () => {
    writeRaw({ $schemaVersion: 5, name: 'X', projectType: 'codebase', code: { specProjects: ['spec-a'] } });
    expect(migrateConfigToV6(dir, { projectId: 'me', resolveSkillName }).migrated).toBe(true);
    const text = fs.readFileSync(configPath(dir), 'utf8');
    // A codebase has no `pages`, so the v4 step has no `roots[]` to synthesize.
    expect(configMigrationPending(dir, { pages: false })).toBe(false);
    expect(migrateConfigToV6(dir, { projectId: 'me', resolveSkillName }).migrated).toBe(false);
    expect(migrateConfigToV5(dir).migrated).toBe(false);
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(text);
  });

  it('[section:hozcm4w5] a v6 file carrying a legacy code.specProjects is not migrated again: the key is unknown, read by nobody', () => {
    writeRaw({ $schemaVersion: 6, name: 'X', projectType: 'codebase', code: { specProjects: ['spec-a'] } });
    const text = fs.readFileSync(configPath(dir), 'utf8');
    expect(migrateConfigToV6(dir, { projectId: 'me', resolveSkillName }).migrated).toBe(false);
    expect(normalizeCodeConfig(readConfig(dir)).specProjects).toEqual([]);
    expect(fs.readFileSync(configPath(dir), 'utf8')).toBe(text);
  });

  it('[section:hozcm4w5] before the activation, a write to a v5 file still holding the legacy keys keeps its version and those keys', () => {
    writeRaw({ $schemaVersion: 5, name: 'X', projectType: 'codebase', code: { specProjects: ['spec-a'] }, skill: { uses: ['billing-rules'] } });
    writeConfig(dir, { language: 'English' });
    const raw = onDisk();
    expect(raw.$schemaVersion).toBe(5);
    expect(raw.code).toEqual({ specProjects: ['spec-a'] });
    expect(raw.skill).toEqual({ uses: ['billing-rules'] });
    migrateConfigToV6(dir, { projectId: 'me', resolveSkillName });
    expect(onDisk().access).toEqual({ 'spec-a': { allow: SPEC_PKG }, billing: { allow: ['skills:read'] } });
  });

  it('[section:m5rt1n64] a package cell of mode none in the project\'s type is left out with a warning, so the migrated file still loads', () => {
    setProjectTypeAccessFacts(() => ({ others: { 'skills:read': 'pick' }, contextTypes: ['chat'] }));
    writeRaw({ $schemaVersion: 5, name: 'X', code: { specProjects: ['spec-a'] }, skill: { uses: ['billing-rules'] } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(migrateConfigToV6(dir, { projectId: 'me', resolveSkillName }).migrated).toBe(true);
      expect(onDisk().access).toEqual({ billing: { allow: ['skills:read'] } });
      expect(onDisk()).not.toHaveProperty('code');
      expect(warn.mock.calls.some(([m]) => String(m).includes('mode none'))).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  it('[section:88s95dfu] the readers\' adapter: only entries with the whole package connect, `"*"` never, wildcards count, a deny disconnects', () => {
    const access = {
      '*': { allow: SPEC_PKG },
      part: { allow: ['releases:read'] },
      full: { allow: SPEC_PKG },
      wild: { allow: ['releases:*', 'patches:write', 'skills:read'] },
      denied: { allow: SPEC_PKG, deny: ['patches:write'] },
      map: { allow: { 'skills:read': ['chat'] } },
    };
    expect(normalizeCodeConfig({ access }).specProjects).toEqual(['full', 'wild']);
    expect(accessTargetsWith(access, SKILLS_PACKAGE)).toEqual(['wild', 'map']);
  });
});
