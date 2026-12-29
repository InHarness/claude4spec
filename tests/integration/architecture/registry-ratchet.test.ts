/**
 * The registry ratchet's scanner, tested on in-memory examples (criterion 11):
 * a forbidden literal is found, a comment is skipped, an ordinary word is
 * skipped, a skill root path is skipped. Sources are strings here; only the
 * corpus check reads `src/`.
 */

import { describe, expect, it } from 'vitest';
import {
  aggregateHits,
  assertFilesExist,
  assertRatchet,
  describeOperand,
  foundKey,
  matchComparisons,
  matchLiteralUnions,
  matchQuotedLiterals,
  matchRouteSegments,
  matchServerNames,
  productionFiles,
  ratchetProblems,
  stripComments,
  type Found,
  type Hit,
  type RatchetEntry,
} from './registry-ratchet.js';

// Example name sets of the shape the ratchet tests use.
const SOURCE_NAMES = ['host', 'plugin', 'project-exposed', 'writing-style', 'host-skill'];
const AMBIGUOUS = ['host', 'plugin'];
const SERVER_NAMES = ['skill-tools', 'spec-skill-tools'];
const ROUTE_SEGMENTS = ['skills', 'spec-skills'];

const src = (...lines: string[]): string => lines.join('\n');
const skillSurfaces = (source: string): Hit[] => [
  ...matchServerNames(source, SERVER_NAMES),
  ...matchRouteSegments(source, ROUTE_SEGMENTS),
];

describe('registry-ratchet: forbidden literal is found', () => {
  it('a comparison with a source name is one hit', () => {
    expect(matchComparisons("if (x.source === 'project-exposed') {}", SOURCE_NAMES)).toEqual([
      { line: 1, literal: 'project-exposed' },
    ]);
  });

  it('every comparison and call form counts', () => {
    const source = src(
      "if (a !== 'host-skill') {}",
      "if ('writing-style' === b.source) {}",
      'if ("project-exposed" !== c) {}',
      "if (known.has('host-skill')) {}",
      "if (list?.includes('writing-style')) {}",
    );
    expect(matchComparisons(source, SOURCE_NAMES)).toEqual([
      { line: 1, literal: 'host-skill' },
      { line: 2, literal: 'writing-style' },
      { line: 3, literal: 'project-exposed' },
      { line: 4, literal: 'host-skill' },
      { line: 5, literal: 'writing-style' },
    ]);
  });

  it('a route with a skill first segment is one hit', () => {
    expect(matchRouteSegments("router.use('/skills', r);", ROUTE_SEGMENTS)).toEqual([{ line: 1, literal: '/skills' }]);
  });

  it('route forms: /api/, a following /, ? and ${', () => {
    const source = src(
      "fetch('/api/skills/list');",
      'fetch(`/spec-skills/${id}`);',
      "fetch('/skills?x=1');",
      'fetch(`/api/skills${suffix}`);',
    );
    expect(matchRouteSegments(source, ROUTE_SEGMENTS)).toEqual([
      { line: 1, literal: '/api/skills' },
      { line: 2, literal: '/spec-skills' },
      { line: 3, literal: '/skills' },
      { line: 4, literal: '/api/skills' },
    ]);
  });

  it('a server name counts as a whole literal or a separated segment', () => {
    const source = src(
      "const a = 'skill-tools';",
      "const b = 'mcp__skill-tools__list_skills';",
      'const c = `mcp__skill-tools__${tool}`;',
      "const d = 'spec-skill-tools';",
    );
    expect(matchServerNames(source, SERVER_NAMES)).toEqual([
      { line: 1, literal: 'skill-tools' },
      { line: 2, literal: 'skill-tools' },
      { line: 3, literal: 'skill-tools' },
      { line: 4, literal: 'spec-skill-tools' },
    ]);
  });

  it('skill-tools inside spec-skill-tools does not count', () => {
    expect(matchServerNames("const d = 'spec-skill-tools';", ['skill-tools'])).toEqual([]);
  });

  it('a quoted literal matcher sees single, double and whole template quotes', () => {
    const source = src("const a = 'host-skill';", 'const b = "host-skill";', 'const c = `host-skill`;', 'const d = `host-skill${x}`;');
    expect(matchQuotedLiterals(source, ['host-skill'])).toEqual([
      { line: 1, literal: 'host-skill' },
      { line: 2, literal: 'host-skill' },
      { line: 3, literal: 'host-skill' },
    ]);
  });

  it('a quoted name inside the prose of a longer literal counts, a bare word does not', () => {
    const source = src(
      'const body = `as <interaction_context type="codebase_chat"> and \'codebase_chat\'`;',
      "const s = 'see \"codebase_chat\" here';",
      'const t = `a codebase_chat turn`;',
      "const u = 'codebase_chat_x';",
    );
    expect(matchQuotedLiterals(source, ['codebase_chat'])).toEqual([
      { line: 1, literal: 'codebase_chat' },
      { line: 1, literal: 'codebase_chat' },
      { line: 2, literal: 'codebase_chat' },
    ]);
  });
});

