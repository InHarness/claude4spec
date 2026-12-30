import { describe, expect, it } from 'vitest';
import { HUNK_WINDOW_CHARS, MAX_ANCHORS_PER_CALL } from './budget.js';
import { DiscoveryError } from './errors.js';
import {
  querySpelling,
  readText,
  textResponseChars,
  type TextReadContext,
  type TextVersionGuard,
} from './text-read.js';

/**
 * M39 `scvc574d` — the windowed text-read core on PLAIN text: no markdown, no
 * frontmatter, no sections. The core sees lines and characters only.
 */

const lines = (n: number, f: (i: number) => string = (i) => `line ${i} of plain text`): string =>
  Array.from({ length: n }, (_, i) => f(i + 1)).join('\n');

const ctx = (over: Partial<TextReadContext> = {}): TextReadContext => ({
  subject: "output 'run-1'",
  operation: 'get_command_output',
  ...over,
});

function refusal(fn: () => unknown): DiscoveryError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(DiscoveryError);
    return err as DiscoveryError;
  }
  throw new Error('expected a refusal');
}

describe('text-read core — content view', () => {
  it('reads the whole text as one window from the first line, with lines and chars and no hash', () => {
    const text = lines(5);
    const out = readText(text, {}, ctx());
    expect(out.header).toEqual({ lines: 5, chars: text.length });
    expect('hash' in out.header).toBe(false);
    expect(out.windows).toEqual([{ range: { start: 1, end: 5 }, content: text }]);
    expect(out.truncated).toBe(false);
    expect(out.truncationHint).toBeUndefined();
  });

  it('a consumer without a guard returns no hash even when the caller passes one', () => {
    const out = readText(lines(3), { hash: 'stale' }, ctx());
    expect(out.header.hash).toBeUndefined();
    expect(out.truncated).toBe(false);
  });

  it('merges overlapping and adjacent windows, in line order, 1-based and inclusive', () => {
    const text = lines(20);
    const out = readText(
      text,
      { range: [{ start: 10, end: 12 }, { start: 1, end: 3 }, { start: 4, end: 5 }, { start: 11, end: 15 }] },
      ctx(),
    );
    expect(out.windows!.map((w) => w.range)).toEqual([
      { start: 1, end: 5 },
      { start: 10, end: 15 },
    ]);
    expect(out.windows![0]!.content).toBe(lines(5));
    expect(out.windows![1]!.content.split('\n')[0]).toBe('line 10 of plain text');
  });

  it('clamps an end past the end of the text', () => {
    const out = readText(lines(4), { range: { start: 3, end: 99 } }, ctx());
    expect(out.windows).toEqual([{ range: { start: 3, end: 4 }, content: 'line 3 of plain text\nline 4 of plain text' }]);
  });
});

describe('text-read core — range refusals', () => {
  const text = lines(7);

  it('an invalid window is INVALID_ARGUMENT giving the line count', () => {
    const err = refusal(() => readText(text, { range: { start: 5, end: 2 } }, ctx()));
    expect(err.code).toBe('INVALID_ARGUMENT');
    expect(err.message).toContain('7 lines');
  });

  it('a start past the end is INVALID_ARGUMENT giving the line count', () => {
    const err = refusal(() => readText(text, { range: { start: 8, end: 9 } }, ctx()));
    expect(err.code).toBe('INVALID_ARGUMENT');
    expect(err.message).toContain('has 7 lines');
  });

  it('an empty or oversized list is INVALID_ARGUMENT giving the limit', () => {
    const empty = refusal(() => readText(text, { range: [] }, ctx()));
    expect(empty.message).toContain(String(MAX_ANCHORS_PER_CALL));
    const many = Array.from({ length: MAX_ANCHORS_PER_CALL + 1 }, () => ({ start: 1, end: 1 }));
    const over = refusal(() => readText(text, { range: many }, ctx()));
    expect(over.code).toBe('INVALID_ARGUMENT');
    expect(over.message).toContain(`1 to ${MAX_ANCHORS_PER_CALL}`);
  });

  it('an offset past the window\'s first line is INVALID_ARGUMENT', () => {
    const err = refusal(() => readText(text, { range: { start: 2, end: 3, offset: 500 } }, ctx()));
    expect(err.code).toBe('INVALID_ARGUMENT');
    expect(err.message).toContain('outside line 2');
  });

  it('the range narrows the hits view too', () => {
    const err = refusal(() => readText(text, { query: 'line', range: { start: 9, end: 9 } }, ctx()));
    expect(err.message).toContain('has 7 lines');
  });
});

