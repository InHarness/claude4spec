import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import matter from 'gray-matter';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BriefService, composeBriefBody, type BriefServiceDeps } from './brief.js';
import { DomainError } from './tags.js';
import { toolFailure } from '../operations/envelope.js';
import { BRIEF_IMMUTABLE_FRONTMATTER_KEYS, type BriefFrontmatter } from '../../shared/entities.js';
import { BRIEF_HEADER } from '../../shared/root-kinds.js';
import { MarkdownFileStore } from './pages.js';
import { hashContent } from './artifact-content.js';
import type { SelfWriteMarker } from '../fs/sources.js';

/**
 * The self-write token and the write it covers, in `updateContent`.
 *
 * `suppress()` is issued BEFORE the write and is one-shot: whatever event arrives
 * next for that path consumes it. So a write that throws leaves a live token with
 * no event of its own, and the NEXT genuine edit — a user saving the brief in the
 * editor, inside the self-write window — is swallowed instead. `unsuppress` is
 * how a caller that knows its write failed hands the token back
 * (brief `0-2-23-to-next`).
 */
describe('BriefService.updateContent — the suppress token and a failed write', () => {
  let cwd: string;
  let calls: Array<{ op: 'suppress' | 'unsuppress'; relPath: string }>;

  const BODY = ['---', 'type: brief', 'implemented: false', '---', '# Brief', ''].join('\n');

  function makeService(overrides: Partial<BriefServiceDeps> = {}): BriefService {
    const briefsPages = new MarkdownFileStore({ cwd, dir: 'briefs', rootId: 'briefs', kind: 'briefs' });
    const writer: SelfWriteMarker = {
      markOrigin: () => {},
      flush: async () => {},
      suppress: (relPath) => calls.push({ op: 'suppress', relPath }),
      unsuppress: (relPath) => calls.push({ op: 'unsuppress', relPath }),
    };
    return new BriefService({
      briefsPages,
      briefsWatcher: writer,
      briefsSerializer: {} as BriefServiceDeps['briefsSerializer'],
      pageVersions: { recordVersion: async () => {} } as unknown as BriefServiceDeps['pageVersions'],
      chatService: {} as BriefServiceDeps['chatService'],
      releaseService: {} as BriefServiceDeps['releaseService'],
      frontmatterIndexer: { indexPage: async () => {} } as unknown as BriefServiceDeps['frontmatterIndexer'],
      ws: { broadcast: () => {} } as unknown as BriefServiceDeps['ws'],
      ...overrides,
    });
  }

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-brief-service-'));
    await fs.mkdir(path.join(cwd, 'briefs'), { recursive: true });
    await fs.writeFile(path.join(cwd, 'briefs', 'b.md'), BODY, 'utf-8');
    calls = [];
  });

  afterEach(async () => {
    // Before the rm: one test spies on `fs.writeFile`, and an unrestored spy would
    // leak its rejection into the next case.
    vi.restoreAllMocks();
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('keeps the token when the write succeeds — the echo is genuinely ours to eat', async () => {
    const service = makeService();

    await service.updateContent({ path: 'b.md', content: `${BODY}edited\n`, expectedHash: hashContent(BODY), changedBy: 'user' });

    expect(calls).toEqual([{ op: 'suppress', relPath: 'b.md' }]);
  });

  it('hands the token back when the write throws, so the next real edit is not swallowed', async () => {
    const service = makeService();
    // The write fails AFTER the token was issued — a full disk, a lost mount, a
    // permission flip. The reads before it must still succeed, so the failure is
    // injected at `writeFile` itself rather than staged on the filesystem.
    const writeFile = vi.spyOn(fs, 'writeFile').mockRejectedValueOnce(
      Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }),
    );

    await expect(
      service.updateContent({ path: 'b.md', content: `${BODY}edited\n`, expectedHash: hashContent(BODY), changedBy: 'user' }),
    ).rejects.toThrow('ENOSPC');

    expect(writeFile).toHaveBeenCalledOnce();
    expect(calls).toEqual([
      { op: 'suppress', relPath: 'b.md' },
      { op: 'unsuppress', relPath: 'b.md' },
    ]);
  });

  it('keeps the token when a POST-write step throws — the bytes are on disk either way', async () => {
    const service = makeService({
      pageVersions: {
        recordVersion: async () => {
          throw new Error('version store unavailable');
        },
      } as unknown as BriefServiceDeps['pageVersions'],
    });

    await expect(
      service.updateContent({ path: 'b.md', content: `${BODY}edited\n`, expectedHash: hashContent(BODY), changedBy: 'user' }),
    ).rejects.toThrow('version store unavailable');

    // No `unsuppress`: the write DID happen, so its echo must still be suppressed.
    // Releasing here would resurrect exactly the event the token exists to eat.
    expect(calls).toEqual([{ op: 'suppress', relPath: 'b.md' }]);
    expect(await fs.readFile(path.join(cwd, 'briefs', 'b.md'), 'utf-8')).toContain('edited');
  });
});

