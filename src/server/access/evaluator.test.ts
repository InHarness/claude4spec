import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readConfig, writeConfig, type AccessConfig } from '../config.js';
import type { CellMode } from '../../shared/project-types.js';
import type { OperationCell } from '../operations/operation-cells.js';
import { createAccessEvaluator, type AccessProjectBinding, type AccessTurnState } from './evaluator.js';

/**
 * 2.2.8 — criterion 2.7-09 (M77 `n9aokqj2`, `tz2eshcu`, `gbqgqnm6`, `v11xnvt3`):
 * after a pick cell is added to a target's allow, the same operation toward
 * that target works on the next call, with no new thread. A call reads the
 * relation from the project's current config each time; presence never reads
 * it, so the tool and its declarations stay the same.
 */

/** The source's type: skills of others `pick` (as in every host type). */
const OTHERS: Readonly<Record<string, CellMode>> = { 'skills:read': 'pick' };

/** A target-only operation: the source has no `skills`, it reads another project's. */
const CELLS: Readonly<Record<string, OperationCell>> = {
  read_other_skill: {
    przedmiot: 'skills',
    dzialanie: 'read',
    cele: [{ parametr: 'project', przedmiot: 'skills', dzialanie: 'read' }],
    towarzyszy: null,
  },
};

const TURN: AccessTurnState = { row: null, modifiers: null, cells: CELLS };
const OP = 'read_other_skill';
const ARGS = { project: 'spec-1' };

describe('[ac:2.7-09] a newly allowed pick cell works on the next call, without a new thread', () => {
  let dir: string;
  let project: AccessProjectBinding;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c4s-access-live-'));
    writeConfig(dir, { name: 'Code' });
    project = {
      projectId: 'code-1',
      cwd: dir,
      projectType: 'code',
      capabilities: new Set(['sources', 'projects', 'host']),
    };
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('[section:n9aokqj2] first call ACCESS_DENIED level 2; the allow written through the config write; the same evaluator passes; presence unchanged', () => {
    const evaluator = createAccessEvaluator(project, { others: OTHERS });
    const element = CELLS[OP]!.cele[0]!;
    const presenceBefore = {
      tool: evaluator.evaluatePresence(OP, TURN),
      param: evaluator.targetParamDeclared(OP, element, TURN),
    };
    expect(presenceBefore).toEqual({ tool: true, param: true });

    const first = evaluator.evaluateCall(OP, ARGS, TURN);
    expect(first.pass).toBe(false);
    if (!first.pass) {
      expect(first.level).toBe(2);
      expect(first.refusal.details).toMatchObject({ level: 2, cell: 'skills:read', target: 'spec-1' });
    }

    // The user's write path (`PATCH /api/config` → writeConfig): a merge patch of `access`.
    writeConfig(dir, { access: { 'spec-1': { allow: ['skills:read'] } } });
    expect(readConfig(dir).access).toMatchObject({ 'spec-1': { allow: ['skills:read'] } });

    expect(evaluator.evaluateCall(OP, ARGS, TURN)).toEqual({ pass: true });
    // Another target is still refused at level 2: the allow is per target.
    const other = evaluator.evaluateCall(OP, { project: 'spec-2' }, TURN);
    expect(other.pass ? 'pass' : other.level).toBe(2);

    expect({
      tool: evaluator.evaluatePresence(OP, TURN),
      param: evaluator.targetParamDeclared(OP, element, TURN),
    }).toEqual(presenceBefore);

    // Taking the allow back is seen on the next call too.
    writeConfig(dir, { access: { 'spec-1': null } as unknown as AccessConfig });
    const again = evaluator.evaluateCall(OP, ARGS, TURN);
    expect(again.pass ? 'pass' : again.level).toBe(2);
    expect(evaluator.evaluatePresence(OP, TURN)).toBe(presenceBefore.tool);
  });

  it('[section:n9aokqj2] a call reads the relation at every call; presence never reads it', () => {
    let reads = 0;
    let access: AccessConfig = {};
    const evaluator = createAccessEvaluator(project, {
      others: OTHERS,
      readAccess: () => {
        reads += 1;
        return access;
      },
    });
    expect(reads).toBe(0);
    evaluator.evaluatePresence(OP, TURN);
    evaluator.targetParamDeclared(OP, CELLS[OP]!.cele[0]!, TURN);
    evaluator.companionPresent(OP, TURN);
    expect(reads).toBe(0);

    expect(evaluator.evaluateCall(OP, ARGS, TURN).pass).toBe(false);
    access = { 'spec-1': { allow: ['skills:read'] } };
    expect(evaluator.evaluateCall(OP, ARGS, TURN).pass).toBe(true);
    expect(
      evaluator.evaluateCellCall({ toward: { kind: 'others', projectId: 'spec-1' }, subject: 'skills', action: 'read', turn: TURN }).pass,
    ).toBe(true);
    expect(reads).toBe(3);
  });

  it('[section:tz2eshcu] a call toward the project itself never needs the relation', () => {
    const evaluator = createAccessEvaluator(project, { others: OTHERS, readAccess: () => ({}) });
    const d = evaluator.evaluateCellCall({ toward: { kind: 'self' }, subject: 'sources', action: 'read', turn: TURN });
    expect(d).toEqual({ pass: true });
  });
});