describe('text-read core — hits view', () => {
  it('returns line hits with a fragment of HUNK_WINDOW_CHARS radius, narrowed by range', () => {
    const long = `${'a'.repeat(400)}NEEDLE${'b'.repeat(400)}`;
    const text = ['alpha', long, 'beta needle', 'gamma'].join('\n');
    const out = readText(text, { query: 'needle' }, ctx());
    expect(out.hits!.map((h) => h.line)).toEqual([2, 3]);
    expect(out.hits![0]!.fragment).toBe(`${'a'.repeat(HUNK_WINDOW_CHARS)}NEEDLE${'b'.repeat(HUNK_WINDOW_CHARS)}`);
    expect(out.windows).toBeUndefined();
    expect(out.truncated).toBe(false);
    const scoped = readText(text, { regex: 'needle$', range: { start: 3, end: 4 } }, ctx());
    expect(scoped.hits!.map((h) => h.line)).toEqual([3]);
  });

  it('pages the hit list with limit/offset and the hint carries the next offset', () => {
    const text = lines(10);
    const out = readText(text, { query: 'plain', limit: 3 }, ctx());
    expect(out.hits!.map((h) => h.line)).toEqual([1, 2, 3]);
    expect(out.truncated).toBe(true);
    expect(out.truncationHint).toContain('query: "plain", limit: 3, offset: 3');
    const next = readText(text, { query: 'plain', limit: 3, offset: 3 }, ctx());
    expect(next.hits![0]!.line).toBe(4);
  });

  it('cuts the hit list by the budget and resumes it by offset', () => {
    const text = lines(40);
    const budget = 600;
    const out = readText(text, { query: 'plain' }, ctx({ budgetChars: budget }));
    expect(textResponseChars(out)).toBeLessThanOrEqual(budget);
    expect(out.truncated).toBe(true);
    const kept = out.hits!.length;
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(40);
    expect(out.truncationHint).toContain(`offset: ${kept}`);
    expect(out.truncationHint).toContain('cut by the response budget');
  });

  it('refuses query together with regex, an empty pattern and a line-crossing regex', () => {
    expect(refusal(() => readText('x', { query: 'a', regex: 'b' }, ctx())).code).toBe('INVALID_ARGUMENT');
    expect(refusal(() => readText('x', { query: '  ' }, ctx())).code).toBe('INVALID_ARGUMENT');
    expect(refusal(() => readText('x', { regex: 'a\\nb' }, ctx())).code).toBe('INVALID_ARGUMENT');
  });
});