describe('registry-ratchet: comments are skipped (criterion 2)', () => {
  const source = src(
    "// x === 'project-exposed'",
    "const a = 1; /* 'skill-tools' */",
    '/*',
    " * if (y.source === 'project-exposed') {}",
    " * 'skill-tools'",
    ' */',
    "const b = 2; // x.source === 'project-exposed' and 'skill-tools'",
    "if (z.source === 'project-exposed') {}",
    "if (w /* === 'host-skill' */ === 'writing-style') {}",
  );

  it('only code outside comments is matched, on its original line', () => {
    expect(matchComparisons(source, SOURCE_NAMES)).toEqual([
      { line: 8, literal: 'project-exposed' },
      { line: 9, literal: 'writing-style' },
    ]);
    expect(matchServerNames(source, SERVER_NAMES)).toEqual([]);
  });

  it('the stripper keeps line numbering and the code text', () => {
    const stripped = stripComments(source);
    const lines = stripped.split('\n');
    expect(stripped).toHaveLength(source.length);
    expect(lines).toHaveLength(9);
    expect(lines[0]?.trim()).toBe('');
    expect(lines[1]?.trim()).toBe('const a = 1;');
    expect(lines.slice(2, 6).every((l) => l.trim() === '')).toBe(true);
    expect(lines[6]?.trim()).toBe('const b = 2;');
    expect(lines[7]).toBe("if (z.source === 'project-exposed') {}");
    expect(lines[8]?.replace(/\s+/g, ' ')).toBe("if (w === 'writing-style') {}");
  });

  it("'http://host/skills' in a string is not damaged", () => {
    const source = src("const u = 'http://host/skills'; // trailing", 'const v = `http://x/${a}/y`; // trailing', "const g = '/* not a comment */';");
    const lines = stripComments(source).split('\n');
    expect(lines[0]?.trimEnd()).toBe("const u = 'http://host/skills';");
    expect(lines[1]?.trimEnd()).toBe('const v = `http://x/${a}/y`;');
    expect(lines[2]).toBe("const g = '/* not a comment */';");
    expect(skillSurfaces(source)).toEqual([]);
  });

  it('a regex literal with a quote does not open a string', () => {
    const source = src("const re = /'/g; // x === 'project-exposed'", "if (k === 'host-skill') {}");
    expect(matchComparisons(source, SOURCE_NAMES)).toEqual([{ line: 2, literal: 'host-skill' }]);
  });
});

describe('registry-ratchet: an ordinary word is skipped', () => {
  const source = src('const skills = 1;', "const scope = 'skills:read';", "const parts = ['skills', 'listing'];");

  it('a word, a scope and an array element are no hit', () => {
    expect(skillSurfaces(source)).toEqual([]);
    expect(matchComparisons(source, ['skills', 'listing'])).toEqual([]);
  });

  it("kind === 'workflow' is no hit under a T1-style operand narrowing", () => {
    const narrowed = { operand: (op: ReturnType<typeof describeOperand>) => op.last === 'projectType' || op.call === 'projectTypeOf' };
    const source = src(
      "if (thread.kind === 'workflow') {}",
      "if (project?.projectType! === 'workflow') {}",
      "if ('workflow' !== projectTypeOf(p)) {}",
    );
    expect(matchComparisons(source, ['workflow'], narrowed)).toEqual([
      { line: 2, literal: 'workflow' },
      { line: 3, literal: 'workflow' },
    ]);
  });

  it('describes an operand by its last identifier or its callee', () => {
    expect(describeOperand('a?.b!.source')).toEqual({ text: 'a.b.source', last: 'source', call: null });
    expect(describeOperand('getType(p, q)')).toEqual({ text: 'getType(p,q)', last: null, call: 'getType' });
  });

  it('a receiver narrowing applies to .has/.includes', () => {
    const source = src("include.includes('pages');", "PROJECT_TYPES.has('pages');");
    expect(matchComparisons(source, ['pages'], { receiver: (r) => r.last === 'PROJECT_TYPES' })).toEqual([
      { line: 2, literal: 'pages' },
    ]);
  });
});

