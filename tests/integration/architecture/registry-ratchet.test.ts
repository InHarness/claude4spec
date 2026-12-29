/**
 * The registry ratchet's scanner, tested on in-memory examples (criterion 11):
 * a forbidden literal is found, a comment is skipped, an ordinary word is
 * skipped, a skill root path is skipped. Sources are strings here; only the
 * corpus check reads `src/`.
 */

import { describe, expect, it } from 'vitest';
import {
  aggregateHits,
  describeOperand,
  foundKey,
  matchComparisons,
  matchLiteralUnions,
  matchQuotedLiterals,
  matchRouteSegments,
  matchServerNames,
  productionFiles,
  stripComments,
  type Hit,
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