/**
 * 2.1.121 (M21 `evyvs198`, `idycwxul`, `n0xasyus`) — the origin is optional
 * and descriptive. With `origin` the brief comes from a window of released
 * releases of an attached specification; without it, from a conversation.
 * There is no window open to the current state, and no omitted end resolves to
 * the latest release.
 */
describe('BriefService.createBrief — the origin of a brief', () => {
  let cwd: string;

  function makeService(originValidator?: BriefServiceDeps['originValidator']): BriefService {
    return new BriefService({
      briefsPages: new MarkdownFileStore({ cwd, dir: 'briefs', rootId: 'briefs', kind: 'briefs' }),
      briefsWatcher: {
        markOrigin: () => {},
        flush: async () => {},
        suppress: () => {},
        unsuppress: () => {},
      } as SelfWriteMarker,
      briefsSerializer: {} as BriefServiceDeps['briefsSerializer'],
      pageVersions: { recordVersion: async () => {} } as unknown as BriefServiceDeps['pageVersions'],
      chatService: {} as BriefServiceDeps['chatService'],
      ...(originValidator ? { originValidator } : {}),
      frontmatterIndexer: { indexPage: async () => {} } as unknown as BriefServiceDeps['frontmatterIndexer'],
      ws: { broadcast: () => {} } as unknown as BriefServiceDeps['ws'],
    });
  }

  const ORIGIN = { specProjectId: 'shop-spec', fromReleaseName: 'r1', toReleaseName: 'r2' };

  const readFrontmatter = async (briefPath: string): Promise<Record<string, unknown>> => {
    const raw = await fs.readFile(path.join(cwd, 'briefs', briefPath), 'utf-8');
    return matter(raw).data as Record<string, unknown>;
  };

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-brief-window-'));
  });
  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('without origin writes a brief from a conversation: no `origin` key, named `brief-{date}`', async () => {
    const { briefPath, origin } = await makeService().createBrief({});
    expect(origin).toBeNull();
    expect(briefPath).toMatch(/^brief-\d{4}-\d{2}-\d{2}\.md$/);
    const fm = await readFrontmatter(briefPath);
    expect(fm).not.toHaveProperty('origin');
    expect(briefPath.slice('brief-'.length, 'brief-'.length + 10)).toBe(String(fm.generated_at).slice(0, 10));
  });

  it('writes payload `content` verbatim as the body, and appends `suffix` to the slug', async () => {
    const { briefPath } = await makeService().createBrief({ content: '# Analysis\n\nbody text\n', suffix: 'tail' });
    expect(briefPath).toMatch(/tail/);
    const raw = await fs.readFile(path.join(cwd, 'briefs', briefPath), 'utf-8');
    expect(matter(raw).content.trim()).toBe('# Analysis\n\nbody text');
  });

  it('keeps a body that opens with `---` — frontmatter delimiters are body text', async () => {
    const svc = makeService();
    // The bodies an agent actually writes: a horizontal rule under a heading, and
    // a body that carries frontmatter of its own. Handed to gray-matter as a bare
    // string these are PARSED, not stored — the body is absorbed into the brief's
    // frontmatter and the file lands empty, on exit 0.
    for (const body of [
      '---\n\n# Drift\n\nreal content\n',
      '---\ntitle: Drift\n---\n\n# Body\n',
      // Invalid YAML in that leading block used to escape as a raw YAMLException
      // — not a DomainError — so the route answered 500 rather than storing it.
      '---\n\n## Section\n\n- a: [unclosed\n',
    ]) {
      const { briefPath } = await svc.createBrief({ content: body });
      const raw = await fs.readFile(path.join(cwd, 'briefs', briefPath), 'utf-8');
      expect(matter(raw).content).toBe(body);
      expect(matter(raw).data.type).toBe('brief');
    }
  });

  it('returns a hash of the bytes it wrote, which `getBrief` agrees with', async () => {
    const svc = makeService();
    const { briefPath, hash } = await svc.createBrief({ content: '# Ready-made\n\nwritten by the caller\n' });
    const raw = await fs.readFile(path.join(cwd, 'briefs', briefPath), 'utf-8');
    // The value is the one `update_brief` takes as `expectedHash`, so it has to
    // be the hash of the WHOLE file — frontmatter included — not of the body.
    expect(hash).toBe(hashContent(raw));
    await expect(svc.getBrief(briefPath)).resolves.toMatchObject({ hash });
  });

  it('refuses a blank `content` and leaves no file behind', async () => {
    const svc = makeService();
    for (const blank of ['', '   ', '\n\t ']) {
      await expect(svc.createBrief({ content: blank })).rejects.toMatchObject({ code: 'VALIDATION' });
    }
    // The refusal happens before `allocatePath`, so not even a half-written
    // artifact reaches the disk.
    await expect(fs.readdir(path.join(cwd, 'briefs'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('starts with only the heading when `content` is omitted', async () => {
    const svc = makeService();
    const heading = async (opts: Parameters<BriefService['createBrief']>[0]) => {
      const { briefPath } = await svc.createBrief(opts);
      return matter(await fs.readFile(path.join(cwd, 'briefs', briefPath), 'utf-8')).content.trim();
    };
    expect(await heading({ origin: ORIGIN })).toBe('# Brief: r1 → r2');
    expect(await heading({ origin: { ...ORIGIN, fromReleaseName: null } })).toBe('# Initial brief: r2');
    expect(await heading({})).toBe('# Brief');
  });

  it('an explicit null `from` is a window from the beginning of the specification, named `initial-to-{to}`', async () => {
    const res = await makeService().createBrief({ origin: { ...ORIGIN, fromReleaseName: null } });
    expect(res.origin).toEqual({ spec: 'shop-spec', from: null, to: 'r2' });
    expect(res.briefPath).toBe('initial-to-r2.md');
  });

  it('[ac:ac-frontmatter-briefu-nie-ma-wartosci-st] an origin without `toReleaseName` is refused — no end names the current state', async () => {
    for (const toReleaseName of [undefined, null, '', '  ', 'current']) {
      const origin = { ...ORIGIN, toReleaseName } as unknown as typeof ORIGIN;
      const attempt = makeService().createBrief({ origin });
      if (toReleaseName === 'current') {
        // `current` is just a name here: whether it is a RELEASED release is the
        // validator's call against the attached specification, not the shape's.
        await expect(attempt).resolves.toBeTruthy();
      } else {
        await expect(attempt, String(toReleaseName)).rejects.toMatchObject({ code: 'VALIDATION' });
      }
    }
  });

  it('an origin without a specification id is refused', async () => {
    await expect(
      makeService().createBrief({ origin: { ...ORIGIN, specProjectId: ' ' } }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('[ac:ac-walidacja-proweniencji-createbrief-do] rejects a window whose ends are the same release', async () => {
    await expect(
      makeService().createBrief({ origin: { ...ORIGIN, fromReleaseName: 'r1', toReleaseName: 'r1' } }),
    ).rejects.toMatchObject({ code: 'BRIEF_SAME_RELEASE' });
  });

  it('runs the origin validator before the file is allocated, and only for a brief with origin', async () => {
    const seen: unknown[] = [];
    const refusing = makeService((origin) => {
      seen.push(origin);
      throw new DomainError('RELEASE_NOT_FOUND', 'not released');
    });
    await expect(refusing.createBrief({ origin: ORIGIN })).rejects.toMatchObject({ code: 'RELEASE_NOT_FOUND' });
    expect(seen).toEqual([{ spec: 'shop-spec', from: 'r1', to: 'r2' }]);
    await expect(fs.readdir(path.join(cwd, 'briefs'))).rejects.toMatchObject({ code: 'ENOENT' });
    // A brief from a conversation has no window to validate.
    await expect(refusing.createBrief({})).resolves.toMatchObject({ origin: null });
    expect(seen).toHaveLength(1);
  });

  /**
   * 0.2.92 — BRIEF_SAME_RELEASE compares NAMES, as the identity they are
   * (`spec_release.name` is UNIQUE NOT NULL): case-sensitive like that UNIQUE,
   * after trim, and without resolving either end first.
   */
  describe('BRIEF_SAME_RELEASE compares names', () => {
    const lookups: unknown[] = [];
    const recording = (origin: unknown) => {
      lookups.push(origin);
    };

    beforeEach(() => {
      lookups.length = 0;
    });

    it('[ac:ac-createbrief-z-fromreleasename-i-torel] v0.3 / V0.3 differ only in case and pass the shape check', async () => {
      await expect(
        makeService(recording).createBrief({ origin: { ...ORIGIN, fromReleaseName: 'v0.3', toReleaseName: 'V0.3' } }),
      ).resolves.toMatchObject({ origin: { from: 'v0.3', to: 'V0.3' } });
    });

    it('equal names after trim are the same release', async () => {
      await expect(
        makeService(recording).createBrief({ origin: { ...ORIGIN, fromReleaseName: ' r1', toReleaseName: 'r1 ' } }),
      ).rejects.toMatchObject({ code: 'BRIEF_SAME_RELEASE' });
    });

    it('refuses BEFORE the validator reads the specification — a same-name window is BRIEF_SAME_RELEASE, not RELEASE_NOT_FOUND', async () => {
      await expect(
        makeService(recording).createBrief({ origin: { ...ORIGIN, fromReleaseName: 'ghost', toReleaseName: 'ghost' } }),
      ).rejects.toMatchObject({ code: 'BRIEF_SAME_RELEASE' });
      expect(lookups).toEqual([]);
    });
  });

  it('[brief-frontmatter-contract] writes `type`, `origin`, `generated_at`, `implemented` — no window ends beside `origin`, neither `source` nor `generator_version`', async () => {
    const { briefPath } = await makeService().createBrief({ origin: ORIGIN });
    expect(briefPath).toBe('r1-to-r2.md');
    const fm = await readFrontmatter(briefPath);
    expect(Object.keys(fm)).toEqual(['type', 'origin', 'generated_at', 'implemented']);
    expect(fm).toMatchObject({
      type: 'brief',
      origin: { spec: 'shop-spec', from: 'r1', to: 'r2' },
      implemented: false,
    });
    expect(fm.generated_at).toEqual(expect.any(String));
    for (const gone of ['from_release', 'to_release', 'roots', 'source', 'generator_version']) {
      expect(fm).not.toHaveProperty(gone);
    }
  });

});

/**
 * 2.2.36 (M21 `us8e3fhv`, `teov6qxc`) — the founding write in a `codebase_chat`
 * thread takes an optional `origin`. With it the brief carries that window; the
 * window is validated by `createBrief` before the file and before the pin, so a
 * refusal leaves neither a file nor a `brief_path`.
 */
describe('BriefService.attachNewBrief — founding with an optional origin', () => {
  let cwd: string;
  let pins: Array<{ threadId: string; briefPath: string }>;

  function makeService(originValidator?: BriefServiceDeps['originValidator']): BriefService {
    return new BriefService({
      briefsPages: new MarkdownFileStore({ cwd, dir: 'briefs', rootId: 'briefs', kind: 'briefs' }),
      briefsWatcher: {
        markOrigin: () => {},
        flush: async () => {},
        suppress: () => {},
        unsuppress: () => {},
      } as SelfWriteMarker,
      briefsSerializer: {} as BriefServiceDeps['briefsSerializer'],
      pageVersions: { recordVersion: async () => {} } as unknown as BriefServiceDeps['pageVersions'],
      chatService: {
        canAttachBrief: () => true,
        attachBriefToThread: (threadId: string, briefPath: string) => {
          pins.push({ threadId, briefPath });
        },
      } as unknown as BriefServiceDeps['chatService'],
      ...(originValidator ? { originValidator } : {}),
      frontmatterIndexer: { indexPage: async () => {} } as unknown as BriefServiceDeps['frontmatterIndexer'],
      ws: { broadcast: () => {} } as unknown as BriefServiceDeps['ws'],
    });
  }

  const ORIGIN = { specProjectId: 'shop-spec', fromReleaseName: 'r1', toReleaseName: 'r2' };
  const FOUND = { threadId: 't1', title: 'Checkout', action: 'replace' as const, content: 'Body of the brief.\n' };

  const readFrontmatter = async (briefPath: string): Promise<Record<string, unknown>> => {
    const raw = await fs.readFile(path.join(cwd, 'briefs', briefPath), 'utf-8');
    return matter(raw).data as Record<string, unknown>;
  };

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-brief-found-'));
    pins = [];
  });
  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('[ac:ac-brief-zalozony-pierwszym-zapisem-w-ro] founding without origin writes no `origin` field and pins the thread', async () => {
    const { briefPath } = await makeService().attachNewBrief(FOUND);
    expect(briefPath).toMatch(/^brief-\d{4}-\d{2}-\d{2}\.md$/);
    const fm = await readFrontmatter(briefPath);
    expect(fm).not.toHaveProperty('origin');
    expect(pins).toEqual([{ threadId: 't1', briefPath }]);
  });

  it('founding with a valid origin writes that window into the frontmatter, validated first', async () => {
    const seen: unknown[] = [];
    const { briefPath } = await makeService((origin) => {
      seen.push(origin);
    }).attachNewBrief({ ...FOUND, origin: ORIGIN });
    expect(briefPath).toBe('r1-to-r2.md');
    expect(seen).toEqual([{ spec: 'shop-spec', from: 'r1', to: 'r2' }]);
    const fm = await readFrontmatter(briefPath);
    expect(fm.origin).toEqual({ spec: 'shop-spec', from: 'r1', to: 'r2' });
    const raw = await fs.readFile(path.join(cwd, 'briefs', briefPath), 'utf-8');
    expect(matter(raw).content).toContain('# Checkout');
    expect(pins).toEqual([{ threadId: 't1', briefPath }]);
  });

  it('[ac:ac-pierwszy-update-brief-z-origin-w-ktor] an origin with from == to is BRIEF_SAME_RELEASE — no file, no pin', async () => {
    await expect(
      makeService().attachNewBrief({ ...FOUND, origin: { ...ORIGIN, fromReleaseName: 'r2' } }),
    ).rejects.toMatchObject({ code: 'BRIEF_SAME_RELEASE' });
    await expect(fs.readdir(path.join(cwd, 'briefs'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(pins).toEqual([]);
  });

  it('[ac:ac-pierwszy-update-brief-z-origin-wskazu] an origin naming an unreleased release is RELEASE_NOT_FOUND — no brief file, no pin', async () => {
    const refusing = makeService(() => {
      throw new DomainError('RELEASE_NOT_FOUND', "release 'ghost' is not a released release of 'shop-spec'");
    });
    await expect(
      refusing.attachNewBrief({ ...FOUND, origin: { ...ORIGIN, toReleaseName: 'ghost' } }),
    ).rejects.toMatchObject({ code: 'RELEASE_NOT_FOUND' });
    await expect(fs.readdir(path.join(cwd, 'briefs'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(pins).toEqual([]);
  });
});

/**
 * Item 15 of brief 0-2-63-to-0-2-64: files written before this release carry
 * `source` and `generator_version`. The reader must ignore them, and the
 * immutability check must no longer guard them.
 */
describe('BriefService — legacy briefs carrying source / generator_version', () => {
  let cwd: string;

  const LEGACY = [
    '---',
    'type: brief',
    'source: analysis',
    'from_release: r1',
    'to_release: null',
    'generated_at: 2026-01-01T00:00:00.000Z',
    'generator_version: brief-author@0.1',
    'implemented: false',
    '---',
    '# Brief',
    '',
  ].join('\n');

  function makeService(): BriefService {
    return new BriefService({
      briefsPages: new MarkdownFileStore({ cwd, dir: 'briefs', rootId: 'briefs', kind: 'briefs' }),
      briefsWatcher: {
        markOrigin: () => {},
        flush: async () => {},
        suppress: () => {},
        unsuppress: () => {},
      } as SelfWriteMarker,
      briefsSerializer: {} as BriefServiceDeps['briefsSerializer'],
      pageVersions: { recordVersion: async () => {} } as unknown as BriefServiceDeps['pageVersions'],
      chatService: {} as BriefServiceDeps['chatService'],
      releaseService: {} as BriefServiceDeps['releaseService'],
      frontmatterIndexer: { indexPage: async () => {} } as unknown as BriefServiceDeps['frontmatterIndexer'],
      ws: { broadcast: () => {} } as unknown as BriefServiceDeps['ws'],
    });
  }

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-brief-legacy-'));
    await fs.mkdir(path.join(cwd, 'briefs'), { recursive: true });
    await fs.writeFile(path.join(cwd, 'briefs', 'legacy.md'), LEGACY, 'utf-8');
  });
  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('reads a legacy brief without tripping over the retired keys', async () => {
    const brief = await makeService().getBrief('legacy.md');
    expect(brief.frontmatter.from_release).toBe('r1');
    expect(brief.frontmatter.to_release).toBe(null);
  });

  it('lets an agent drop the retired keys — they are no longer immutable', async () => {
    const service = makeService();
    const current = await service.getBrief('legacy.md', { full: true });
    const rewritten = [
      '---',
      'type: brief',
      'from_release: r1',
      'to_release: null',
      'generated_at: 2026-01-01T00:00:00.000Z',
      'implemented: false',
      '---',
      '# Brief',
      'edited',
      '',
    ].join('\n');

    await expect(
      service.updateContent({
        path: 'legacy.md',
        content: rewritten,
        expectedHash: current.hash,
        changedBy: 'agent',
      }),
    ).resolves.toBeTruthy();
  });

  it('[ac:ac-update-brief-odrzuca-probe-zmiany-kto] refuses content whose frontmatter changes any of the three immutable fields, with IMMUTABLE_FIELD, before writing — adding `origin` to a brief from a conversation included', async () => {
    const service = makeService();
    const current = await service.getBrief('legacy.md', { full: true });
    const changes: Array<[string, string]> = [
      ['type', current.content.replace('type: brief', 'type: plan')],
      ['origin', current.content.replace('implemented: false', 'implemented: false\norigin:\n  spec: s\n  from: r1\n  to: r2')],
      ['generated_at', current.content.replace('2026-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z')],
    ];
    expect(changes.map(([field]) => field).sort()).toEqual([...BRIEF_IMMUTABLE_FRONTMATTER_KEYS].sort());

    for (const [field, content] of changes) {
      expect(content, field).not.toBe(current.content);
      const err = await service
        .updateContent({ path: 'legacy.md', content, expectedHash: current.hash, changedBy: 'agent' })
        .then(() => null, (e: unknown) => e);
      expect(err, field).toBeInstanceOf(DomainError);
      expect((err as DomainError).code, field).toBe('IMMUTABLE_FIELD');
      expect((err as Error).message, field).toContain(field);
      // Validated BEFORE the write: the file on disk is untouched.
      expect(await fs.readFile(path.join(cwd, 'briefs', 'legacy.md'), 'utf-8'), field).toBe(LEGACY);
      // The agent channel renders it as the tool_result's code.
      const envelope = toolFailure(err);
      expect(envelope.isError, field).toBe(true);
      expect(JSON.parse(envelope.content[0]!.text).code, field).toBe('IMMUTABLE_FIELD');
    }
  });

  it('[ac:ac-update-brief-blokuje-zmiane-implement] refuses an `implemented` change smuggled in the content when the agent writes; PATCH frontmatter is the way to the field', async () => {
    const service = makeService();
    const current = await service.getBrief('legacy.md', { full: true });
    const flipped = current.content.replace('implemented: false', 'implemented: true');

    const err = await service
      .updateContent({ path: 'legacy.md', content: flipped, expectedHash: current.hash, changedBy: 'agent' })
      .then(() => null, (e: unknown) => e);
    expect((err as DomainError).code).toBe('IMMUTABLE_FIELD');
    expect((err as Error).message).toContain('implemented');
    expect(await fs.readFile(path.join(cwd, 'briefs', 'legacy.md'), 'utf-8')).toBe(LEGACY);

    // The field's own route — the generic PATCH frontmatter (`updateFrontmatter`) — sets it.
    const after = await service.updateFrontmatter({ path: 'legacy.md', patch: { implemented: true }, changedBy: 'user' });
    expect(after.frontmatter.implemented).toBe(true);
    // And `implemented` is the one mutable field of the brief header contract.
    expect(BRIEF_HEADER.mutable).toEqual(['implemented']);
  });
});

/**
 * M21 `4xwwuy3k` (2.1.121) — `origin` is immutable as a whole, `origin.roots`
 * with it: written verbatim at creation, omitted for the whole specification,
 * part of the slug, and protected on every agent write.
 */
describe('BriefService — the `origin.roots` scope and the immutable origin', () => {
  let cwd: string;

  function makeService(): BriefService {
    return new BriefService({
      briefsPages: new MarkdownFileStore({ cwd, dir: 'briefs', rootId: 'briefs', kind: 'briefs' }),
      briefsWatcher: { markOrigin: () => {}, flush: async () => {}, suppress: () => {}, unsuppress: () => {} } as SelfWriteMarker,
      briefsSerializer: {} as BriefServiceDeps['briefsSerializer'],
      pageVersions: { recordVersion: async () => {} } as unknown as BriefServiceDeps['pageVersions'],
      chatService: {} as BriefServiceDeps['chatService'],
      frontmatterIndexer: { indexPage: async () => {} } as unknown as BriefServiceDeps['frontmatterIndexer'],
      ws: { broadcast: () => {} } as unknown as BriefServiceDeps['ws'],
    });
  }

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-brief-roots-'));
  });
  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('[ac:ac-frontmatter-roots-string-jest-immutab] `origin.roots` is immutable with the whole `origin`; absent or `[]` means every page root of the specification', async () => {
    const service = makeService();
    const origin = { specProjectId: 'shop-spec', fromReleaseName: 'v1', toReleaseName: 'v2' };

    // Absent and `[]` are the same scope: the whole specification — no key, no slug segment.
    const whole = await service.createBrief({ origin });
    const empty = await service.createBrief({ origin: { ...origin, roots: [] } });
    expect(whole.briefPath).toBe('v1-to-v2.md');
    expect(empty.briefPath).toBe('v1-to-v2-2.md');
    for (const p of [whole.briefPath, empty.briefPath]) {
      const fm = (await service.getBrief(p)).frontmatter as BriefFrontmatter;
      expect(fm.origin).toEqual({ spec: 'shop-spec', from: 'v1', to: 'v2' });
      expect(fm.origin).not.toHaveProperty('roots');
    }

    // [ac:ac-createbrief-roots-tworzy-dokladnie-je] A scoped brief is ONE file,
    // storing the array verbatim, and the array is part of the slug.
    const scoped = await service.createBrief({ origin: { ...origin, roots: ['docs', 'skills'] } });
    expect(scoped.briefPath).toBe('v1-to-v2-docs-skills.md');
    expect(await fs.readdir(path.join(cwd, 'briefs'))).toHaveLength(3);
    const brief = await service.getBrief(scoped.briefPath, { full: true });
    expect(brief.frontmatter.origin?.roots).toEqual(['docs', 'skills']);

    // Immutable for the agent, as a whole: a root dropped, the roots removed, an
    // end moved, the specification renamed, or the origin removed altogether.
    for (const content of [
      brief.content.replace('    - skills\n', ''),
      brief.content.replace(/  roots:\n    - docs\n    - skills\n/, ''),
      brief.content.replace('from: v1', 'from: v0'),
      brief.content.replace('spec: shop-spec', 'spec: other-spec'),
      brief.content.replace(/origin:\n(  .*\n)+/, ''),
    ]) {
      expect(content).not.toBe(brief.content);
      await expect(
        service.updateContent({ path: scoped.briefPath, content, expectedHash: brief.hash, changedBy: 'agent' }),
      ).rejects.toMatchObject({ code: 'IMMUTABLE_FIELD' });
    }
    expect(((await service.getBrief(scoped.briefPath)).frontmatter as BriefFrontmatter).origin?.roots).toEqual(['docs', 'skills']);
  });
});

/**
 * `getBrief`'s response budget vs. the writer that composes from its answer.
 *
 * The window is right for a reader and wrong for a writer, and the two are the
 * same method — so the only thing standing between a punctual edit and a
 * silently amputated brief is which flag the write path passes.
 */
describe('BriefService.getBrief — `full` is the writer’s read', () => {
  let cwd: string;
  // Comfortably past DEFAULT_BUDGET_CHARS, so the read really cuts.
  const BIG = ['---', 'type: brief', 'from_release: r1', 'to_release: r2', 'implemented: false', '---', '# Brief', '']
    .join('\n') + 'x'.repeat(200_000) + '\nTAIL MARKER\n';

  function makeService(): BriefService {
    return new BriefService({
      briefsPages: new MarkdownFileStore({ cwd, dir: 'briefs', rootId: 'briefs', kind: 'briefs' }),
      briefsWatcher: {
        markOrigin: () => {},
        flush: async () => {},
        suppress: () => {},
        unsuppress: () => {},
      } as SelfWriteMarker,
      briefsSerializer: {} as BriefServiceDeps['briefsSerializer'],
      pageVersions: { recordVersion: async () => {} } as unknown as BriefServiceDeps['pageVersions'],
      chatService: {} as BriefServiceDeps['chatService'],
      releaseService: {} as BriefServiceDeps['releaseService'],
      // `findByFrontmatterType` feeds the BRIEF_NOT_FOUND repair hint.
      frontmatterIndexer: {
        indexPage: async () => {},
        findByFrontmatterType: () => [],
      } as unknown as BriefServiceDeps['frontmatterIndexer'],
      ws: { broadcast: () => {} } as unknown as BriefServiceDeps['ws'],
    });
  }

  beforeEach(async () => {
    cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'c4s-brief-full-'));
    await fs.mkdir(path.join(cwd, 'briefs'), { recursive: true });
    await fs.writeFile(path.join(cwd, 'briefs', 'big.md'), BIG, 'utf-8');
  });
  afterEach(async () => {
    await fs.rm(cwd, { recursive: true, force: true });
  });

  it('cuts a long brief for a plain read, and says so: the header, the outline and the cut windows', async () => {
    const brief = await makeService().getBrief('big.md');
    expect(brief.truncated).toBe(true);
    // The read goes on from the first line not returned, to the end of the file.
    expect(brief.truncationHint).toContain(`range: { start: 8, end: ${BIG.split('\n').length} }`);
    // The header: the whole file's hash, frontmatter, lines and chars.
    expect(brief.path).toBe('big.md');
    expect(brief.hash).toBe(hashContent(BIG));
    expect(brief.frontmatter).toMatchObject({ type: 'brief', implemented: false });
    expect(brief.lines).toBe(BIG.split('\n').length);
    expect(brief.chars).toBe(BIG.length);
    // The outline comes with the cut.
    expect(brief.outline).toEqual([
      expect.objectContaining({ level: 1, heading: 'Brief', range: expect.objectContaining({ start: 7 }) }),
    ]);
    // One window from the first line after the frontmatter, cut by the budget.
    expect(brief.windows).toHaveLength(1);
    expect(brief.windows![0]!.range.start).toBe(7);
    expect(brief.windows![0]!.truncated).toBe(true);
    expect(brief.windows![0]!.content).toBe('# Brief');
  });

  it('[entity:get-brief] carries no `content` and no `body` next to the windows (echo-free)', async () => {
    const service = makeService();
    await fs.writeFile(path.join(cwd, 'briefs', 'small.md'), '---\ntype: brief\n---\n# Small\n\nbody text\n', 'utf-8');
    const brief = await service.getBrief('small.md');
    expect(brief).not.toHaveProperty('content');
    expect(brief).not.toHaveProperty('body');
    // A short brief comes back whole, without an outline, in one window that
    // starts after the frontmatter.
    expect(brief.truncated).toBe(false);
    expect(brief.outline).toBeUndefined();
    expect(brief.windows).toEqual([{ range: { start: 4, end: 7 }, content: '# Small\n\nbody text\n' }]);
    // `stat` gives the outline alone.
    const outline = await service.getBrief('small.md', { stat: true });
    expect(outline.windows).toBeUndefined();
    expect(outline.outline).toEqual([
      expect.objectContaining({ level: 1, heading: 'Small', range: expect.objectContaining({ start: 4 }) }),
    ]);
    expect(outline).not.toHaveProperty('content');
    expect(outline).not.toHaveProperty('body');
  });

  it('[entity:get-brief] refuses a stale `hash` with CONTENT_CHANGED carrying the current hash, and accepts the current one', async () => {
    const service = makeService();
    const current = hashContent(BIG);
    const err = await service.getBrief('big.md', { hash: 'f'.repeat(64), stat: true }).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(DomainError);
    expect((err as DomainError).code).toBe('CONTENT_CHANGED');
    expect((err as Error).message).toContain(current);
    await expect(service.getBrief('big.md', { hash: current, stat: true })).resolves.toMatchObject({ hash: current });
  });

  it('[entity:get-brief] answers BRIEF_NOT_FOUND for an unknown path and BRIEF_INVALID_FRONTMATTER for a file that is not a brief', async () => {
    const service = makeService();
    await expect(service.getBrief('nope.md')).rejects.toMatchObject({ code: 'BRIEF_NOT_FOUND' });
    await fs.writeFile(path.join(cwd, 'briefs', 'plan.md'), '---\ntype: plan\n---\n# Plan\n', 'utf-8');
    await expect(service.getBrief('plan.md')).rejects.toMatchObject({ code: 'BRIEF_INVALID_FRONTMATTER' });
  });

  it('returns the whole body under `full`, so an edit cannot amputate the tail', async () => {
    const brief = await makeService().getBrief('big.md', { full: true });
    expect(brief.truncated).toBeUndefined();
    expect(brief.body).toContain('TAIL MARKER');
    expect(brief.content).toBe(BIG);
  });

  it('a differential write through the service keeps the text past the window', async () => {
    const service = makeService();
    const current = await service.getBrief('big.md', { full: true });
    await service.updateContent({
      path: 'big.md',
      content: current.content.replace('# Brief', '# Brief edited'),
      expectedHash: current.hash,
      changedBy: 'agent',
    });
    const after = await fs.readFile(path.join(cwd, 'briefs', 'big.md'), 'utf-8');
    expect(after).toContain('# Brief edited');
    expect(after).toContain('TAIL MARKER');
    expect(after.length).toBeGreaterThan(200_000);
  });
});

describe('composeBriefBody — insert_after_section on the shared section parser (2.0.0)', () => {
  const body = ['# Brief', '', '## Goals', 'g', '', '### Detail', 'd', '', '## Risks', 'r', ''].join('\n');

  it('lands after the target subtree, found by heading text', () => {
    const out = composeBriefBody(body, 'insert_after_section', 'NEW', undefined, 'Goals');
    expect(out.warning).toBeUndefined();
    expect(out.body.indexOf('NEW')).toBeGreaterThan(out.body.indexOf('d'));
    expect(out.body.indexOf('NEW')).toBeLessThan(out.body.indexOf('## Risks'));
  });

  it('a heading inside a code block is never a target — miss appends at the end, with a warning', () => {
    const fenced = ['## Real', 'x', '```md', '## Example', '```', ''].join('\n');
    const out = composeBriefBody(fenced, 'insert_after_section', 'NEW', undefined, 'Example');
    expect(out.body.trimEnd().endsWith('NEW')).toBe(true);
    expect(out.warning).toMatch(/matches no section/);
  });

  it('an unknown anchor appends at the end, with a warning', () => {
    const out = composeBriefBody(body, 'insert_after_section', 'NEW', 'zzzzzzzz');
    expect(out.body.trimEnd().endsWith('NEW')).toBe(true);
    expect(out.warning).toMatch(/anchor 'zzzzzzzz'/);
  });

  it('an ambiguous heading lands after the FIRST match, with an ambiguity warning', () => {
    const twice = ['## Notes', 'a', '', '## Notes', 'b', ''].join('\n');
    const out = composeBriefBody(twice, 'insert_after_section', 'NEW', undefined, 'Notes');
    expect(out.body.indexOf('NEW')).toBeLessThan(out.body.indexOf('b'));
    expect(out.warning).toMatch(/matches 2 sections/);
  });

  it('blank-line runs away from the insertion point are left untouched', () => {
    const spaced = ['## A', '```', 'x', '', '', '', 'y', '```', '', '## B', 'b', ''].join('\n');
    const out = composeBriefBody(spaced, 'insert_after_section', 'NEW', undefined, 'B');
    expect(out.body).toContain('x\n\n\n\ny');
  });

  it('a duplicated anchor warns by anchor, not by heading', () => {
    const dup = ['<!-- anchor: abcdefgh -->', '## A', 'a', '', '<!-- anchor: abcdefgh -->', '## B', 'b', ''].join('\n');
    const out = composeBriefBody(dup, 'insert_after_section', 'NEW', 'abcdefgh');
    expect(out.warning).toMatch(/anchor 'abcdefgh'/);
    expect(out.warning).not.toMatch(/undefined/);
  });

  it('an anchor left by the author addresses its heading', () => {
    const anchored = ['<!-- anchor: abcdefgh -->', '## A', 'a', '', '## B', 'b', ''].join('\n');
    const out = composeBriefBody(anchored, 'insert_after_section', 'NEW', 'abcdefgh');
    expect(out.warning).toBeUndefined();
    expect(out.body.indexOf('NEW')).toBeLessThan(out.body.indexOf('## B'));
  });
});