describe('registry-ratchet: module specifiers are no T12 hit', () => {
  it('an import path is no server-name hit, with or without .js', () => {
    expect(matchServerNames("import { buildSkillToolsServer } from '../mcp/skill-tools';", ['skill-tools'])).toEqual([]);
    expect(matchServerNames("import { buildSkillToolsServer } from '../mcp/skill-tools.js';", ['skill-tools'])).toEqual([]);
    expect(matchServerNames("import type { X } from '../mcp/skill-tools.js';", ['skill-tools'])).toEqual([]);
  });

  it('export from, side-effect import, dynamic import and require are no hit', () => {
    const source = src(
      "export { x } from './skill-tools.js';",
      "export * from './skill-tools.js';",
      "import './skill-tools.js';",
      "const m = await import('../mcp/skill-tools.js');",
      "const n = require('../mcp/spec-skill-tools');",
      'import {',
      '  a,',
      "} from /* owner */ '../mcp/spec-skill-tools.js';",
    );
    expect(matchServerNames(source, SERVER_NAMES)).toEqual([]);
  });

  it("'mcp__skill-tools__load_skill_file' is still one hit", () => {
    expect(matchServerNames("const t = 'mcp__skill-tools__load_skill_file';", ['skill-tools'])).toEqual([
      { line: 1, literal: 'skill-tools' },
    ]);
  });

  it('only the specifier token is skipped: the server name beside the import still counts', () => {
    const source = src(
      "import { buildSkillToolsServer } from '../mcp/skill-tools.js';",
      "const server = createMcpServer({ name: 'skill-tools' });",
    );
    expect(matchServerNames(source, SERVER_NAMES)).toEqual([{ line: 2, literal: 'skill-tools' }]);
  });

  it('an absolute specifier is no route hit, a mount point still is', () => {
    expect(matchRouteSegments("import x from '/skills';", ROUTE_SEGMENTS)).toEqual([]);
    expect(matchRouteSegments("router.use('/skills', r);", ROUTE_SEGMENTS)).toEqual([{ line: 1, literal: '/skills' }]);
  });
});

describe('registry-ratchet: a skill root path and native Skill() are skipped', () => {
  it('root paths and Skill are no hit', () => {
    const source = src(
      "const root = '.claude4spec/skills/';",
      "const file = '.claude4spec/skills/reviewer/SKILL.md';",
      "const legacy = '.claude/skills';",
      "const page = '/pages/skills';",
      "Skill({ skill: 'reviewer' });",
      "const tool = 'Skill';",
    );
    expect(skillSurfaces(source)).toEqual([]);
  });
});

describe('registry-ratchet: closed unions and arrays', () => {
  it("'host' | 'plugin' is no hit, 'writing-style' | 'host-skill' is", () => {
    expect(matchLiteralUnions("type A = 'host' | 'plugin';", SOURCE_NAMES, AMBIGUOUS)).toEqual([]);
    expect(matchLiteralUnions("type B = 'writing-style' | 'host-skill';", SOURCE_NAMES, AMBIGUOUS)).toEqual([
      { line: 1, literal: 'writing-style | host-skill' },
    ]);
  });

  it('a multi-line union and an array count; a union with a foreign member does not', () => {
    const source = src(
      'type S =',
      "  | 'writing-style'",
      "  | 'host-skill';",
      "const all = ['project-exposed', 'host'];",
      "type T = 'writing-style' | 'other';",
      "const one = ['host-skill'];",
    );
    expect(matchLiteralUnions(source, SOURCE_NAMES, AMBIGUOUS)).toEqual([
      { line: 2, literal: 'writing-style | host-skill' },
      { line: 4, literal: 'project-exposed | host' },
    ]);
  });

  it('a union with a non-literal member before or after the literals is no hit', () => {
    const source = src(
      "type A = Foo | 'project-exposed' | 'host-skill';",
      "type B = 'writing-style' | 'host-skill' | string;",
      "type C = Bar[] | 'project-exposed' | 'host-skill' | Baz;",
      "type D = 'project-exposed' | 'host-skill' | `x${y}`;",
      "type E = | 'project-exposed' | 'host-skill';",
      "function f(x: 'project-exposed' | 'host-skill') {}",
    );
    expect(matchLiteralUnions(source, SOURCE_NAMES, AMBIGUOUS)).toEqual([
      { line: 5, literal: 'project-exposed | host-skill' },
      { line: 6, literal: 'project-exposed | host-skill' },
    ]);
  });
});

