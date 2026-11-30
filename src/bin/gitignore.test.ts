import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureGitignore } from './gitignore.js';

const BLOCK = '# claude4spec (auto-added)\n*.deprecated\n# /claude4spec (auto-added)\n';

describe('ensureGitignore — 2.1.111 additive block with *.deprecated only', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-gitignore-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const file = (): string => path.join(dir, '.gitignore');
  const read = (): string => fs.readFileSync(file(), 'utf8');

  it('[ac:ac-m28-blok-gitignore-tylko-deprecated] a fresh project gets a managed block holding only *.deprecated', () => {
    ensureGitignore(dir);
    expect(read()).toBe(BLOCK);
  });

  it('[ac:ac-bootstrap-tworzy-aktualizuje-gitignore] no root dir, no config.json, no db.sqlite*, no mcp.json, no plugins/', () => {
    ensureGitignore(dir);
    const content = read();
    for (const d of ['.claude4spec/plans', '.claude4spec/briefs', '.claude4spec/patches', '.claude4spec/releases', '.claude4spec/entities']) {
      expect(content).not.toContain(d);
    }
    expect(content).not.toContain('config.json');
    expect(content).not.toContain('db.sqlite');
    expect(content).not.toContain('mcp.json');
    expect(content).not.toContain('.claude4spec/plugins');
  });

  it('is idempotent — a second run does not rewrite the file (mtime no-op)', () => {
    ensureGitignore(dir);
    const first = read();
    fs.utimesSync(file(), new Date(0), new Date(0));
    ensureGitignore(dir);
    expect(read()).toBe(first);
    expect(fs.statSync(file()).mtimeMs).toBe(new Date(0).getTime());
  });

  it('appends the block at the end of an existing file, the author lines untouched above it', () => {
    fs.writeFileSync(file(), 'node_modules/\n*.log\n');
    ensureGitignore(dir);
    expect(read()).toBe(`node_modules/\n*.log\n\n${BLOCK}`);
  });

  it('appends after a last line without a trailing newline', () => {
    fs.writeFileSync(file(), 'dist/');
    ensureGitignore(dir);
    expect(read()).toBe(`dist/\n\n${BLOCK}`);
  });

  it('an existing *.deprecated line anywhere counts as covered — nothing is appended', () => {
    const text = 'node_modules/\n*.deprecated\ndist/\n';
    fs.writeFileSync(file(), text);
    ensureGitignore(dir);
    expect(read()).toBe(text);
  });

  it('[ac:ac-gdy-gitignore-ignoruje-caly-katalog-c] a broad ignore of the whole .claude4spec/ dir: *.deprecated is not appended', () => {
    fs.writeFileSync(file(), '.claude4spec/\n');
    ensureGitignore(dir);
    expect(read()).toBe('.claude4spec/\n');
  });

  it('[ac:ac-m28-aktywacja-nie-usuwa-linii-gitignore] a managed block of an older version keeps every line, root dirs included', () => {
    const legacy =
      'node_modules/\n\n# claude4spec (auto-added)\n.claude4spec/mcp.json\n.claude4spec/plans/\n.claude4spec/briefs/\n' +
      '.claude4spec/patches/\n.claude4spec/releases/\n*.deprecated\n# /claude4spec (auto-added)\n\ndist/\n';
    fs.writeFileSync(file(), legacy);
    ensureGitignore(dir);
    expect(read()).toBe(legacy);
  });

  it('[ac:ac-m28-aktywacja-nie-usuwa-linii-gitignore] a legacy block without *.deprecated is kept whole and the pattern is appended at the end', () => {
    const legacy = '# claude4spec (auto-added)\n.claude4spec/briefs/\n# /claude4spec (auto-added)\n\nmy-secret.env\n';
    fs.writeFileSync(file(), legacy);
    ensureGitignore(dir);
    const content = read();
    expect(content.startsWith(legacy)).toBe(true);
    expect(content).toBe(`${legacy}\n${BLOCK}`);
    for (const line of legacy.split('\n').filter((l) => l !== '')) expect(content).toContain(line);
  });
});
