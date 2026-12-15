import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoizedRepoRootFor } from './project-context.js';
import { gitToplevelSync } from './project-repo.js';

/**
 * 2.1.177 (M66 `wkck84tf`, criterion 5) — `WorkflowStartProject.repoRootFor` of a
 * project context resolves the toplevel at most once per repository kind
 * (`spec` / `code`) per context, keeps only a non-null toplevel, and gives the
 * same value as an unremembered `gitToplevelSync` (the key of the loop lock).
 */

const RUN_FILES = 100;

function gitInit(dir: string): void {
  execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' });
}

describe('memoizedRepoRootFor (M66 wkck84tf)', () => {
  let tmp: string;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-root-memo-'));
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('resolves each kind at most once per context over 100 run files, with the unremembered value', () => {
    const specDir = path.join(tmp, 'spec');
    const codeDir = path.join(tmp, 'code');
    fs.mkdirSync(specDir);
    fs.mkdirSync(path.join(codeDir, 'src'), { recursive: true });
    gitInit(specDir);
    gitInit(codeDir);
    const expectedSpec = gitToplevelSync(specDir);
    const expectedCode = gitToplevelSync(path.join(codeDir, 'src'));
    expect(expectedSpec).not.toBeNull();
    expect(expectedCode).not.toBeNull();

    for (let context = 0; context < 2; context++) {
      const spy = vi.fn(gitToplevelSync);
      const repoRootFor = memoizedRepoRootFor(specDir, '../code/src', spy);
      for (let i = 0; i < RUN_FILES; i++) {
        expect(repoRootFor('spec')).toBe(expectedSpec);
        expect(repoRootFor('code')).toBe(expectedCode);
      }
      const dirsAsked = spy.mock.calls.map(([dir]) => dir);
      expect(dirsAsked.filter((d) => d === specDir)).toHaveLength(1);
      expect(dirsAsked.filter((d) => d === path.resolve(specDir, '../code/src'))).toHaveLength(1);
      expect(spy).toHaveBeenCalledTimes(2);
    }
  });

  it('gives null for code without a sources root and never asks git', () => {
    const spy = vi.fn(gitToplevelSync);
    const repoRootFor = memoizedRepoRootFor(tmp, null, spy);
    for (let i = 0; i < RUN_FILES; i++) expect(repoRootFor('code')).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it('does not remember null: after git init the root is given', () => {
    const dir = path.join(tmp, 'project');
    fs.mkdirSync(dir);
    // The temporary directory must lie outside any work tree for this check.
    if (gitToplevelSync(dir) !== null) return;
    const spy = vi.fn(gitToplevelSync);
    const repoRootFor = memoizedRepoRootFor(dir, null, spy);
    expect(repoRootFor('spec')).toBeNull();
    expect(repoRootFor('spec')).toBeNull();
    expect(spy).toHaveBeenCalledTimes(2);

    gitInit(dir);
    const root = repoRootFor('spec');
    expect(root).not.toBeNull();
    expect(root).toBe(gitToplevelSync(dir));
    expect(spy).toHaveBeenCalledTimes(3);
    for (let i = 0; i < RUN_FILES; i++) expect(repoRootFor('spec')).toBe(root);
    expect(spy).toHaveBeenCalledTimes(3);
  });
});
