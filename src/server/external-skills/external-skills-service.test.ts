import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  renderSpecReaderSkill,
  renderBriefImplementerSkill,
  renderRefactorSkill,
  renderWorkflowImplementerSkill,
  buildExternalSkillContext,
  buildExternalSkillsBundle,
  writeFileSet,
  externalSkillsMetadata,
  SPEC_CAPABILITIES,
  isSkillSlug,
  ALL_SKILL_SLUGS,
  capabilitiesOfProjectType,
  codebaseOf,
  skillSlugsFor,
  skillSlugsOfContext,
} from './external-skills-service.js';
import type { ExternalSkillContext } from './types.js';
import { codebaseIdentity, SERVER_REQUIRED_BLOCK, skillIdentity, staleAddressBlock } from './server-required.js';
import type { ProjectRecord } from '../workspace/types.js';

const SKILL_DIRS = [
  'c4s-spec-reader',
  'c4s-brief-implementer',
  'c4s-refactor',
  'c4s-workflow-implementer',
] as const;

// 2.1.0: address injected into every generated SKILL.md — see ExternalSkillContext.
const FIXTURE_CTX: ExternalSkillContext = {
  id: 'my-spec-project',
  workspace: 'default',
  publicUrl: 'https://c4s.example.dev',
  capabilities: SPEC_CAPABILITIES,
};
const IDENTITY = `--server '${FIXTURE_CTX.publicUrl}' --project '${FIXTURE_CTX.id}'`;
// 2.1.121 (M22 `s5l2ulpz`): the context rendered in a codebase project — the set has the implementers.
const CODEBASE_CTX: ExternalSkillContext = { ...FIXTURE_CTX, codebase: 'my-code-project' };