describe('registry-ratchet: case after switch', () => {
  const source = src(
    'switch (skill.source) {',
    "  case 'project-exposed':",
    '    break;',
    "  case 'host':",
    '}',
    'switch (thread.kind) {',
    "  case 'project-exposed':",
    '}',
  );

  it('a case is counted with the operand of the nearest preceding switch', () => {
    expect(matchComparisons(source, SOURCE_NAMES, { operand: (op) => op.last === 'source' })).toEqual([
      { line: 2, literal: 'project-exposed' },
      { line: 4, literal: 'host' },
    ]);
    expect(matchComparisons(source, SOURCE_NAMES)).toEqual([
      { line: 2, literal: 'project-exposed' },
      { line: 4, literal: 'host' },
      { line: 7, literal: 'project-exposed' },
    ]);
  });
});

describe('registry-ratchet: aggregation', () => {
  it('a line with two hits gives 2; the key is (file, literal)', () => {
    const source = src("if (a === 'host-skill' || b === 'host-skill') {}", "if (c === 'host-skill' && d === 'writing-style') {}");
    const found = aggregateHits('src/x.ts', matchComparisons(source, SOURCE_NAMES));
    expect(found.get(foundKey('src/x.ts', 'host-skill'))).toEqual({
      file: 'src/x.ts',
      literal: 'host-skill',
      count: 3,
      lines: [1, 1, 2],
    });
    expect(found.get(foundKey('src/x.ts', 'writing-style'))?.count).toBe(1);
    expect(found.size).toBe(2);
  });
});

