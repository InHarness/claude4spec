/**
 * 2.1.122 — M65 (Brief Implementation) `## Workflow (L22)` → `### Opis` (`zz8f1kjj`): the
 * description `c4s-workflow/1` of `brief-implementation` is the file of the host package
 * `./brief-implementation.json` (code-snippet `opis-workflow-brief-implementation`), loaded — not
 * rewritten — into the declaration, and checked by the registry when the server starts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { WORKFLOW_REGISTRY, buildWorkflowRegistry, workflowDeclarationProblems } from '../workflows/registry.js';
import {
  describedNodes,
  workflowDescriptionProblems,
  type WorkflowDescriptionBody,
  type WorkflowDescriptionEdge,
  type WorkflowDescriptionNode,
} from '../workflows/description.js';
import { BRIEF_IMPLEMENTATION_DESCRIPTION, BRIEF_IMPLEMENTATION_WORKFLOW, briefGateQuestion } from './workflow.js';
import type { WorkflowRunFile, WorkflowStep } from '../../shared/workflow-runs.js';

const D = BRIEF_IMPLEMENTATION_DESCRIPTION;

type Container = { nodes: Readonly<Record<string, WorkflowDescriptionNode>>; edges?: readonly WorkflowDescriptionEdge[]; entry: string };

/** The body of the `forEach`/`loop` node `id` of `container`. */
function bodyOf(container: Container, id: string): WorkflowDescriptionBody {
  const node = container.nodes[id];
  if (!node || (node.type !== 'forEach' && node.type !== 'loop')) throw new Error(`${id} is not a container`);
  return node.body;
}

/** The target of the edge leaving `from` through `port`, or `undefined`. */
const edge = (container: Container, from: string, port: string) => container.edges?.find((e) => e.from === from && e.port === port)?.to;

const top: Container = D;
const waves = bodyOf(top, 'waves');
const units = bodyOf(waves, 'units');
const portions = bodyOf(units, 'portions');
const fixes = bodyOf(units, 'fixes');