describe('renderers', () => {
  it('bake in --server <publicUrl> --project <id> in every c4s command, no filesystem fallback', () => {
    // 2.1.121 (M22 `s5l2ulpz`): the implementers are rendered only with
    // `codebase` in the context — their brief commands carry the codebase
    // identity; the refactor skill has Path 2 only with it.
    const CODEBASE_IDENTITY = codebaseIdentity(CODEBASE_CTX);
    const contexts: Record<string, ExternalSkillContext> = {
      'c4s-spec-reader': FIXTURE_CTX,
      'c4s-brief-implementer': CODEBASE_CTX,
      'c4s-refactor': CODEBASE_CTX,
      'c4s-workflow-implementer': CODEBASE_CTX,
    };
    const outputs = {
      'c4s-spec-reader': renderSpecReaderSkill(FIXTURE_CTX),
      'c4s-brief-implementer': renderBriefImplementerSkill(CODEBASE_CTX),
      'c4s-refactor': renderRefactorSkill(CODEBASE_CTX),
      'c4s-workflow-implementer': renderWorkflowImplementerSkill(CODEBASE_CTX),
    };
    for (const [name, body] of Object.entries(outputs)) {
      const ctx = contexts[name]!;
      expect(body, name).toContain(IDENTITY);
      // No slug-era selector survives: --workspace is implied by --server.
      expect(body, name).not.toMatch(/--workspace '/);
      // Every `c4s <verb>` command line in a sh block carries an address: the
      // specification's, or — for a brief command — the codebase project's.
      for (const line of body.split('\n').filter((l) => /^c4s [a-z_-]+ /.test(l) && !l.trimEnd().endsWith('\\'))) {
        const addressed = line.includes(IDENTITY) || (ctx.codebase !== undefined && line.includes(CODEBASE_IDENTITY));
        expect(addressed, `${name}: ${line}`).toBe(true);
      }
      // 2.1.0: identical stale-address hint in all skills (2.1.121: naming the codebase project too when there is one).
      expect(body, name).toContain('## Stale address — `PROJECT_NOT_IN_WORKSPACE`');
      expect(body, name).toContain(staleAddressBlock(ctx));
      expect(body, name).toContain(`the server at \`${FIXTURE_CTX.publicUrl}\` does not serve `);
      expect(body, name).toContain('Stop and ask the user to regenerate this skill');
      // frontmatter description starts with a verb (Read… / Implement… / Detect…)
      const desc = body.match(/^description:\s*(\S+)/m)?.[1];
      expect(desc, `${name} description verb`).toMatch(/^(Read|Implement|Detect)/);
      expect(body, name).not.toMatch(/walk up the directory tree/);
      expect(body, name).not.toContain('PROJECT_SLUG_NOT_FOUND');
      // 0.1.106: strictly CLI-only — no filesystem-fallback reads/writes, no MCP setup block.
      expect(body, name).not.toMatch(/[Ff]allback \(no/);
      expect(body, name).not.toMatch(/yq -i/);
      expect(body, name).not.toContain('mcp.json');
    }
    expect(outputs['c4s-brief-implementer']).toContain('c4s mark-brief-implemented');
    // 0.1.108: Path 2 (code-fix) routes through native create-mode now — the old
    // `--ct chat` + `runTransagent` workaround is gone.
    // 0.2.64: no provenance flag — passing no window is what keeps `to` open.
    // 0.2.94: Path 2 mints the brief with a finished body and starts no turn, so
    // `--ct brief` is gone from the skill entirely — asserting on its absence is
    // what keeps the old flow from creeping back in as prose.
    expect(outputs['c4s-refactor']).toContain('c4s create-brief --body-file');
    expect(outputs['c4s-refactor']).not.toContain('--ct brief');
    expect(outputs['c4s-refactor']).not.toContain('--source');
    expect(outputs['c4s-refactor']).not.toContain('runTransagent');
    expect(outputs['c4s-refactor']).not.toMatch(/--ct chat/);
  });

  /** 2.1.118 (M22): Path 2 never attaches a turn to a brief by path. 2.1.121: Path 2 exists only with `codebase`. */
  it('[ac:ac-c4s-refactor-path-2-code-fix-zapisuje] the c4s-refactor skill does not use attach-mode `c4s agent --ct brief --brief <path>` in Path 2', () => {
    const body = renderRefactorSkill(CODEBASE_CTX);
    const start = body.indexOf('### 6. Path 2');
    const end = body.indexOf('### 7.', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const path2 = body.slice(start, end);
    // Path 2 saves the brief itself…
    expect(path2).toContain('c4s create-brief --body-file');
    // …and no command line, in Path 2 or anywhere in the skill, attaches an
    // agent turn to a brief.
    for (const line of body.split('\n')) {
      expect(line).not.toMatch(/c4s agent\b[^\n]*--brief\b/);
    }
    expect(body).not.toMatch(/--brief <path>/);
    expect(body).not.toContain('--ct brief');
    // The prohibition is stated, not just absent.
    expect(path2).toMatch(/not create, not attach/);
  });
});

/**
 * 2.1.74 (M22 `m22dimpl`, step 5) — the skill does not touch the patch. 2.2.47
 * (M22 `8hsblabi`): the wording "flag" becomes "state" — a patch's state is set
 * by the patch thread's agent after implementing OR REJECTING it, or by a human
 * in the UI. So the skill neither sets it nor claims that only a human does.
 */
describe('c4s-brief-implementer and the patch state (2.2.47)', () => {
  it('[section:m22dimpl] [section:8hsblabi] marks the brief implemented, never touches the patch state, and does not claim the patch state is a human-only act', () => {
    const body = renderBriefImplementerSkill(CODEBASE_CTX);
    expect(body).toContain('c4s mark-brief-implemented <brief-path>');
    expect(body).not.toMatch(/mark_patch_applied|mark-patch-applied|mark_patch_rejected|mark-patch-rejected|applied: true|state: (applied|rejected)/);
    // The state, not a flag: set by the patch thread's agent after implementing or rejecting, or by a human in the UI.
    expect(body).toContain(
      "This skill never touches a patch: a patch's **state** is set by the agent of the patch thread after implementing or rejecting the patch, or by a human in the UI.",
    );
    expect(body).not.toMatch(/patch flag|flag of the patch/i);
    expect(body).not.toMatch(/patch[^\n]*\bapplied\b[^\n]*(only|solely|exclusively)[^\n]*(human|user)/i);
    expect(body).not.toMatch(/(only|solely|exclusively)[^\n]*(human|user)[^\n]*\bapplied\b/i);
  });
});

describe('c4s-brief-implementer loop (0.2.96 verbs)', () => {
  it('[ac:ac-body-c4s-brief-implementer-skill-md-op] discovers with list-briefs and reads with get-brief in the codebase project, files feedback with create-patch --release to the specification', () => {
    const body = renderBriefImplementerSkill(CODEBASE_CTX);
    // 2.1.121: brief commands in the codebase project, the patch in the specification.
    const codebase = codebaseIdentity(CODEBASE_CTX);
    expect(body).toContain(`c4s list-briefs --status pending --limit 10 ${codebase}`);
    expect(body).toContain(`c4s get-brief <brief-path> ${codebase}`);
    expect(body).toMatch(/printf '%s\\n' "\$PATCH_BODY" \| c4s create-patch/);
    expect(body).toContain(`  --release <release-you-read> --desc "<short-desc>" --kind drift \\\n  ${IDENTITY}`);
    expect(body).toContain('c4s mark-brief-implemented <brief-path>');
    // the description names the new verbs too
    const desc = body.match(/^description:.*$/m)?.[0] ?? '';
    expect(desc).toContain('get-brief');
    expect(desc).toContain('c4s create-patch');
    // no escape hatch: a failed command stops, it does not fall back to spec files
    expect(body).toContain('even when a `c4s` command fails');
    // 0.2.96 renamed the verbs without an alias — the old spellings must not
    // survive anywhere in any generated skill, or an agent calls a dead command.
    for (const out of [body, renderRefactorSkill(FIXTURE_CTX), renderSpecReaderSkill(FIXTURE_CTX)]) {
      expect(out).not.toMatch(/read-brief|file-patch/);
    }
  });
});

/**
 * 2.1.149 (M23 `uzh5na5j`, M22 `hl6f508m`, `8y6vz1o7`) — a patch says the
 * specification release is wrong; unfinished or out-of-scope work, and what
 * the code has not done yet, is not a patch.
 */
describe('what is not a patch (2.1.149, checked on the rendered SKILL.md files since 2.1.167)', () => {
  // 2.1.167 (M22 `m22krit0`): the AC are checked on what reaches the user — the
  // SKILL.md files the bundle writes to disk — not on the renderer's template.
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-skills-ac-'));
    writeFileSet(dir, buildExternalSkillsBundle(CODEBASE_CTX));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const renderedSkill = (dirName: string): string => fs.readFileSync(path.join(dir, dirName, 'SKILL.md'), 'utf8');

  it('[ac:ac-tresc-skilla-c4s-brief-implementer-mo] the rendered c4s-brief-implementer/SKILL.md says unfinished or out-of-scope work is not a patch', () => {
    const body = renderedSkill('c4s-brief-implementer');
    const start = body.indexOf('### 4. Feedback loop (patches)');
    const end = body.indexOf('### 5.', start);
    expect(start).toBeGreaterThan(-1);
    const step4 = body.slice(start, end);
    expect(step4).toContain('File a patch only when the specification is **wrong**');
    expect(step4).toContain(
      'A patch is **not** for work outside the scope you were given, lack of time, unfinished work, or a design you prefer over a specification that is consistent. Unfinished work stays unfinished and is reported as such, never filed against the specification.',
    );
    expect(step4).toContain('- Not a patch: "instance fields in the run file are read from a list, not from the type card — it was out of scope for this portion" (unfinished code).');
    expect(body).not.toContain('diverge from reality');
  });

  it('[ac:ac-tresc-skilla-c4s-spec-reader-mowi-ze] the rendered c4s-spec-reader/SKILL.md says a divergence where the code has not caught up with the specification is not a patch', () => {
    const section = renderedSections(renderedSkill('c4s-spec-reader')).get('## Reporting a deviation') ?? '';
    expect(section).toContain('Something the code simply has not done yet is not a patch:');
    expect(section).toContain('c4s create-patch');
    expect(section).not.toContain('disagrees with reality');
  });
});

describe('c4s-spec-reader body (2.1.8 — get-page has no line window)', () => {
  const body = renderSpecReaderSkill(FIXTURE_CTX);

  it('[ac:ac-body-c4s-spec-reader-skill-md-zawiera] carries the tag↔CLI mapping, resolve, page/section navigation, discovery and c4s ask — CLI-only', () => {
    // tag ↔ CLI mapping: exactly five rows, one per tag
    const mappingRows = body.split('\n').filter((l) => /^\| `<[a-z_]+ .*\/>` \| `c4s [a-z_]+ /.test(l));
    expect(mappingRows).toHaveLength(5);
    for (const tag of ['inline_mention', 'single_element', 'element_list', 'tagged_list', 'tagged_list_mixed']) {
      expect(mappingRows.some((r) => r.startsWith(`| \`<${tag} `) && r.includes(`c4s ${tag} --`)), tag).toBe(true);
    }
    // c4s resolve
    expect(body).toContain(`c4s resolve some-page.md ${IDENTITY}`);
    // navigation section: search-pages → anchor → batched get-sections, outline, list-pages, get-page
    expect(body).toContain('## Navigating pages and sections');
    expect(body).toMatch(/c4s search-pages --query "<phrase>" .*# hits carry an anchor/);
    expect(body).toContain(`c4s get-sections --anchors a,b,c ${IDENTITY}`);
    expect(body).toContain(`c4s get-page-outline --root-id pages --path some/page.md ${IDENTITY}`);
    expect(body).toContain(`c4s list-pages --root-id pages`);
    expect(body).toContain(`c4s get-page --root-id pages --path some/page.md ${IDENTITY}`);
    // the get-page guard is gone (2.1.8): no `--range` anywhere in the skill
    expect(body).not.toContain('--range');
    // discovery section and the c4s ask mention
    expect(body).toContain('## Discovery');
    expect(body).toContain(`c4s catalog ${IDENTITY}`);
    expect(body).toContain(`c4s ask "<question>" ${IDENTITY}`);
    // CLI-only: no MCP setup section
    expect(body).not.toMatch(/^#+ .*MCP setup/im);
    expect(body).not.toContain('mcp.json');
    expect(body).toContain('CLI-only');
  });

  it('[ac:ac-body-c4s-spec-reader-skill-md-zawiera-2] search → anchor → batched get-sections, outline as a document-order tree, get-page as anchor-keyed sections whose cut read resumes via outline + sections', () => {
    // search hit already carries the anchor, then ONE batched get-sections
    expect(body).toContain('a search hit already carries the anchor');
    expect(body).toContain(`c4s get-sections --anchors a,b,c ${IDENTITY}`);
    expect(body).toContain('Fetch sections in **batches**');
    expect(body).toContain('Asking anchor-by-anchor costs one command per section');
    // outline: a tree in document order
    expect(body).toContain('comes back as a tree in document order');
    // get-page: sections keyed by anchor, frontmatter and preamble, XML tags untouched
    expect(body).toContain('The page comes back as **structure**');
    expect(body).toContain('{ rootId, path, hash, frontmatter?, preamble?, results[] }');
    expect(body).toContain('Each item of `results` is one section');
    expect(body).toContain('The anchor is a field');
    expect(body).toContain('`frontmatter.raw` is the frontmatter verbatim');
    expect(body).toContain('`preamble` is the text above the first heading');
    expect(body).toContain('XML tags in `body` are left untouched');
    // a cut read resumes through get-page-outline + get-sections — never a line window
    expect(body).toContain(
      'There is no line window on `get-page`: to continue a cut read, go through `get-page-outline` and `get-sections`.',
    );
    expect(body).not.toMatch(/--range|non-section-indexed|indexed root/);
  });
});

describe('buildExternalSkillContext', () => {
  const project: ProjectRecord = {
    cwd: '/abs/my-spec-project',
    id: 'my-spec-project',
    addedAt: '2026-01-01T00:00:00.000Z',
  };

  it('carries { id, workspace, publicUrl, capabilities } — no slug, no directory', () => {
    const ctx = buildExternalSkillContext(project, { name: 'default', defaultPort: 4500 });
    // 2.1.77 (M22 `m22dserv`): the project's capability set rides along (absent = a Specification's).
    expect(ctx).toEqual({
      id: 'my-spec-project',
      workspace: 'default',
      publicUrl: 'http://localhost:4500',
      capabilities: SPEC_CAPABILITIES,
    });
    expect(JSON.stringify(ctx)).not.toContain('/abs/');
    // 2.1.121: no `codebase` passed — the field is absent, not `undefined`-valued.
    expect('codebase' in ctx).toBe(false);
  });

  it('[section:s5l2ulpz] carries the optional `codebase` — the current project\'s id — only when it is given', () => {
    const ctx = buildExternalSkillContext(project, { name: 'default', defaultPort: 4500 }, undefined, SPEC_CAPABILITIES, 'my-code');
    expect(ctx).toEqual({
      id: 'my-spec-project',
      workspace: 'default',
      publicUrl: 'http://localhost:4500',
      capabilities: SPEC_CAPABILITIES,
      codebase: 'my-code',
    });
  });

  it('[section:s5l2ulpz] `codebaseOf` gives the current project\'s id with `briefs`, nothing without', () => {
    expect(codebaseOf('my-code', capabilitiesOfProjectType('codebase')!)).toBe('my-code');
    expect(codebaseOf('my-spec', capabilitiesOfProjectType('spec')!)).toBeUndefined();
    expect(codebaseOf('my-spec', undefined)).toBeUndefined();
  });

  it("uses the workspace's publicUrl when set, and an explicit override over it", () => {
    const ws = { name: 'team', defaultPort: 4500, publicUrl: 'https://c4s.firma.dev' };
    expect(buildExternalSkillContext(project, ws).publicUrl).toBe('https://c4s.firma.dev');
    expect(buildExternalSkillContext(project, ws, 'https://other.dev/').publicUrl).toBe('https://other.dev');
  });

  it('renders identical skills before and after the spec repo moved', () => {
    const moved = { ...project, cwd: '/elsewhere/renamed-dir' };
    const ws = { name: 'default', defaultPort: 4500 };
    expect(buildExternalSkillsBundle(buildExternalSkillContext(moved, ws))).toEqual(
      buildExternalSkillsBundle(buildExternalSkillContext(project, ws)),
    );
  });
});

describe('isSkillSlug / ALL_SKILL_SLUGS', () => {
  it('recognizes exactly the four known slugs (2.1.99 M22 `s5l2ulpz`)', () => {
    expect(ALL_SKILL_SLUGS).toEqual(['spec-reader', 'brief-implementer', 'refactor', 'workflow-implementer']);
    expect(isSkillSlug('c4s-workflow-implementer')).toBe(false);
    for (const slug of ALL_SKILL_SLUGS) expect(isSkillSlug(slug)).toBe(true);
    expect(isSkillSlug('bogus')).toBe(false);
  });
});

describe('externalSkillsMetadata', () => {
  it('[ac:ac-zestaw-skilli-w-projekcie-bez-mozliwo] the set follows `briefs` of the CURRENT project — two skills in a specification (no `briefs`), four in a codebase project', () => {
    // 2.1.121: `briefs` lives in the codebase type, so a specification has two skills.
    expect(SPEC_CAPABILITIES.has('briefs')).toBe(false);
    expect(skillSlugsFor(SPEC_CAPABILITIES)).toEqual(['spec-reader', 'refactor']);
    expect(externalSkillsMetadata(capabilitiesOfProjectType('spec')!).map((m) => m.slug)).toEqual(['spec-reader', 'refactor']);
    expect(skillSlugsFor(capabilitiesOfProjectType('codebase')!)).toEqual([
      'spec-reader',
      'brief-implementer',
      'refactor',
      'workflow-implementer',
    ]);
    // The context decides the same way: with `codebase` four, without two.
    expect(skillSlugsOfContext(FIXTURE_CTX)).toEqual(['spec-reader', 'refactor']);
    expect(skillSlugsOfContext(CODEBASE_CTX)).toEqual(['spec-reader', 'brief-implementer', 'refactor', 'workflow-implementer']);
  });

  it('returns exactly four entries with no SKILL.md content', () => {
    const meta = externalSkillsMetadata(capabilitiesOfProjectType('codebase')!);
    expect(meta).toHaveLength(4);
    expect(meta.map((m) => m.slug).sort()).toEqual(['brief-implementer', 'refactor', 'spec-reader', 'workflow-implementer']);
    for (const m of meta) {
      expect(typeof m.name).toBe('string');
      expect(typeof m.description).toBe('string');
    }
  });
});

describe('buildExternalSkillsBundle', () => {
  it('defaults to all four skills with `codebase` in the context, keyed by <dirName>/SKILL.md', () => {
    const bundle = buildExternalSkillsBundle(CODEBASE_CTX);
    expect([...bundle.keys()].sort()).toEqual([
      'c4s-brief-implementer/SKILL.md',
      'c4s-refactor/SKILL.md',
      'c4s-spec-reader/SKILL.md',
      'c4s-workflow-implementer/SKILL.md',
    ]);
    expect(bundle.get('c4s-refactor/SKILL.md')).toBe(renderRefactorSkill(CODEBASE_CTX));
    expect(bundle.get('c4s-workflow-implementer/SKILL.md')).toBe(renderWorkflowImplementerSkill(CODEBASE_CTX));
  });

  it('[ac:ac-zestaw-skilli-w-projekcie-bez-mozliwo] without `codebase` renders two skills, and never an implementer — even when the selection names one', () => {
    expect([...buildExternalSkillsBundle(FIXTURE_CTX).keys()].sort()).toEqual([
      'c4s-refactor/SKILL.md',
      'c4s-spec-reader/SKILL.md',
    ]);
    expect([...buildExternalSkillsBundle(FIXTURE_CTX, ['brief-implementer', 'workflow-implementer']).keys()]).toEqual([]);
  });

  it('narrows to an explicit selection', () => {
    const bundle = buildExternalSkillsBundle(FIXTURE_CTX, ['spec-reader']);
    expect([...bundle.keys()]).toEqual(['c4s-spec-reader/SKILL.md']);
  });

  it('is deterministic for the same ctx', () => {
    const before = buildExternalSkillsBundle(FIXTURE_CTX);
    const after = buildExternalSkillsBundle(FIXTURE_CTX);
    expect([...before.entries()]).toEqual([...after.entries()]);
  });
});

describe('writeFileSet', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-skills-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('writes every entry, creating the target dir lazily', () => {
    const bundle = buildExternalSkillsBundle(CODEBASE_CTX);
    const written = writeFileSet(dir, bundle);
    expect(written).toHaveLength(4);
    for (const d of SKILL_DIRS) {
      expect(fs.existsSync(path.join(dir, d, 'SKILL.md'))).toBe(true);
    }
  });

  it('overwrites unconditionally, no hash-diff', () => {
    writeFileSet(dir, buildExternalSkillsBundle(FIXTURE_CTX));
    const target = path.join(dir, 'c4s-refactor', 'SKILL.md');
    fs.writeFileSync(target, '# hand-edited', 'utf8');
    writeFileSet(dir, buildExternalSkillsBundle(FIXTURE_CTX));
    expect(fs.readFileSync(target, 'utf8')).toBe(renderRefactorSkill(FIXTURE_CTX));
  });

  it('[ac:ac-claude4spec-patches-powstaje-wylaczn] the FileSet the ZIP packs and `c4s install-skills` writes never creates `.claude4spec/patches/`', () => {
    const bundle = buildExternalSkillsBundle(CODEBASE_CTX);
    for (const [relPath] of bundle) expect(relPath).not.toMatch(/patches/);
    writeFileSet(dir, bundle);
    expect(fs.readdirSync(dir).sort()).toEqual([...SKILL_DIRS].sort());
  });

  it('leaves sibling non-SKILL.md files untouched', () => {
    writeFileSet(dir, buildExternalSkillsBundle(FIXTURE_CTX));
    const sibling = path.join(dir, 'c4s-refactor', 'NOTES.md');
    fs.writeFileSync(sibling, 'my own notes', 'utf8');
    writeFileSet(dir, buildExternalSkillsBundle(FIXTURE_CTX));
    expect(fs.readFileSync(sibling, 'utf8')).toBe('my own notes');
  });
});

// ---------------------------------------------------------------------------
// 2.1.14 (M22) — the shared blocks of the three renderers and the rewritten
// c4s-spec-reader body. The page sections below are the spec page
// `modules/m22-external-skills/c4s-spec-reader.md` at release 2.1.14, verbatim
// (2.1.58: `sws0pnrn` with the third neighbouring code, `zvd7wn4t` with the
// WORKSPACE_NOT_REGISTERED paragraph; 2.1.99: `h4vfz91m` sends the user to
// Settings → External Skills; 2.1.112: `zvd7wn4t` sends the user to run
// `claude4spec` in the workspace home directory)
// (placeholders `<publicUrl>` / `<id>` unsubstituted); the renderer emits them
// 1:1 with the placeholders substituted.
// ---------------------------------------------------------------------------

const SPEC_READER_PAGE_2_1_14: Record<string, string> = {
  "coz7bila": "This skill is bound to one claude4spec specification project — every `c4s` command below carries its identity (`--server '<publicUrl>' --project '<id>'`), so it works from any cwd, including a foreign code repo whose pages reference this spec's entities. Do NOT `cd` into the spec repo; the identity is baked in, not derived from cwd.\n\n**CLI-only — no filesystem fallback.** Every command below goes through `c4s`. If `c4s` isn't installed, STOP and ask the user to install it — never read the spec repo's pages or entity files directly.",
  "sws0pnrn": "Every `c4s` command in this skill talks to a running `npx @inharness-ai/claude4spec` server. There is no filesystem-scoped subset: since 0.2.13 the CLI opens no database and reads no specification file, so reading a brief, listing entities and running an agent turn all fail the same way when the server is down.\n\n`SERVER_NOT_RUNNING` **(exit 8) from any command — stop.** Ask the user to start the server, and wait. Do not start one yourself (a CLI-spawned server is an unsupervised second process on the user's machine), and do not work around the failure by reading or writing the spec repo's files by hand — that is the thing this skill exists to prevent, and the reason it is CLI-only.\n\nThree neighbouring codes mean something else, and starting a server will not fix any of them: `SERVER_NOT_RECOGNIZED` (something is listening, but it is not claude4spec), `PROJECT_NOT_IN_WORKSPACE` (the server is fine, but it does not serve this skill's project — see \"Stale address\" below) and `WORKSPACE_NOT_REGISTERED` (the project lies in a workspace home directory this machine has never registered). Report those as they are.",
  "h4vfz91m": "`PROJECT_NOT_IN_WORKSPACE` means the server at `<publicUrl>` does not serve the project `<id>` — the address baked into this skill is stale. **Stop and ask the user to regenerate this skill** (Settings → External Skills, or `c4s install-skills`). Do not guess another `--project` or `--server` value.",
  "t8xj5140": "Install `claude4spec` (Node 20+) and use the `c4s` CLI. Subcommand names match XML tag names 1:1 — append `--server '<publicUrl>' --project '<id>'` to every command below.\n\n| XML tag | CLI equivalent |\n|---------|----------------|\n| `<inline_mention type=\"endpoint\" slug=\"X\"/>` | `c4s inline_mention --type endpoint --slug X --server '<publicUrl>' --project '<id>'` |\n| `<single_element type=\"dto\" slug=\"X\"/>` | `c4s single_element --type dto --slug X --server '<publicUrl>' --project '<id>'` |\n| `<element_list type=\"endpoint\" slugs=\"a,b,c\"/>` | `c4s element_list --type endpoint --slugs a,b,c --server '<publicUrl>' --project '<id>'` |\n| `<tagged_list type=\"dto\" tags=\"auth\" filter=\"and\"/>` | `c4s tagged_list --type dto --tags auth --filter and --server '<publicUrl>' --project '<id>'` |\n| `<tagged_list_mixed tags=\"public\"/>` | `c4s tagged_list_mixed --tags public --server '<publicUrl>' --project '<id>'` |",
  "foj9tbk4": "```sh\nc4s resolve some-page.md --server '<publicUrl>' --project '<id>'                # writes markdown with tags expanded inline\nc4s resolve some-page.md --format json --server '<publicUrl>' --project '<id>'   # writes { content, resolved: [...] }\n```\n\nThis is a RENDER convenience, and the only surface that still offers it. It takes a path to a markdown file **you already have** — a page in the repo you are working in, for instance. It is not how you read the specification's own pages, and there is no MCP equivalent: expanding a tag pastes the entity's payload over the reference, and the reference is the more useful half. To read a spec page, ask for it with `get-page` (tags stay unexpanded) and follow the embeds you care about by slug (`c4s single_element --type <t> --slug <s>`).",
  "dw3xlkgn": "A whole page is often more than you need. Pages are addressed by the full key `(rootId, path)` — the same relative path can exist in several roots, so `--root-id` is required and there is no silent fallback. Sections are addressed by `anchor` alone (globally unique), so section commands take no root.\n\nThe normal path from \"I have a phrase\" to \"I have the text\" is TWO commands, not three — a search hit already carries the anchor, so there is nothing to look up in between:\n\n```sh\nc4s search-pages --query \"<phrase>\" --server '<publicUrl>' --project '<id>'   # hits carry an anchor\nc4s get-sections --anchors a,b,c --server '<publicUrl>' --project '<id>'      # bodies of several sections in ONE call\n```\n\nFetch sections in **batches** — `get-sections` takes a comma-separated list and returns `{ results: [...] }` in input order. An unknown anchor comes back as an error **inside its own item**, so one bad anchor does not lose the other sections. Asking anchor-by-anchor costs one command per section for no benefit.\n\nTo see what a page contains before pulling any of it, ask for its outline. It comes back as a tree in document order — a table of contents — and every node carries the section's anchor, its heading, its level and the size of its own body, so you can pick exactly the anchors worth fetching:\n\n```sh\nc4s get-page-outline --root-id pages --path some/page.md --server '<publicUrl>' --project '<id>'\nc4s list-pages --root-id pages [--prefix modules/] --server '<publicUrl>' --project '<id>'\n```\n\nWhole page, when you really want all of it:\n\n```sh\nc4s get-page --root-id pages --path some/page.md --server '<publicUrl>' --project '<id>'\n```\n\nThe page comes back as **structure**, not as one text: `{ rootId, path, hash, frontmatter?, preamble?, results[] }`. Each item of `results` is one section — `anchor`, `heading_text`, `heading_level`, `body` — in document order. The anchor is a field, so you pass it straight to `get-sections`; `body` holds neither the anchor line nor the heading line. `frontmatter.raw` is the frontmatter verbatim and `frontmatter.fields` its parsed keys (absent when the YAML does not parse); `preamble` is the text above the first heading. `hash` is what a write expects. Add `--format text` to get the page assembled back into markdown for reading.\n\nXML tags in `body` are left untouched — the tag is the edge to another entity, so expanding it would replace a link with a payload. Resolve the tags you care about with the commands above. On a page over the response budget, some items come back with `truncated: true` and no `body`, and `message` names their anchors — fetch those with `get-sections`. There is no line window on `get-page`: to continue a cut read, go through `get-page-outline` and `get-sections`.",
  "wy9a0mdr": "- `c4s catalog --server '<publicUrl>' --project '<id>'` — the ENTRY POINT: page roots (`id`, `name`, `dir`, `builtin`, `pageCount`), active entity types with counts + version + description + roleNoun + mcpToolsLine per type, tag count. Start here; it is cheap and it tells you what else is worth asking.\n- `c4s describe --type <t> --server '<publicUrl>' --project '<id>'` — what a type IS: JSON Schemas, the value `constraints` a write must satisfy, `selectableFields` (the names `--select` accepts), `contentFields` (fields no generic read carries, each with the operation that issues them) and `searchableFields`. Worth calling before a READ, not just before a write.\n- `c4s list-tags [--with-counts] [--min-count <n>] [--co-occurring-with <slug>] --server '<publicUrl>' --project '<id>'` — the project tags. Counts are OFF by default (they are a product of tags by types); `--co-occurring-with` returns the tags sharing entities with one you name, which is how you discover a taxonomy without already knowing it.\n- `c4s list-entities --type endpoint [--tags auth] [--tag-filter and|or] [--sort createdAt|title|slug] [--dir asc|desc] [--mode items|count] --server '<publicUrl>' --project '<id>'` — full paginated traversal of one type. Rows are `{ slug, title }`: discovery answers with keys, and you follow up with `get-entities` for content. `--mode count` answers \"how many\" without listing. Only the default `createdAt` order has a write-stable offset window.\n- `c4s get-entities --type dto --slugs a,b,c [--select <f1,f2>] --server '<publicUrl>' --project '<id>'` — several entities in one call. `--select` names top-level fields (`slug`, `title` and `tags` always come back); omit it for every field except content-bearing ones, or pass `--select=` for the identity skeleton alone.\n- `c4s get-field-content --type diagram --slug <s> --field source --server '<publicUrl>' --project '<id>'` — the content of ONE content-bearing field. Such a field is carried by no generic read (you get `has<Field>` / `<field>Bytes` instead), so this is the only way to read one.\n- `c4s search-entities --type ac --query \"<phrase>\" [--fields <f1,f2>] --server '<publicUrl>' --project '<id>'` — text search inside one type (the type is required); the output always declares `searchedFields`, so an empty result is distinguishable from an unsearched field.\n- `c4s resolve-identity --query \"<fragment>\" [--types endpoint,dto] --server '<publicUrl>' --project '<id>'` — the only cross-type command: \"what is this called?\" from a fragment of a name.\n- `c4s check-consistency [--severity <s>] [--rule <r>] --server '<publicUrl>' --project '<id>'` — the spec's own diagnostics (broken references, drift between disk and index).\n\nEvery list command accepts `--limit` / `--offset` and reports `total` + `hasMore` — measure before you fetch.\n\nEvery command above is one of the fifteen read-only **discovery operations** under a CLI name. The operation owns the behaviour — pagination, response budget, sort order, and what an error suggests you do next; the command is a transport over it. The mapping, when you need to read the operation's contract:\n\n| CLI command | Operation |\n|-------------|-----------|\n| `c4s catalog` | `overview` |\n| `c4s describe` | `describe_types` |\n| `c4s list-tags` | `list_tags` |\n| `c4s inline_mention` / `single_element` / `element_list` / `detail` | `get_entities` (one projection each) |\n| `c4s get-field-content` | `get_field_content` |\n| `c4s tagged_list` / `tagged_list_mixed` | `list_entities` (tag-filtered) |\n| `c4s get-entities` / `c4s list-entities` | `get_entities` / `list_entities` (the canonical surface the aliases above sit on) |\n| `c4s list-pages` / `c4s get-page` | `list_pages` / `get_page` |\n| `c4s get-page-outline` / `c4s get-sections` | `get_page_outline` / `get_sections` |\n| `c4s search-pages` / `c4s search-entities` | `search_pages` / `search_entities` |\n| `c4s check-consistency` / `c4s resolve-identity` | `check_consistency` / `resolve_identity` |\n| `c4s find-references` | `find_references` |\n| `c4s release-list` / `c4s release-diff` | `release_list` / `release_diff` (see \"Reading a release delta\" below) |\n\nAll output is JSON (pretty) by default. Use `--compact` for pipelines and `--format text` for terminal-friendly output. Errors go to stderr as JSON with an exit code > 0, and an error is navigable rather than merely a refusal: a `*_NOT_FOUND` names the alternatives it knows about, and an `INVALID_ARGUMENT` names the call that would have worked. Read the `hint` before guessing again.\n\nNone of these commands mutates the project: they render read operations of the specification, and `c4s` opens no database of its own.",
  // 2.1.121: the release delta and the deviation report, pinned to a release.
  // 2.1.193: a changed entity arrives as `hunks` with `path`; `--entity-view full`.
  "cmn5o5jb": "The specification is published in named releases. When your work is pinned to releases — a brief names them, or you are catching up on what changed — read the change between two releases instead of the whole current state:\n\n```sh\nc4s release-list --server '<publicUrl>' --project '<id>'                                                 # releases, newest first\nc4s release-diff --from <a> --to <b> --summary-only --server '<publicUrl>' --project '<id>'              # the map of the delta, no bodies\nc4s release-diff --from <a> --to <b> --paths <page> --section-limit 20 --server '<publicUrl>' --project '<id>'   # one window of section changes\n```\n\n`--from` takes a release name or `initial`; `--to` takes a release name or `current` (the unreleased working state — ask for it only when you deliberately want what is not released yet). Start with `--summary-only`, then narrow with `--paths`, `--roots`, `--entity-types` or `--slugs` and page through sections with `--section-offset` / `--section-limit`. A cut answer carries `truncated` and a `truncationHint` — a ready-to-run command for the next window; run it rather than guessing flags. Remember which release you read: a deviation is reported against it.\n\nA changed entity (`op: 'update'`) arrives as its changed lines, not as two full states: `hunks`, each with a `path` to the field where the hunk's first change sits, and a `content` that marks what was before and what is after with `<before_change>` / `<after_change>` tags — read them like a changed section. A created entity carries `after`, a deleted one `before`. When the changed lines are not enough and you need the whole shape before and after, ask for the full states of that one entity, narrowed so it comes first:\n```sh\nc4s release-diff --from <a> --to <b> --entity-types <type> --slugs <slug> --entity-view full --server '<publicUrl>' --project '<id>'\n```\nThis is still the delta between the two releases, not the current state. An entity marked `truncated` in the default view has lost trailing hunks that no further window brings back — narrow to it or use `--entity-view full`.",
  // 2.1.149: `8y6vz1o7` says that what the code has not done yet is not a patch.
  "8y6vz1o7": "If what you read in a release is wrong — silent on something the code needs, contradicting the code or itself, ambiguous, or infeasible — report it to the spec author as a patch pinned to the release you read. Something the code simply has not done yet is not a patch:\n\n```sh\nprintf '%s\\n' \"$PATCH_BODY\" | c4s create-patch \\\n  --release <release-you-read> --desc \"<short-desc>\" --kind drift \\\n  --server '<publicUrl>' --project '<id>'\n```\n\nThe body (stdin, or `--body-file <f>`) goes below an auto-generated `# Patch — <short-desc>` heading. Structure it as two sections: `## What I found` (the drift / missing detail / incorrect assumption) and `## Suggestion` (what the spec author should consider). `--kind` is `drift` (default), `missing`, `incorrect` or `clarification`. `RELEASE_NOT_FOUND` means the release name is wrong — check it with `c4s release-list`; do not guess another one.\n\nThis is the only write this skill makes, and it goes through the server. **Never write the specification's files** — not pages, not entities, not patch files by hand.",
  "a28ukbcn": "When a question goes beyond resolving entities or pages, `c4s ask` runs a synchronous agent turn against the specification:\n\n```sh\nc4s ask \"<question>\" --server '<publicUrl>' --project '<id>'\n```\n\nIt needs the same running server every other command here needs — see \"Server required\" above. What is different about it is the cost, not the requirement: it runs a full agent turn rather than answering from the index, so it can also come back `AGENT_UNAVAILABLE` or `TIMEOUT`.",
  "zvd7wn4t": "If `c4s` reports `PROJECT_NOT_IN_WORKSPACE` or `PROJECT_ID_NOT_FOUND`, this skill's baked-in address (`--server '<publicUrl>' --project '<id>'`) is stale — stop and ask the user to regenerate the skill (see \"Stale address\" above). If `c4s ask` reports the server isn't recognized as a claude4spec server, or that the project failed to build (`PROJECT_BUILD_FAILED`), that's a problem on the spec repo/server side — report it to the user; don't try to fix the spec repo from here.\n\n\nIf `c4s` reports `WORKSPACE_NOT_REGISTERED`, the project lives in a workspace home directory that is not registered on this machine. Do not start the server yourself: tell the user to run `claude4spec` in the workspace home directory (the directory holding `.claude4spec/workspace.json`), then retry.",
};

const SPEC_READER_HEADINGS: Array<[anchor: string, heading: string]> = [
  ['coz7bila', '# c4s-spec-reader'],
  ['sws0pnrn', '## Server required — for every step'],
  ['h4vfz91m', '## Stale address — `PROJECT_NOT_IN_WORKSPACE`'],
  ['t8xj5140', '## Resolving a tag'],
  ['foj9tbk4', '## Expanding a whole page'],
  ['dw3xlkgn', '## Navigating pages and sections'],
  ['wy9a0mdr', '## Discovery'],
  ['cmn5o5jb', '## Reading a release delta'],
  ['8y6vz1o7', '## Reporting a deviation'],
  ['a28ukbcn', '## Asking the spec agent'],
  ['zvd7wn4t', '## Errors'],
];

/** A ctx whose every value is distinctive, so a leak of any one is greppable. */
const LEAK_CTX: ExternalSkillContext = {
  id: 'proj-q7x2',
  workspace: 'ws-zz9-unique',
  publicUrl: 'https://spec.example.test:4999',
  capabilities: SPEC_CAPABILITIES,
};

/**
 * 2.1.121 (M22 `s5l2ulpz`, `8tvwx2ry`): the context a skill of the set is
 * rendered with — the implementers exist only with `codebase`, and their brief
 * commands carry the codebase identity. The reader and refactor are rendered
 * without it (the refactor's codebase variant has its own tests).
 */
const LEAK_CODEBASE = 'code-p3m';
const IMPLEMENTERS = new Set(['c4s-brief-implementer', 'c4s-workflow-implementer']);
const leakCtxFor = (name: string): ExternalSkillContext =>
  IMPLEMENTERS.has(name) ? { ...LEAK_CTX, codebase: LEAK_CODEBASE } : LEAK_CTX;
/** The identities a command line of a skill may carry: the specification's, and the codebase project's when the context has one. */
const identitiesOf = (ctx: ExternalSkillContext): string[] =>
  ctx.codebase === undefined ? [skillIdentity(ctx)] : [skillIdentity(ctx), codebaseIdentity(ctx)];
const carriesIdentity = (line: string, ctx: ExternalSkillContext): boolean =>
  identitiesOf(ctx).some((identity) => line.includes(identity));

const squash = (t: string): string => t.replace(/\s+/g, ' ').trim();
const substitute = (t: string, ctx: ExternalSkillContext): string =>
  t.replaceAll('<publicUrl>', ctx.publicUrl).replaceAll('<id>', ctx.id);

/** Rendered body split into `heading → section text (without the heading line)`. */
function renderedSections(rendered: string): Map<string, string> {
  const body = rendered.slice(rendered.indexOf('\n---\n') + 5);
  const out = new Map<string, string>();
  let heading: string | null = null;
  let buf: string[] = [];
  for (const line of body.split('\n')) {
    if (/^#{1,2} /.test(line)) {
      if (heading !== null) out.set(heading, buf.join('\n'));
      heading = line;
      buf = [];
    } else {
      buf.push(line);
    }
  }
  if (heading !== null) out.set(heading, buf.join('\n'));
  return out;
}

function expectSectionVerbatim(anchor: string, ctx: ExternalSkillContext = LEAK_CTX): void {
  const heading = SPEC_READER_HEADINGS.find(([a]) => a === anchor)![1];
  const got = renderedSections(renderSpecReaderSkill(ctx)).get(heading);
  expect(got, `section ${heading} missing`).toBeDefined();
  expect(squash(got!)).toBe(squash(substitute(SPEC_READER_PAGE_2_1_14[anchor]!, ctx)));
}

describe('M22 shared renderer blocks (2.1.14)', () => {
  const renderers = {
    'c4s-spec-reader': renderSpecReaderSkill,
    'c4s-brief-implementer': renderBriefImplementerSkill,
    'c4s-refactor': renderRefactorSkill,
    'c4s-workflow-implementer': renderWorkflowImplementerSkill,
  } as const;

  it('[section:m22dserv] [section:k2neuedv] all four renderers carry the same "Server required" block, the same ctx-parameterized "Stale address" block and the quoted identity on every c4s command', () => {
    const identity = `--server '${LEAK_CTX.publicUrl}' --project '${LEAK_CTX.id}'`;
    expect(skillIdentity(LEAK_CTX)).toBe(identity);
    for (const [name, render] of Object.entries(renderers)) {
      const ctx = leakCtxFor(name);
      const out = render(ctx);
      expect(out, name).toContain(SERVER_REQUIRED_BLOCK);
      expect(out, name).toContain(staleAddressBlock(ctx));
      // the stale block is parameterized by publicUrl and id
      expect(staleAddressBlock(LEAK_CTX)).toContain(`the server at \`${LEAK_CTX.publicUrl}\` does not serve the project \`${LEAK_CTX.id}\``);
      // Server required: stop on SERVER_NOT_RUNNING, the two neighbouring codes told apart
      expect(SERVER_REQUIRED_BLOCK).toContain('`SERVER_NOT_RUNNING` **(exit 8) from any command — stop.**');
      expect(SERVER_REQUIRED_BLOCK).toContain('`SERVER_NOT_RECOGNIZED`');
      expect(SERVER_REQUIRED_BLOCK).toContain('`PROJECT_NOT_IN_WORKSPACE`');
      // 2.1.58: the third neighbouring code, told apart from the server being down.
      expect(SERVER_REQUIRED_BLOCK).toContain('`WORKSPACE_NOT_REGISTERED` (the project lies in a workspace home directory this machine has never registered)');
      // every c4s command line (sh block or table cell) carries the quoted identity
      const commands = out
        .split('\n')
        .flatMap((l) => (/^c4s [a-z_-]+ /.test(l) && !l.trimEnd().endsWith('\\') ? [l] : []));
      expect(commands.length, name).toBeGreaterThan(0);
      for (const c of commands) expect(carriesIdentity(c, ctx), `${name}: ${c}`).toBe(true);
      // no unquoted identity survives anywhere
      expect(out, name).not.toContain(`--server ${LEAK_CTX.publicUrl}`);
      expect(out, name).not.toContain(`--project ${LEAK_CTX.id}`);
    }
  });

  it('[section:k2neuedv] [section:s5l2ulpz] the identity string has a second, codebase form; the "Stale address" block names the codebase project too when the context has one', () => {
    const ctx: ExternalSkillContext = { ...LEAK_CTX, codebase: 'code-p3m' };
    expect(codebaseIdentity(ctx)).toBe(`--server '${LEAK_CTX.publicUrl}' --project 'code-p3m'`);
    // the specification form is unchanged by `codebase`
    expect(skillIdentity(ctx)).toBe(skillIdentity(LEAK_CTX));
    // without `codebase` there is no codebase form to render
    expect(() => codebaseIdentity(LEAK_CTX)).toThrow(/no `codebase`/);
    const block = staleAddressBlock(ctx);
    expect(block).toContain(
      `the server at \`${LEAK_CTX.publicUrl}\` does not serve the project \`code-p3m\` or the project \`${LEAK_CTX.id}\` — the address baked into this skill is stale.`,
    );
    expect(block).toContain('(Settings → External Skills, or `c4s install-skills`)');
    // without `codebase` the block is the single-project text
    expect(staleAddressBlock(LEAK_CTX)).not.toContain(' or the project ');
  });

  it('[section:qv83eat4] [section:sa9x6lzh] c4s-brief-implementer and c4s-refactor tell WORKSPACE_NOT_REGISTERED apart: stop, ask for a one-time server start with --cwd <home>, never start it yourself', () => {
    const stop =
      '`WORKSPACE_NOT_REGISTERED` means the spec project lies in a workspace home directory this machine has never registered — stop and ask the user to start the server once with `--cwd <home>`; do not start it yourself.';
    const implementerCtx = leakCtxFor('c4s-brief-implementer');
    const implementer = renderBriefImplementerSkill(implementerCtx);
    const refactor = renderRefactorSkill(LEAK_CTX);
    expect(implementer).toContain(stop);
    expect(refactor).toContain(stop);
    // In the implementer it closes the "Reaching the briefs and the specification" paragraph.
    const reaching = implementer.split('\n').find((l) => l.startsWith('**Reaching the briefs and the specification.**'))!;
    expect(reaching.endsWith(stop)).toBe(true);
    // Both still say what PROJECT_NOT_IN_WORKSPACE means (stale address → regenerate).
    expect(implementer).toContain(staleAddressBlock(implementerCtx));
    expect(refactor).toContain(staleAddressBlock(LEAK_CTX));
  });

  it('[section:m22dserv] the workspace reaches neither a c4s call nor anywhere else in the skill text', () => {
    for (const [name, render] of Object.entries(renderers)) {
      const out = render(leakCtxFor(name));
      expect(out, name).not.toContain(LEAK_CTX.workspace);
      expect(out, name).not.toContain('--workspace');
      expect(out, name).not.toContain('<workspace>');
    }
    // two ctx differing only in workspace render the same bundle
    expect(buildExternalSkillsBundle({ ...LEAK_CTX, workspace: 'other-ws' })).toEqual(buildExternalSkillsBundle(LEAK_CTX));
  });

  it('[section:m22dserv] publicUrl loses its trailing slashes when the context is built, so an address with and without "/" renders the same skill', () => {
    const project = { id: 'proj-q7x2' };
    const bare = buildExternalSkillContext(project, { name: 'w', defaultPort: 4500, publicUrl: 'https://spec.example.test' });
    const slashed = buildExternalSkillContext(project, { name: 'w', defaultPort: 4500, publicUrl: 'https://spec.example.test///' });
    const overridden = buildExternalSkillContext(project, { name: 'w', defaultPort: 4500 }, 'https://spec.example.test/');
    expect(bare.publicUrl).toBe('https://spec.example.test');
    expect(slashed.publicUrl).toBe('https://spec.example.test');
    expect(overridden.publicUrl).toBe('https://spec.example.test');
    expect(buildExternalSkillsBundle(slashed)).toEqual(buildExternalSkillsBundle(bare));
    expect(buildExternalSkillsBundle(overridden)).toEqual(buildExternalSkillsBundle(bare));
    expect(renderSpecReaderSkill(slashed)).not.toContain("test/'");
  });
});

describe('c4s-spec-reader body (2.1.14 rewrite)', () => {
  it('[section:m22dread] intro, Server required, Stale address, tag mapping, resolve, navigation, discovery with the CLI→operation table, ask and errors — in that order, CLI-only', () => {
    const headings = [...renderedSections(renderSpecReaderSkill(LEAK_CTX)).keys()];
    expect(headings).toEqual(SPEC_READER_HEADINGS.map(([, h]) => h));
    const out = renderSpecReaderSkill(LEAK_CTX);
    // tag mapping: five rows
    expect(out.split('\n').filter((l) => /^\| `<[a-z_]+ .*\/>` \| `c4s [a-z_]+ /.test(l))).toHaveLength(5);
    // the discovery table names the fifteen read operations — 2.1.121: plus the
    // two of the release delta (`release_list`, `release_diff`)
    const ops = new Set(
      [...out.matchAll(/^\| `c4s [^|]+\| (.+) \|$/gm)].flatMap((m) => [...m[1]!.matchAll(/`([a-z_]+)`/g)].map((x) => x[1]!)),
    );
    expect(ops.size).toBe(17);
    expect(ops.has('release_list') && ops.has('release_diff')).toBe(true);
    expect(out).toContain('fifteen read-only **discovery operations**');
    expect(out).not.toMatch(/^#+ .*MCP setup/im);
  });

  it('[section:c4s-spec-reader/~preamble] substitutes <publicUrl> → ctx.publicUrl and <id> → ctx.id, never ctx.workspace, emits the page frontmatter, and describes c4s ask without --ct/--brief', () => {
    const out = renderSpecReaderSkill(LEAK_CTX);
    expect(out).not.toContain('<publicUrl>');
    expect(out).not.toContain('<id>');
    expect(out).not.toContain(LEAK_CTX.workspace);
    expect(out).toContain(`--server '${LEAK_CTX.publicUrl}' --project '${LEAK_CTX.id}'`);
    expect(out.startsWith(`---
name: c4s-spec-reader
description: Read claude4spec specification entities (endpoints, DTOs, tables, AC, UI views) referenced from markdown pages through XML tags like <inline_mention/>, <single_element/>, <tagged_list/>. Use when working in a repository whose pages/ contain these tags or whose .claude4spec/ directory exists. Resolves entity slugs to full data via the c4s CLI.
---
`)).toBe(true);
    const askLine = out.split('\n').find((l) => l.startsWith('c4s ask '))!;
    expect(askLine).toBe(`c4s ask "<question>" ${skillIdentity(LEAK_CTX)}`);
    expect(out).not.toMatch(/--ct|--brief/);
  });

  it('[section:coz7bila] the intro binds the skill to one project by injected identity (not cwd) and is CLI-only with no filesystem fallback — the old "Addressing is portable" and workspace mention are gone', () => {
    expectSectionVerbatim('coz7bila');
    const out = renderSpecReaderSkill(LEAK_CTX);
    expect(out).not.toContain('Addressing is portable; execution is not');
    expect(out).not.toMatch(/in workspace/);
  });

  it('[section:sws0pnrn] "Server required — for every step" is the page text verbatim', () => {
    expectSectionVerbatim('sws0pnrn');
  });

  it('[section:h4vfz91m] "Stale address" is the page text verbatim, with the baked-in publicUrl and id', () => {
    expectSectionVerbatim('h4vfz91m');
  });

  it('[section:t8xj5140] "Resolving a tag" appends the quoted identity to all five tag commands', () => {
    expectSectionVerbatim('t8xj5140');
  });

  it('[section:foj9tbk4] "Expanding a whole page" frames c4s resolve as a render convenience for a file you already have, not a way to read spec pages', () => {
    // ASSUMPTION:m22-dev-0001 — the json comment names the real output shape
    // (`{ format, text, resolved }`) instead of the page's `{ content, resolved }`.
    const heading = '## Expanding a whole page';
    const got = renderedSections(renderSpecReaderSkill(LEAK_CTX)).get(heading)!;
    const expected = substitute(SPEC_READER_PAGE_2_1_14['foj9tbk4']!, LEAK_CTX).replace(
      '# writes { content, resolved: [...] }',
      '# writes { format, text, resolved: [...] } — the original text plus what each tag resolved to',
    );
    expect(squash(got)).toBe(squash(expected));
    expect(got).toContain('This is a RENDER convenience');
    expect(got).toContain('It is not how you read the specification\'s own pages');
  });

  it('[section:dw3xlkgn] "Navigating pages and sections" is the page text verbatim — search → anchor → batched get-sections in TWO commands', () => {
    expectSectionVerbatim('dw3xlkgn');
  });

  it('[section:wy9a0mdr] "Discovery" starts at catalog as the entry point and maps every CLI command to its read operation; the old bullet list and the "These commands are read-only" paragraph are gone', () => {
    expectSectionVerbatim('wy9a0mdr');
    const out = renderSpecReaderSkill(LEAK_CTX);
    expect(out).not.toContain('These commands are **read-only**');
    expect(out).not.toContain('(smoke test)');
    expect(out).toContain('| `c4s catalog` | `overview` |');
    expect(out).toContain('| `c4s find-references` | `find_references` |');
  });

  it('[section:a28ukbcn] "Asking the spec agent" needs the same server, costs a full turn; no thread continuation and no alias note', () => {
    expectSectionVerbatim('a28ukbcn');
    const out = renderSpecReaderSkill(LEAK_CTX);
    expect(out).not.toContain('--thread');
    expect(out).not.toContain('alias for `c4s agent --ct ask`');
    expect(out).toContain('`AGENT_UNAVAILABLE` or `TIMEOUT`');
  });

  it('[section:zvd7wn4t] "Errors" sends a stale address to regeneration and a spec-side failure to the user', () => {
    expectSectionVerbatim('zvd7wn4t');
  });
});

// ---------------------------------------------------------------------------
// 2.1.99 (M22 `pky5t1o1`, `jegk03ql`, `k2neuedv`, `m22dortg`) — the fourth
// renderer, `c4s-workflow-implementer`, and the shared blocks over four skills.
// ---------------------------------------------------------------------------

describe('M22 set of four renderers (2.1.99)', () => {
  const RENDERERS = {
    'c4s-spec-reader': renderSpecReaderSkill,
    'c4s-brief-implementer': renderBriefImplementerSkill,
    'c4s-refactor': renderRefactorSkill,
    'c4s-workflow-implementer': renderWorkflowImplementerSkill,
  } as const;
  const commandLines = (out: string): string[] =>
    out.split('\n').filter((l) => /^c4s [a-z_-]+ /.test(l) && !l.trimEnd().endsWith('\\'));

  it('[ac:ac-renderery-m22-renderspecreaderskill] all four renderers take an ExternalSkillContext and inject --server <publicUrl> --project <id> into every specification command and --server <publicUrl> --project <codebase> into every brief command — CLI-only, no slug, no project directory, no fallback, no MCP setup', () => {
    for (const [name, render] of Object.entries(RENDERERS)) {
      const ctx = leakCtxFor(name);
      const out = render(ctx);
      const commands = commandLines(out);
      expect(commands.length, name).toBeGreaterThan(0);
      for (const c of commands) expect(carriesIdentity(c, ctx), `${name}: ${c}`).toBe(true);
      // a different ctx yields a different address — the renderer is parameterized, not hard-coded
      const other = render({ ...ctx, id: 'other-id-k9', publicUrl: 'https://other.example.test' });
      expect(other, name).toContain(`--server 'https://other.example.test' --project 'other-id-k9'`);
      expect(other, name).not.toContain(LEAK_CTX.id);
      // no slug-era selector, no directory, no fallback, no MCP setup
      expect(out, name).not.toContain('--workspace');
      // the project is addressed by id — never by the slug-era `--project-slug` selector
      expect(out, name).not.toContain('--project-slug');
      expect(out, name).not.toContain('PROJECT_SLUG_NOT_FOUND');
      expect(out, name).not.toMatch(/--cwd '/);
      expect(out, name).not.toMatch(/[Ff]allback \(no/);
      expect(out, name).not.toContain('mcp.json');
      expect(out, name).not.toMatch(/^#+ .*MCP setup/im);
    }
  });

  it('[ac:ac-oba-skill-md-maja-frontmatter-z-name-i] every SKILL.md of the set opens with frontmatter carrying name and a description that starts with a verb', () => {
    for (const [name, render] of Object.entries(RENDERERS)) {
      const out = render(leakCtxFor(name));
      const fm = out.match(/^---\n([\s\S]*?)\n---\n/);
      expect(fm, `${name} frontmatter`).not.toBeNull();
      expect(fm![1]).toMatch(new RegExp(`^name: ${name}$`, 'm'));
      const desc = fm![1]!.match(/^description:\s*(\S+)/m)?.[1];
      expect(desc, `${name} description verb`).toMatch(/^(Read|Implement|Detect)$/);
    }
    expect(renderWorkflowImplementerSkill(leakCtxFor('c4s-workflow-implementer'))).toMatch(
      /^description: Implement a claude4spec brief in a code repository in waves/m,
    );
  });

  it('[ac:ac-oba-skill-md-sa-commitowalne-nie-zawie] every SKILL.md of the set is a portable CLI-only client: injected --server/--project on c4s commands, no cwd walk-up or local registry, no filesystem fallback, STOP when c4s is missing', () => {
    for (const [name, render] of Object.entries(RENDERERS)) {
      const ctx = leakCtxFor(name);
      const out = render(ctx);
      for (const c of commandLines(out)) expect(carriesIdentity(c, ctx), `${name}: ${c}`).toBe(true);
      expect(out, name).not.toMatch(/walk up the directory tree/);
      expect(out, name).not.toMatch(/yq -i/);
      // c4s missing → stop and ask the user to install it
      expect(out, name).toMatch(/If `c4s` (is not|isn't) installed, \*{0,2}STOP\*{0,2}\s+and\s+ask\s+the\s+user\s+to\s+install\s+it/i);
    }
    const wf = renderWorkflowImplementerSkill(leakCtxFor('c4s-workflow-implementer'));
    expect(wf).toContain('There is no filesystem fallback');
    expect(wf).toContain('never from a walk-up of your cwd or a local registry');
  });

  it('[ac:ac-skille-sa-orthogonalne-c4s-brief-impl] the skills are orthogonal — workflow-implementer implements a brief in waves, spec-reader reads the specification with the release delta and reports deviations, reader and refactor implement no brief — and any subset of the set renders on its own', () => {
    const workflow = renderWorkflowImplementerSkill(leakCtxFor('c4s-workflow-implementer'));
    // workflow-implementer: the same brief as c4s-brief-implementer, in waves with the work divided among agents (2.1.122)
    expect(workflow).toContain('## Workflow\n');
    expect(workflow).toMatch(/^description: [^\n]*in waves[^\n]*with the work divided among agents[^\n]*the way the built-in brief-implementation run divides it among its nodes/m);
    expect(workflow).toContain('with the work divided among agents**, the way the built-in `brief-implementation` run divides it among its nodes');
    expect(workflow).not.toMatch(/with roles/);
    const wfMeta = externalSkillsMetadata(capabilitiesOfProjectType('codebase')!).find((m) => m.slug === 'workflow-implementer');
    expect(wfMeta?.description).toMatch(/in waves, with the work divided among agents the way the brief-implementation run divides it among its nodes/);
    expect(wfMeta?.description).not.toMatch(/with roles/);
    expect(workflow).toContain('### 3. Plan the waves');
    expect(workflow).toContain('### 4. Implement wave by wave');
    expect(workflow).not.toContain('c4s create-brief');
    // spec-reader: reads the specification, its release delta, and reports a deviation
    const reader = renderSpecReaderSkill(LEAK_CTX);
    expect(reader).toContain('## Reading a release delta');
    expect(reader).toContain('## Reporting a deviation');
    // reader reads, refactor routes — neither implements a brief
    for (const out of [renderSpecReaderSkill(LEAK_CTX), renderRefactorSkill(LEAK_CTX)]) {
      expect(out).not.toContain('c4s mark-brief-implemented');
      expect(out).not.toContain('c4s get-brief');
    }
    // any subset of the set renders on its own, and only what was chosen
    // (2.1.121: the full set of four needs `codebase` in the context)
    const slugs = [...ALL_SKILL_SLUGS];
    for (let mask = 1; mask < 1 << slugs.length; mask++) {
      const pick = slugs.filter((_, i) => mask & (1 << i));
      const files = buildExternalSkillsBundle({ ...LEAK_CTX, codebase: 'code-p3m' }, pick);
      expect(files.size, pick.join(',')).toBe(pick.length);
    }
  });

  it('[ac:ac-wyrenderowany-blok-stale-address-odsy] the rendered "Stale address" block sends the user to Settings → External Skills, in every skill of the set', () => {
    const block = staleAddressBlock(LEAK_CTX);
    expect(block).toContain('(Settings → External Skills, or `c4s install-skills`)');
    expect(block).not.toContain('External Integrations');
    for (const [name, render] of Object.entries(RENDERERS)) {
      const ctx = leakCtxFor(name);
      const out = render(ctx);
      expect(out, name).toContain(staleAddressBlock(ctx));
      expect(staleAddressBlock(ctx), name).toContain('(Settings → External Skills, or `c4s install-skills`)');
      expect(out, name).not.toContain('External Integrations');
    }
  });
});

// ---------------------------------------------------------------------------
// 2.1.121 (M22 `m22dread`, `pky5t1o1`, `jegk03ql`, `s5l2ulpz`) — the reader
// teaches the release delta and the patch pinned to a release; the workflow
// implementer takes every brief and knows two projects.
// ---------------------------------------------------------------------------

describe('c4s-spec-reader: release delta and deviation report (2.1.121)', () => {
  it('[section:cmn5o5jb] "Reading a release delta" is the page text verbatim', () => {
    expectSectionVerbatim('cmn5o5jb');
  });

  it('[ac:ac-tresc-c4s-spec-reader-mowi-ze-zmienio] the c4s-spec-reader text says a changed entity arrives as changed lines with `path`, and full states come with --entity-view full', () => {
    const identity = skillIdentity(LEAK_CTX);
    for (const ctx of [LEAK_CTX, { ...LEAK_CTX, capabilities: new Set(['pages']) }]) {
      const out = renderSpecReaderSkill(ctx);
      expect(out).toContain("A changed entity (`op: 'update'`) arrives as its changed lines, not as two full states: `hunks`, each with a `path`");
      expect(out).toContain(`c4s release-diff --from <a> --to <b> --entity-types <type> --slugs <slug> --entity-view full ${identity}`);
    }
  });

  it('[section:8y6vz1o7] "Reporting a deviation" is the page text verbatim', () => {
    expectSectionVerbatim('8y6vz1o7');
  });

  it('[ac:ac-tresc-c4s-spec-reader-opisuje-c4s-rel] the c4s-spec-reader text describes c4s release-diff and c4s create-patch --release — with and without `entities`', () => {
    const identity = skillIdentity(LEAK_CTX);
    const withoutEntities: ExternalSkillContext = { ...LEAK_CTX, capabilities: new Set(['pages']) };
    for (const ctx of [LEAK_CTX, withoutEntities]) {
      const out = renderSpecReaderSkill(ctx);
      expect(out).toContain('## Reading a release delta');
      expect(out).toContain(`c4s release-list ${identity}`);
      expect(out).toContain(`c4s release-diff --from <a> --to <b> --summary-only ${identity}`);
      expect(out).toContain('| `c4s release-list` / `c4s release-diff` | `release_list` / `release_diff`');
      expect(out).toContain('## Reporting a deviation');
      expect(out).toMatch(/\| c4s create-patch \\\n  --release <release-you-read> --desc "<short-desc>" --kind drift \\\n  /);
      expect(out).toContain('**Never write the specification\'s files**');
    }
    // the delta and the deviation report come after Discovery, before the spec agent
    const out = renderSpecReaderSkill(withoutEntities);
    const order = ['## Discovery', '## Reading a release delta', '## Reporting a deviation', '## Asking the spec agent'].map((h) =>
      out.indexOf(h),
    );
    expect(order.every((i, k) => i > -1 && (k === 0 || i > order[k - 1]!))).toBe(true);
  });

  it('[ac:ac-c4s-create-patch-w-tresci-skilli-zewn] `c4s create-patch` in the reader, brief-implementer and workflow-implementer texts carries `--release`, never `--brief`', () => {
    for (const out of [
      renderSpecReaderSkill(LEAK_CTX),
      renderBriefImplementerSkill(leakCtxFor('c4s-brief-implementer')),
      renderWorkflowImplementerSkill(leakCtxFor('c4s-workflow-implementer')),
    ]) {
      const lines = out.split('\n');
      // the command itself (piped body), not a prose or frontmatter mention of it
      const at = lines.findIndex((l) => l.includes('| c4s create-patch'));
      expect(at).toBeGreaterThan(-1);
      // the continuation lines of the command carry --release and the specification's identity
      const command = lines.slice(at, at + 3).join('\n');
      expect(command).toContain('--release <release-you-read>');
      expect(command).toContain(skillIdentity(LEAK_CTX));
      expect(command).not.toContain('--brief');
      expect(out).not.toMatch(/create-patch[^\n]*--brief/);
    }
  });
});

describe('c4s-workflow-implementer: every brief, two projects (2.1.121)', () => {
  const ctx: ExternalSkillContext = { ...LEAK_CTX, codebase: LEAK_CODEBASE };
  const out = renderWorkflowImplementerSkill(ctx);

  it('[ac:ac-c4s-workflow-implementer-nie-odmawia] does not refuse a brief because of its kind — no entry condition, no STOP handing a brief to c4s-brief-implementer', () => {
    expect(out).toContain('this skill accepts every brief');
    expect(out).toContain('Which of the two to use is the user\'s choice.');
    expect(out).not.toMatch(/Entry condition/i);
    expect(out).not.toContain('# Workflow brief:');
    expect(out).not.toContain('# Initial workflow brief:');
    expect(out).not.toMatch(/not a workflow brief/);
    expect(out).not.toMatch(/STOP\*\* and tell the user to implement it with/);
  });

  it('[section:pky5t1o1] [section:s5l2ulpz] brief commands carry --project <codebase>, specification commands --project <id>', () => {
    const code = codebaseIdentity(ctx);
    const spec = skillIdentity(ctx);
    expect(out).toContain(`c4s list-briefs --status pending --limit 10 ${code}`);
    expect(out).toContain(`c4s get-brief <brief-path> ${code}`);
    expect(out).toContain(`c4s mark-brief-implemented <brief-path> ${code}`);
    expect(out).toContain(`c4s agent "<question>" --brief <brief-path> ${code}`);
    expect(out).not.toContain('--ct brief');
    expect(out).toContain(`c4s release-diff --from <from-release> --to <to-release> --summary-only ${spec}`);
    expect(out).toContain(`c4s ask "<question>" ${spec}`);
    for (const line of out.split('\n')) {
      if (/^c4s (list-briefs|get-brief|mark-brief-implemented) /.test(line)) expect(line, line).toContain(code);
      if (/^c4s (release-diff|ask) /.test(line)) expect(line, line).toContain(spec);
    }
    // the specification is read in the brief's releases, never in its current state
    expect(out).toContain('in those releases, never in its current state');
    expect(out).not.toContain('Do not read the main specification');
  });

  it('[section:pky5t1o1] is rendered only with `codebase` — without it there is no codebase identity to bake in', () => {
    expect(() => renderWorkflowImplementerSkill(LEAK_CTX)).toThrow(/no `codebase`/);
  });
});

// ---------------------------------------------------------------------------
// 2.1.121 (M22 `m22dimpl`, `2a8tgd5w`, `s5l2ulpz`, `8tvwx2ry`) — the brief
// implementer reads the specification in the brief's releases and knows two
// projects; the refactor's Path 2 writes a brief with no origin in the
// codebase project, and `both` runs Path 1 only.
// ---------------------------------------------------------------------------

describe('c4s-brief-implementer: the brief\'s releases, two projects (2.1.121)', () => {
  const ctx: ExternalSkillContext = { ...LEAK_CTX, codebase: LEAK_CODEBASE };
  const out = renderBriefImplementerSkill(ctx);
  const code = codebaseIdentity(ctx);
  const spec = skillIdentity(ctx);

  it('[ac:ac-komendy-briefow-w-tresci-c4s-brief-im] brief commands carry --project <codebase>, c4s create-patch and c4s release-diff carry --project <id>', () => {
    expect(out).toContain(`c4s list-briefs --status pending --limit 10 ${code}`);
    expect(out).toContain(`c4s get-brief <brief-path> ${code}`);
    expect(out).toContain(`c4s mark-brief-implemented <brief-path> ${code}`);
    expect(out).toContain(`c4s release-diff --from <from-release> --to <to-release> --summary-only ${spec}`);
    expect(out).toContain(`c4s release-diff --from <from-release> --to <to-release> --paths <page> ${spec}`);
    const lines = out.split('\n');
    for (const line of lines) {
      if (/^c4s (list-briefs|get-brief|mark-brief-implemented|agent) /.test(line)) {
        expect(line, line).toContain(code);
        expect(line, line).not.toContain(spec);
      }
      if (/^c4s (release-diff|ask) /.test(line)) {
        expect(line, line).toContain(spec);
        expect(line, line).not.toContain(code);
      }
    }
    // create-patch: its continuation lines carry the specification's identity
    const at = lines.findIndex((l) => l.includes('| c4s create-patch'));
    const command = lines.slice(at, at + 3).join('\n');
    expect(command).toContain('--release <release-you-read>');
    expect(command).toContain(spec);
    expect(command).not.toContain(code);
    // the frontmatter names both reaches
    const desc = out.match(/^description:.*$/m)?.[0] ?? '';
    expect(desc).toContain('c4s release-diff');
    expect(desc).toContain('against the specification release you read');
  });

  it('[ac:ac-body-c4s-brief-implementer-skill-md-za-2] an unclear brief goes to `c4s agent --brief <brief-path>` in the codebase project (preferred) or to `c4s ask` in the specification', () => {
    expect(out).toContain(`c4s agent "Brief nie precyzuje X — czy chodzi o A czy B?" --brief <brief-path> ${code}`);
    expect(out).not.toContain('--ct brief');
    expect(out).toContain(`c4s ask "Jak dziala Y w aktualnej specce?" ${spec}`);
    expect(out).toContain(`--thread <threadId> ${code}`);
    expect(out).toContain('Preferred — a thread in the code project with THIS brief attached as its context');
    expect(out).not.toContain('a `brief` thread');
    // fallback to a patch when the agent cannot answer
    expect(out).toMatch(/proceed with your best judgement and file a patch afterwards \(step 4\)/);
  });

  it('[section:qv83eat4] [section:kfzc9s5p] the specification is read in the brief\'s releases — the "do not read the specification" rule, the self-contained brief and the workflow-brief exception are gone', () => {
    expect(out).toContain('**The brief points at the specification.**');
    expect(out).toContain('### 2. Read the brief and its releases');
    expect(out).toContain('Read the specification as of those releases, never its current state.');
    // 2.1.193: a changed entity arrives as hunks; its full states come from the delta, not get-entities
    expect(out).toContain('A changed entity arrives as changed lines (`hunks`, each with a `path` to the field it starts in), not as two full states.');
    expect(out).toContain('add `--entity-types <type> --slugs <slug> --entity-view full` — not `get-entities`, which reads the current state.');
    expect(out).not.toContain('Do not read the main specification');
    expect(out).not.toContain('**The brief is self-contained.**');
    expect(out).not.toMatch(/self-contained markdown file/);
    expect(out).not.toContain('# Workflow brief:');
    expect(out).not.toContain('c4s-workflow-implementer');
    // both projects are named, the workspace is not
    expect(out).toContain(`(project \`${LEAK_CODEBASE}\`)`);
    expect(out).toContain(`(\`${LEAK_CTX.id}\`)`);
    expect(out).not.toContain(LEAK_CTX.workspace);
    // the stale-address block names both projects
    expect(out).toContain(staleAddressBlock(ctx));
    expect(staleAddressBlock(ctx)).toContain(`the project \`${LEAK_CODEBASE}\` or the project \`${LEAK_CTX.id}\``);
  });

  it('[section:hl6f508m] [section:h68z15an] the patch is pinned to the release read, RELEASE_NOT_FOUND is not guessed around, and the hand-off groups patches under the release', () => {
    expect(out).toContain('pinned to the specification release you were reading when you found the problem');
    expect(out).toContain('A `RELEASE_NOT_FOUND` error means the release name is wrong');
    expect(out).toContain('grouped under the release you pinned them to');
    expect(out).not.toMatch(/create-patch[^\n]*--brief|--brief <brief-path> --desc/);
  });

  it('[section:m22dimpl] is rendered only with `codebase` — without it there is no codebase identity to bake in', () => {
    expect(() => renderBriefImplementerSkill(LEAK_CTX)).toThrow(/no `codebase`/);
  });
});

describe('c4s-refactor: Path 2 in the codebase project, `both` via Path 1 only (2.1.121)', () => {
  const ctx: ExternalSkillContext = { ...LEAK_CTX, codebase: LEAK_CODEBASE };
  const withCodebase = renderRefactorSkill(ctx);
  const without = renderRefactorSkill(LEAK_CTX);
  const code = codebaseIdentity(ctx);
  const spec = skillIdentity(ctx);

  it('[ac:ac-c4s-refactor-path-2-code-fix-zapisuje] Path 2 saves the brief with one `c4s create-brief --body-file` in the codebase project — no intermediate turn, no `c4s agent`, no release window', () => {
    const start = withCodebase.indexOf('### 6. Path 2');
    const end = withCodebase.indexOf('### 7.', start);
    const path2 = withCodebase.slice(start, end);
    expect(path2).toContain(`c4s create-brief --body-file /tmp/drift-<topic>.md ${code}`);
    const createBrief = withCodebase.split('\n').filter((l) => l.startsWith('c4s create-brief'));
    expect(createBrief).toHaveLength(1);
    expect(createBrief[0]).not.toContain(spec);
    expect(createBrief[0]).not.toMatch(/--(from|to|spec|roots)\b/);
    expect(path2).toContain('a brief with no specification\norigin');
    expect(path2).toContain('Do not pass `--spec`');
    // no command line starts an agent turn
    expect(withCodebase.split('\n').some((l) => l.startsWith('c4s agent'))).toBe(false);
    // the brief against the current state is gone
    expect(withCodebase).not.toContain('against the current state');
    expect(withCodebase).not.toContain('release_diff');
    expect(withCodebase).not.toContain('no releases at\n  all');
    // reads and `create-plan` stay in the specification
    for (const line of withCodebase.split('\n')) {
      if (/^c4s (catalog|list-tags|list-entities|single_element|resolve|create-plan) /.test(line)) expect(line, line).toContain(spec);
    }
    expect(withCodebase).toContain(`(\`${code}\`) for\n\`c4s list-briefs\` and \`c4s create-brief\``);
    expect(withCodebase).toMatch(/^description: [^\n]*a code change to a brief in the code project/m);
    expect(withCodebase).toContain(staleAddressBlock(ctx));
  });

  it('[ac:ac-rozbieznosc-both-w-c4s-refactor-uruch] a `spec-fix` where the code is wrong too runs Path 1 only and the report sends the code brief to the release with the spec change — with and without `codebase`', () => {
    for (const out of [withCodebase, without]) {
      expect(out).toContain('This includes a divergence where spec and code are each partly wrong: run\n  **Path 1 only**, for the spec side, and do not route the code side now.');
      expect(out).toContain('from the release that carries the spec change\n  ("Generate brief" in the code project)');
      expect(out).toMatch(/- for each \*\*spec-fix\*\*: the `planPath` printed by `c4s create-plan` \(Path 1\);\n  when the code is wrong too, a note that/);
      expect(out).not.toContain('run both paths');
      expect(out).not.toContain('Path 2 for the code side');
    }
    expect(withCodebase).toContain('a\n**spec-fix**, even one where the code is wrong too, never reaches it');
    expect(withCodebase).toContain('- **A spec-fix routes the spec side only.**');
  });

  it('[ac:ac-body-c4s-refactor-klasyfikuje-drift-w] classifies drift in three buckets — spec-fix / code-fix / in-sync, no `both` — and `in-sync` reports "in sync" and stops', () => {
    for (const out of [withCodebase, without]) {
      expect(out).toContain('exactly one of three buckets');
      expect(out).toContain('- **spec-fix** —');
      expect(out).toContain('- **code-fix** —');
      expect(out).toContain('- **in-sync** — spec and code agree → report "in sync" and **STOP**.');
      expect(out).toContain('(spec-fix / code-fix / in-sync)');
      expect(out).not.toMatch(/- \*\*both\*\* —/);
      expect(out).not.toMatch(/- \*\*none\*\* —/);
      expect(out).not.toContain('`both`');
      expect(out).not.toContain('both / none');
    }
  });

  describe('Path 2 step 0 — the change already on its way', () => {
    const path2 = withCodebase.slice(withCodebase.indexOf('### 6. Path 2'), withCodebase.indexOf('### 7.'));
    const step0 = path2.slice(path2.indexOf('**Step 0'), path2.indexOf('**Step 1'));
    const report = withCodebase.slice(withCodebase.indexOf('### 7. Report + STOP'));

    it('[ac:ac-c4s-refactor-przy-code-fix-ktorego-mi] checks the `origin` window of every pending brief of this specification before `c4s create-brief`, and a hit writes no brief', () => {
      expect(path2.indexOf('**Step 0')).toBeGreaterThan(-1);
      expect(path2.indexOf('**Step 0')).toBeLessThan(path2.indexOf('c4s create-brief --body-file'));
      expect(step0).toContain(`  c4s list-briefs --status pending ${code}`);
      expect(step0).toContain(`whose \`origin.spec\` is \`${LEAK_CTX.id}\``);
      expect(step0).toContain(`  c4s release-diff --from <origin.from> --to <origin.to> --summary-only --paths <page> ${spec}`);
      expect(step0).toContain('A hit → do **not** write a brief: the report names that brief\'s path');
      expect(step0).toContain('No hit → continue with step 1.');
    });

    it('[ac:ac-c4s-refactor-przy-code-fix-ktorego-mi-2] checks the tail from the newest `origin.to` to `current`, ordered by `c4s release-list`, and a hit writes no brief', () => {
      expect(step0).toContain(`c4s release-list ${spec}`);
      expect(step0).toContain(`  c4s release-diff --from <newest-origin-to> --to current --summary-only --entity-types <type> --slugs <slug> ${spec}`);
      expect(step0).toContain('the\n  tail covers unreleased changes too');
      expect(step0).toMatch(/- \*\*The tail\.\*\*[\s\S]*A hit → do \*\*not\*\* write a brief/);
    });

    it('[ac:ac-raport-c4s-refactor-przy-code-fix-tra] the report of a code-fix hitting a pending brief\'s window names that brief\'s path', () => {
      expect(report).toContain('the path of the pending brief that carries it');
    });

    it('[ac:ac-raport-c4s-refactor-przy-code-fix-tra-2] the report of a code-fix hitting the tail advises releasing the change and running "Generate brief"', () => {
      expect(step0).toContain('advises releasing it, if it is not released yet, and running\n  "Generate brief" in the code project');
      expect(report).toContain('or the advice to release the change and run "Generate brief"');
    });

    it('[ac:ac-raport-c4s-refactor-przy-code-fix-w-p] with no brief of this specification carrying `origin`, the report says the tail could not be checked', () => {
      expect(step0).toContain('the tail cannot be checked: say so in the report');
      expect(report).toContain('when the tail could not be checked');
    });

    it('[section:8tvwx2ry] without `entities` the tail is narrowed by page; without `codebase` there is no step 0', () => {
      const noEntities = renderRefactorSkill({ ...ctx, capabilities: new Set(['pages', 'multi-root']) });
      expect(noEntities).toContain(`c4s release-diff --from <newest-origin-to> --to current --summary-only --paths <page> ${spec}`);
      expect(noEntities).not.toContain('--slugs');
      expect(without).not.toContain('list-briefs');
      expect(without).not.toContain('Step 0');
    });
  });

  it('[ac:ac-c4s-refactor-path-1-spec-fix-routuje] Path 1 saves the plan the skill writes with `c4s create-plan` in the specification project, the report gives its `planPath`, and `c4s ask` is no route for a spec-fix', () => {
    for (const out of [withCodebase, without]) {
      const path1 = out.slice(out.indexOf('### 5. Path 1 — spec → plan (`c4s create-plan`)'), out.indexOf('### 6.'));
      expect(path1.length).toBeGreaterThan(0);
      const createPlan = out.split('\n').filter((l) => l.startsWith('c4s create-plan'));
      expect(createPlan).toEqual([`c4s create-plan --title "Spec drift: <topic>" --body-file /tmp/spec-drift-<topic>.md ${spec}`]);
      expect(createPlan[0]).not.toContain(LEAK_CODEBASE);
      expect(path1).toContain('**you write the plan**');
      expect(path1).toContain('it starts no turn and changes no page or\nentity');
      expect(path1).toContain('The command prints `planPath`. **Record it.**');
      expect(path1).toContain('this skill does **not** apply it');
      // `c4s ask` is no route: no command line, no `--thread` continuation, no threadId
      expect(out.split('\n').some((l) => /^\s*c4s ask\b/.test(l))).toBe(false);
      expect(out).not.toContain('--thread');
      expect(out).not.toContain('threadId');
      expect(out).not.toMatch(/^description: [^\n]*c4s ask/m);
      expect(out).toMatch(/^description: [^\n]*a spec update to a plan in the spec project/m);
      const report = out.slice(out.indexOf('Report + STOP'));
      expect(report).toContain('the `planPath` printed by `c4s create-plan` (Path 1)');
      expect(out).toContain('- **Path 1 writes a plan, nothing else.**');
    }
    expect(withCodebase).toContain('(a\nplan it writes itself in the spec project, or a brief it writes itself in this\ncode project)');
    expect(withCodebase).toContain(`for reading the spec, \`c4s create-plan\`, \`c4s release-list\``);
    expect(withCodebase).toContain(`every spec read, \`c4s create-plan\`, \`c4s release-list\` and \`c4s release-diff\``);
  });

  it('[section:8tvwx2ry] without `codebase` the text has no Path 2 and no `c4s create-brief`, whatever the source project\'s capabilities', () => {
    expect(without).not.toContain('create-brief');
    expect(without).not.toContain('Path 2');
    expect(without).not.toContain(`--project '${LEAK_CODEBASE}'`);
    expect(without).toMatch(/^description: [^\n]*to a report a human acts on/m);
    // a `briefs` capability of the SOURCE no longer turns Path 2 on
    const sourceWithBriefs = renderRefactorSkill({ ...LEAK_CTX, capabilities: new Set([...LEAK_CTX.capabilities, 'briefs']) });
    expect(sourceWithBriefs).not.toContain('create-brief');
  });
});