describe('registry-ratchet: assertRatchet (criteria 6–9)', () => {
  const FILE = 'src/x.ts';
  const found = (literal: string, lines: number[], file = FILE): Found => ({ file, literal, count: lines.length, lines });
  const known = (literal: string, count: number, file = FILE): RatchetEntry => ({
    file,
    literal,
    count,
    kind: 'znane',
    reason: 'known violation, frozen until removed',
  });
  const red = (f: Found[], ledger: RatchetEntry[]): string => {
    let message = '';
    try {
      assertRatchet('example', f, ledger);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message, 'assertRatchet should fail').not.toBe('');
    return message;
  };

  it('a matching ledger is green', () => {
    expect(() => assertRatchet('example', [found('host-skill', [3, 7])], [known('host-skill', 2)])).not.toThrow();
    expect(() => assertRatchet('example', [], [])).not.toThrow();
  });

  it('a key outside the ledger is „nowe naruszenie”', () => {
    const message = red([found('host-skill', [3, 7])], []);
    expect(message).toContain('nowe naruszenie');
    expect(message).toContain("src/x.ts 'host-skill'");
    expect(message).toContain('znaleziono 2, oczekiwano 0');
    expect(message).toContain('linie 3, 7');
  });

  it('a count above the ledger is „nowe naruszenie”', () => {
    const message = red([found('host-skill', [3, 7, 9])], [known('host-skill', 2)]);
    expect(message).toContain('nowe naruszenie');
    expect(message).toContain('znaleziono 3, oczekiwano 2');
    expect(message).toContain('linie 3, 7, 9');
    expect(message).not.toContain('zmniejsz liczbę');
    expect(message).not.toContain('usuń z listy');
  });

  it('a count below the ledger but above 0 is „zmniejsz liczbę”', () => {
    const message = red([found('host-skill', [7])], [known('host-skill', 2)]);
    expect(message).toContain('zmniejsz liczbę');
    expect(message).toContain("src/x.ts 'host-skill'");
    expect(message).toContain('znaleziono 1, oczekiwano 2');
    expect(message).toContain('linie 7');
    expect(message).not.toContain('nowe naruszenie');
    expect(message).not.toContain('usuń z listy');
  });

  it('a count of 0 for a ledger entry is „usuń z listy”', () => {
    const message = red([], [known('host-skill', 2)]);
    expect(message).toContain('usuń z listy');
    expect(message).toContain("src/x.ts 'host-skill'");
    expect(message).toContain('znaleziono 0, oczekiwano 2');
    expect(message).not.toContain('nowe naruszenie');
    expect(message).not.toContain('zmniejsz liczbę');
  });

  it('a dozwolone entry without an anchor or with a malformed one is red with „dozwolone bez kotwicy”', () => {
    const f = [found('writing-style', [12])];
    const base: RatchetEntry = { file: FILE, literal: 'writing-style', count: 1, kind: 'dozwolone', reason: 'allowed by the architect' };
    expect(red(f, [base])).toContain('dozwolone bez kotwicy');
    for (const anchor of ['', 'r8sajsmk', 'app-spec#', '#r8sajsmk', 'App-Spec#r8sajsmk', 'app-spec#r8-sajsmk', 'app spec#r8sajsmk']) {
      expect(red(f, [{ ...base, anchor }]), anchor).toContain('dozwolone bez kotwicy');
    }
  });

  it("a dozwolone entry with anchor 'app-spec#r8sajsmk' is green", () => {
    const entry: RatchetEntry = {
      file: FILE,
      literal: 'writing-style',
      count: 1,
      kind: 'dozwolone',
      reason: 'allowed by the architect',
      anchor: 'app-spec#r8sajsmk',
    };
    expect(() => assertRatchet('example', [found('writing-style', [12])], [entry])).not.toThrow();
  });

  it('an empty reason is red', () => {
    expect(red([found('host-skill', [1])], [{ ...known('host-skill', 1), reason: '' }])).toContain('pusty reason');
    expect(red([found('host-skill', [1])], [{ ...known('host-skill', 1), reason: '   ' }])).toContain('pusty reason');
  });

  it('a duplicated ledger key is red', () => {
    const message = red([found('host-skill', [1])], [known('host-skill', 1), known('host-skill', 1)]);
    expect(message).toContain('zduplikowany klucz');
    expect(message).toContain("src/x.ts 'host-skill'");
  });

  it('every discrepancy is gathered in one assertion', () => {
    const f = [found('host-skill', [1, 2]), found('writing-style', [4]), found('project-exposed', [5], 'src/y.ts')];
    const ledger = [known('host-skill', 1), known('writing-style', 3), known('host', 1)];
    expect(ratchetProblems(f, ledger)).toHaveLength(4);
    const message = red(f, ledger);
    for (const phrase of ['nowe naruszenie', 'zmniejsz liczbę', 'usuń z listy', "src/y.ts 'project-exposed'"]) {
      expect(message).toContain(phrase);
    }
  });

  it('a ledger entry has no line numbers (criterion 6)', () => {
    expect(Object.keys(known('host-skill', 1)).sort()).toEqual(['count', 'file', 'kind', 'literal', 'reason']);
  });
});

describe('registry-ratchet: explicit file sets exist', () => {
  it('a missing file of an explicit set is red', () => {
    const present = new Set(['src/a.ts', 'src/b.ts']);
    const exists = (file: string): boolean => present.has(file);
    expect(() => assertFilesExist('example', ['src/a.ts', 'src/b.ts'], exists)).not.toThrow();
    expect(() => assertFilesExist('example', ['src/a.ts', 'src/gone.ts'], exists)).toThrow(/src\/gone\.ts/);
  });
});

describe('registry-ratchet: corpus', () => {
  it('is production .ts/.tsx under src/, repo-relative, without tests, fixtures and snapshots', () => {
    const files = productionFiles();
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(file).toMatch(/^src\/.*\.tsx?$/);
      expect(file).not.toMatch(/\.test\.tsx?$/);
      expect(file).not.toMatch(/(^|\/)(__fixtures__|__snapshots__)\//);
    }
  });
});
