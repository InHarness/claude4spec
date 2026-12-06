import { describe, it, expect } from 'vitest';
import { compareBriefsByGeneratedAt, compareNumericSegments, type BriefOrderItem } from './order.js';

function brief(path: string, generatedAt: string): BriefOrderItem {
  return { path, generatedAt };
}
function order(items: BriefOrderItem[]): string[] {
  return items
    .slice()
    .sort(compareBriefsByGeneratedAt)
    .map((i) => i.path);
}

describe('compareNumericSegments', () => {
  it('compares digit runs as numbers', () => {
    expect(compareNumericSegments('v0.10', 'v0.9')).toBeGreaterThan(0);
    expect(compareNumericSegments('0-2-108', '0-2-71')).toBeGreaterThan(0);
    expect(compareNumericSegments('0-2-71', '0-2-12')).toBeGreaterThan(0);
    expect(compareNumericSegments('0-2-12', '0-2-12')).toBe(0);
  });

  it('compares the rest as strings, a shorter prefix first', () => {
    expect(compareNumericSegments('a', 'b')).toBeLessThan(0);
    expect(compareNumericSegments('v1', 'v1.1')).toBeLessThan(0);
  });
});

describe('compareBriefsByGeneratedAt (M21 `0kz2u8g7`, 2.1.121)', () => {
  it('[ac:ac-remis-pozycji-generated-at-malejaco] orders by generated_at descending, whatever the file names say about releases', () => {
    const got = order([
      brief('v0-9-to-v0-10.md', '2026-01-01T00:00:00.000Z'),
      brief('brief-2026-03-01.md', '2026-03-01T00:00:00.000Z'),
      brief('v0-8-to-v0-9.md', '2026-02-01T00:00:00.000Z'),
    ]);
    expect(got).toEqual(['brief-2026-03-01.md', 'v0-8-to-v0-9.md', 'v0-9-to-v0-10.md']);
  });

  it('[ac:ac-remis-generated-at-path-numerycznie] breaks an equal generated_at by path descending in numeric segments, not lexically', () => {
    const at = '2026-01-01T00:00:00.000Z';
    const got = order([brief('0-2-12.md', at), brief('0-2-108.md', at), brief('0-2-71.md', at)]);
    expect(got).toEqual(['0-2-108.md', '0-2-71.md', '0-2-12.md']);
  });

  it('a brief without generated_at goes last', () => {
    const got = order([brief('none.md', ''), brief('dated.md', '2026-01-01T00:00:00.000Z')]);
    expect(got).toEqual(['dated.md', 'none.md']);
  });

  it('is a total order: a filter that removes rows never reorders the rest', () => {
    const items = [
      brief('a.md', '2026-01-03T00:00:00.000Z'),
      brief('b.md', '2026-01-02T00:00:00.000Z'),
      brief('c.md', '2026-01-02T00:00:00.000Z'),
      brief('d.md', '2026-01-01T00:00:00.000Z'),
    ];
    const full = order(items);
    const filtered = order(items.filter((i) => i.path !== 'b.md'));
    expect(filtered).toEqual(full.filter((p) => p !== 'b.md'));
  });
});