describe('the description of brief-implementation (M65 zz8f1kjj, L22 nproes48)', () => {
  it('[section:zz8f1kjj] is the template file of the host package as it is, with the declaration\'s name: the code loads it, it does not rewrite it', () => {
    const file = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'brief-implementation.json'), 'utf8'));
    // 2.1.129: the template has no `name` (the schema refuses it); the engine's declaration adds its own.
    expect(file).not.toHaveProperty('name');
    expect(D).toEqual({ ...file, name: 'brief-implementation' });
    expect(D.$schema).toBe('c4s-workflow/1');
    expect(D.inputs).toEqual({ brief: { type: 'artifact', kind: 'briefs' } });
    expect(D.commitRepository).toBe('code');
  });

  it('[section:zz8f1kjj] is the registry entry\'s description, registered with no problem at server start', () => {
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.description).toBe(D);
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.workflow.name).toBe(D.name);
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.workflow.commitRepository).toBe(D.commitRepository);
    expect(workflowDescriptionProblems(D)).toEqual([]);
    expect(workflowDeclarationProblems(BRIEF_IMPLEMENTATION_WORKFLOW)).toEqual([]);
    expect(WORKFLOW_REGISTRY.get('brief-implementation')?.description).toBe(D);
  });

  it('[section:zz8f1kjj] keeps the workflow out of the registry when its description does not fit the entry', () => {
    const warnings: string[] = [];
    const renamed = { ...BRIEF_IMPLEMENTATION_WORKFLOW, description: { ...D, name: 'other-flow' } };
    expect(buildWorkflowRegistry([renamed], undefined, (m) => warnings.push(m)).size).toBe(0);
    expect(warnings.join('\n')).toMatch(/Opis: name "other-flow" is not the workflow's name "brief-implementation"/);

    const otherRepo = { ...BRIEF_IMPLEMENTATION_WORKFLOW, description: { ...D, commitRepository: 'spec' as const } };
    expect(workflowDeclarationProblems(otherRepo).join('\n')).toMatch(/Opis: commitRepository "spec"/);

    const unknownType = {
      ...BRIEF_IMPLEMENTATION_WORKFLOW,
      description: { ...D, nodes: { ...D.nodes, planner: { ...(D.nodes.planner as object), contextType: 'nope' } as WorkflowDescriptionNode } },
    };
    expect(workflowDeclarationProblems(unknownType).join('\n')).toMatch(/Opis: node planner names contextType "nope"/);
  });

  it('[section:1zgve19j] reading nodes run in code_reader, writing nodes in brief_implementation', () => {
    const contextTypes = Object.fromEntries(
      describedNodes(D).flatMap(({ id, node }) => (node.type === 'context-agent' ? [[id, node.contextType]] : [])),
    );
    expect(contextTypes).toEqual({
      planner: 'code_reader',
      builder: 'brief_implementation',
      fixer: 'brief_implementation',
      verifier: 'code_reader',
      reviewer: 'code_reader',
      auditor: 'code_reader',
      finalize: 'brief_implementation',
    });
  });

  it('[section:kr027fcn] top level: planner → waves → auditor → audit commit → complete → finalize → close commit → done', () => {
    expect(D.entry).toBe('planner');
    expect(edge(top, 'planner', 'next')).toBe('waves');
    expect(edge(top, 'waves', 'next')).toBe('auditor');
    expect(edge(top, 'auditor', 'next')).toBe('auditCommit');
    expect(edge(top, 'auditCommit', 'next')).toBe('complete');
    expect(edge(top, 'auditCommit', 'empty')).toBe('complete');
    expect(D.nodes.complete).toEqual({ type: 'branch', predicate: { path: 'nodes.auditor.verdict', equals: 'complete' } });
    expect(edge(top, 'complete', 'true')).toBe('finalize');
    expect(edge(top, 'complete', 'false')).toBe('incomplete');
    expect(D.nodes.incomplete).toEqual({ type: 'end', reason: 'incomplete' });
    expect(edge(top, 'finalize', 'next')).toBe('closeCommit');
    expect(edge(top, 'closeCommit', 'next')).toBe('done');
    expect(D.nodes.closeCommit).toEqual({ type: 'commit', subject: 'Brief {{input.brief}} implemented' });
  });

  it('[section:bfkmw9v8] waves → units → portions are nested forEach over the planner\'s plan, the builder per portion', () => {
    expect(D.nodes.waves).toMatchObject({ type: 'forEach', items: 'nodes.planner.waves', as: 'wave' });
    expect(waves.nodes.units).toMatchObject({ type: 'forEach', items: 'wave.units', as: 'unit' });
    expect(units.nodes.portions).toMatchObject({ type: 'forEach', items: 'unit.portions', as: 'portion' });
    expect(portions.entry).toBe('builder');
    expect(portions.nodes.builder?.type).toBe('context-agent');
  });

  it('[section:bfkmw9v8] a unit: portions → fix loop → unit commit → unit gate', () => {
    expect(units.entry).toBe('portions');
    expect(edge(units, 'portions', 'next')).toBe('fixes');
    expect(edge(units, 'fixes', 'next')).toBe('unitCommit');
    expect(units.nodes.unitCommit).toEqual({ type: 'commit', subject: '{{unit.title}}' });
    expect(edge(units, 'unitCommit', 'next')).toBe('unitGateOn');
    expect(edge(units, 'unitCommit', 'empty')).toBe('unitGateOn');
    expect(units.nodes.unitGateOn).toEqual({ type: 'branch', predicate: { path: 'settings.gates', equals: 'unit' } });
    expect(edge(units, 'unitGateOn', 'true')).toBe('unitGate');
    expect(units.nodes.unitGate).toMatchObject({ type: 'wait', reason: 'unit-gate', gate: true });
    expect(edge(units, 'unitGate', 'reject')).toBe('unitStop');
    expect(units.nodes.unitStop).toEqual({ type: 'end', reason: 'stopped-at-gate' });
  });

  it('[section:h14yypvd] a wave ends at the wave gate when the setting gates is wave', () => {
    expect(edge(waves, 'units', 'next')).toBe('waveGateOn');
    expect(waves.nodes.waveGateOn).toEqual({ type: 'branch', predicate: { path: 'settings.gates', equals: 'wave' } });
    expect(edge(waves, 'waveGateOn', 'true')).toBe('waveGate');
    expect(waves.nodes.waveGate).toMatchObject({ type: 'wait', reason: 'wave-gate', gate: true });
    expect(edge(waves, 'waveGate', 'reject')).toBe('waveStop');
    expect(waves.nodes.waveStop).toEqual({ type: 'end', reason: 'stopped-at-gate' });
  });

  it('[ac:ac-przy-implementation-gates-unit-przebi-2] the engine asks a gate with the question of its node, unit or wave', () => {
    const step = { id: 'u1', title: 'M65: the gate', fields: {}, status: 'committed', round: 1, baseSha: null, result: null, findings: [] } as WorkflowStep;
    const file = {} as WorkflowRunFile;
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.stepRun.gateQuestion).toBe(briefGateQuestion);
    expect(briefGateQuestion(file, step, null)).toBe('Unit `M65: the gate` zacommitowany. Wdrażać dalej?');
    expect(briefGateQuestion(file, step, { id: 'w1', title: 'Engine', fields: {}, steps: [step] })).toBe('Fala `Engine` zacommitowana. Wdrażać dalej?');
  });

  it('[section:bfkmw9v8] the fix loop starts every pass at checks; a red check reruns through the fixer, not a wait', () => {
    expect(units.nodes.fixes).toMatchObject({ type: 'loop', max: 'settings.maxRounds' });
    expect(fixes.entry).toBe('firstPass');
    expect(fixes.nodes.firstPass).toEqual({ type: 'branch', predicate: { path: 'loop.round', equals: 0 } });
    expect(edge(fixes, 'firstPass', 'true')).toBe('checks');
    expect(edge(fixes, 'firstPass', 'false')).toBe('fixer');
    expect(edge(fixes, 'fixer', 'next')).toBe('checks');
    expect(fixes.nodes.checks).toEqual({ type: 'checks', kind: 'check' });
    expect(edge(fixes, 'checks', 'fail')).toBe('@continue');
    expect(edge(fixes, 'checks', 'pass')).toBe('verifier');
    expect(describedNodes(D).some(({ node }) => node.type === 'wait' && /check/i.test(node.reason))).toBe(false);
  });

  it('[section:h14yypvd] verifier, then the reviewer only with the setting review', () => {
    expect(edge(fixes, 'verifier', 'next')).toBe('covered');
    expect(fixes.nodes.covered).toEqual({ type: 'branch', predicate: { path: 'nodes.verifier.verdict', equals: 'covered' } });
    expect(edge(fixes, 'covered', 'false')).toBe('@continue');
    expect(edge(fixes, 'covered', 'true')).toBe('reviewOn');
    expect(fixes.nodes.reviewOn).toEqual({ type: 'branch', predicate: { path: 'settings.review', equals: true } });
    expect(edge(fixes, 'reviewOn', 'false')).toBe('@break');
    expect(edge(fixes, 'reviewOn', 'true')).toBe('reviewer');
    expect(edge(fixes, 'reviewer', 'next')).toBe('approved');
    expect(edge(fixes, 'approved', 'true')).toBe('@break');
    expect(edge(fixes, 'approved', 'false')).toBe('@continue');
  });

  it('[section:t7fw7nwq] reads only the settings the template declares: gates, maxRounds, review', () => {
    const settings = new Set<string>();
    const scan = (v: unknown) => {
      if (typeof v === 'string') for (const m of v.matchAll(/settings\.([a-zA-Z.]+)/g)) settings.add(m[1]!);
      else if (v && typeof v === 'object') for (const x of Object.values(v)) scan(x);
    };
    scan(D.nodes);
    expect([...settings].sort()).toEqual(['gates', 'maxRounds', 'review']);
    expect(Object.keys(D.settings ?? {}).sort()).toEqual(['gates', 'maxRounds', 'review']);
  });

  it('[ac:ac-odrzucenie-bramki-przebiegu-brief-imp] a rejected gate, unit or wave, leads to an end with stopped-at-gate — never to an edge-less port', () => {
    for (const [container, gate] of [
      [units, 'unitGate'],
      [waves, 'waveGate'],
    ] as const) {
      const stop = edge(container, gate, 'reject');
      expect(stop).toBeDefined();
      expect(container.nodes[stop!]).toEqual({ type: 'end', reason: 'stopped-at-gate' });
    }
  });

  it('[ac:ac-unit-przebiegu-brief-implementation-k] a unit that changed nothing goes on: the empty port of its commit leads on, as its next port does', () => {
    expect(edge(units, 'unitCommit', 'empty')).toBe(edge(units, 'unitCommit', 'next'));
    expect(describedNodes(units).some(({ node }) => node.type === 'wait' && !node.gate)).toBe(false);
    // The engine reads that edge: the declaration lets an empty unit pass on (brief-run-loop.test.ts runs it).
    expect(BRIEF_IMPLEMENTATION_WORKFLOW.stepRun.emptyStepPassesOn).toBe(true);
  });

  it('[ac:ac-po-zakonczeniu-implementacji-brief-w] [ac:ac-rola-sprawdzajaca-calosc-w-przebiegu] only the verdict complete reaches finalize, and the close commit stands after it', () => {
    expect(edge(top, 'complete', 'true')).toBe('finalize');
    expect(D.nodes.finalize).toMatchObject({ type: 'context-agent', contextType: 'brief_implementation' });
    expect(D.nodes.finalize?.type === 'context-agent' ? D.nodes.finalize.prompt : '').toContain('mark_brief_implemented');
    expect(edge(top, 'finalize', 'next')).toBe('closeCommit');
    // The close commit's `empty` port has no edge: a finalize that marked nothing is a wait no-changes.
    expect(edge(top, 'closeCommit', 'empty')).toBeUndefined();
  });

  it('[ac:ac-tura-roli-petli-implementacji-biegnie] [section:9db3elwt] no node sets a model or an effort: every turn runs on the defaults', () => {
    for (const { id, node } of describedNodes(D)) {
      expect(node, id).not.toHaveProperty('model');
      expect(node, id).not.toHaveProperty('effort');
    }
    for (const r of BRIEF_IMPLEMENTATION_WORKFLOW.roles) {
      expect(r, r.name).not.toHaveProperty('model');
      expect(r, r.name).not.toHaveProperty('effort');
    }
  });

  it('[section:zz8f1kjj] outputs: decisions are the deviations of every builder and fixer, conflicts the auditor\'s findings', () => {
    expect(D.outputs).toEqual({
      decisions: ['all.nodes.builder.deviations', 'all.nodes.fixer.deviations'],
      conflicts: 'all.nodes.auditor.findings',
    });
  });
});