describe('text-read core — budget', () => {
  it('cuts the first window on a full line; later windows keep their range without content', () => {
    const text = lines(60);
    const budget = 700;
    const out = readText(
      text,
      { range: [{ start: 1, end: 30 }, { start: 40, end: 50 }] },
      ctx({ budgetChars: budget }),
    );
    expect(textResponseChars(out)).toBeLessThanOrEqual(budget);
    expect(out.truncated).toBe(true);
    const [first, second] = out.windows!;
    expect(first!.truncated).toBe(true);
    expect(first!.range).toEqual({ start: 1, end: 30 });
    const kept = first!.content.split('\n').length;
    expect(first!.content).toBe(lines(kept));
    expect(second).toEqual({ range: { start: 40, end: 50 }, content: '', truncated: true });
    expect(out.truncationHint).toContain(`{ start: ${kept + 1}, end: 30 }`);
    expect(out.truncationHint).toContain('{ start: 40, end: 50 }');
  });

  it('a line longer than the budget is read on through offset until its end', () => {
    const long = 'x'.repeat(1500);
    const text = ['short', long, 'tail'].join('\n');
    const budget = 500;
    let range: { start: number; end: number; offset?: number } = { start: 2, end: 2 };
    let read = '';
    for (let i = 0; i < 20; i++) {
      const out = readText(text, { range }, ctx({ budgetChars: budget }));
      expect(textResponseChars(out)).toBeLessThanOrEqual(budget);
      read += out.windows![0]!.content;
      if (!out.truncated) break;
      const m = /offset: (\d+)/.exec(out.truncationHint!);
      expect(m).not.toBeNull();
      range = { start: 2, end: 2, offset: Number(m![1]) };
    }
    expect(read).toBe(long);
  });

  it('the header is always whole and comes with truncated and a hint', () => {
    const out = readText(lines(200), {}, ctx({ budgetChars: 400 }));
    expect(out.header).toEqual({ lines: 200, chars: lines(200).length });
    expect(out.truncated).toBe(true);
    expect(typeof out.truncationHint).toBe('string');
  });
});

describe('text-read core — version guard', () => {
  const guard: TextVersionGuard = {
    hashOf: (t) => `h${t.length}`,
    changed: (given, current) => Object.assign(new Error(`hash ${given} != ${current}`), { code: 'CONTENT_CHANGED' }),
  };

  it('a guarded consumer carries hash in the header and accepts the matching hash', () => {
    const text = lines(3);
    const out = readText(text, { hash: `h${text.length}` }, ctx({ guard }));
    expect(out.header.hash).toBe(`h${text.length}`);
  });

  it('a mismatch is the consumer\'s refusal with the current hash', () => {
    const text = lines(3);
    let caught: unknown;
    try {
      readText(text, { hash: 'old' }, ctx({ guard }));
    } catch (err) {
      caught = err;
    }
    expect((caught as { code: string }).code).toBe('CONTENT_CHANGED');
    expect((caught as Error).message).toContain(`h${text.length}`);
  });
});

describe('text-read core — overlay hooks', () => {
  it('adds header fields, moves the default window and enriches hits', () => {
    const text = lines(6);
    const c: TextReadContext<{ executionId: string }, { tag: string }> = {
      subject: "output 'run-1'",
      operation: 'get_command_output',
      overlay: {
        header: { executionId: 'e1' },
        defaultWindowStart: 3,
        enrichHit: (line) => ({ tag: `L${line}` }),
      },
    };
    const out = readText(text, {}, c);
    expect(out.header).toEqual({ executionId: 'e1', lines: 6, chars: text.length });
    expect(out.windows![0]!.range).toEqual({ start: 3, end: 6 });
    const hits = readText(text, { query: 'line 2 ' }, c);
    expect(hits.hits).toEqual([{ line: 2, tag: 'L2', fragment: 'line 2 of plain text' }]);
  });

  it('places overlay items between the header and the windows of a cut content view', () => {
    const text = lines(80);
    const out = readText(
      text,
      {},
      ctx({
        budgetChars: 800,
        overlay: {
          contentItems: () => ({
            field: 'marks',
            total: 2,
            prefix: (keep) => ({ value: ['m1', 'm2'].slice(0, keep), ...(keep < 2 ? { readOn: 'more marks' } : {}) }),
          }),
        },
      }),
    );
    expect(Object.keys(out)).toEqual(['header', 'marks', 'windows', 'truncated', 'truncationHint']);
    expect(out.marks).toEqual(['m1', 'm2']);
  });

  it('spells hints in the consumer\'s channel', () => {
    const out = readText(lines(10), { query: 'plain', limit: 2 }, ctx({ spelling: querySpelling('?view=operation') }));
    expect(out.truncationHint).toContain('?view=operation&query=plain&limit=2&offset=2');
    const err = refusal(() =>
      readText(lines(3), { range: { start: 9, end: 9 } }, ctx({ spelling: querySpelling('?view=operation') })),
    );
    expect(err.hint).toContain('?view=operation&range=1-3');
  });
});
