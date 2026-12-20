/**
 * 2.1.122 — M65 (Brief Implementation) `## Workflow (L22)` → `### Opis` (`zz8f1kjj`): the
 * description `c4s-workflow/1` of `brief-implementation` is the file of the host package
 * `./brief-implementation.json` (code-snippet `opis-workflow-brief-implementation`), loaded — not
 * rewritten. 2.1.129 (M66 `j50xaclv`, `lp42hwva`): it is a template of the catalog, never a
 * registry entry; a run executes a Workflow project's copy of it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { workflowTemplateCatalog } from '../workflow-templates/workflow-templates.js';
import {
  describedNodes,
  workflowDescriptionProblems,
  type WorkflowDescriptionBody,
  type WorkflowDescriptionEdge,
  type WorkflowDescriptionNode,
} from '../workflows/description.js';
import { BRIEF_IMPLEMENTATION_DESCRIPTION, unitCommitEmptyLeadsOn } from './workflow.js';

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
const audit = bodyOf(top, 'audit');

describe('the description of brief-implementation (M65 zz8f1kjj, L22 nproes48)', () => {
  it('[section:zz8f1kjj] is the template file of the host package as it is, with the declaration\'s name: the code loads it, it does not rewrite it', () => {
    const file = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'brief-implementation.json'), 'utf8'));
    // 2.1.129: the template has no `name` (the schema refuses it); the helpers add the template's slug.
    expect(file).not.toHaveProperty('name');
    expect(D).toEqual({ ...file, name: 'brief-implementation' });
    expect(D.$schema).toBe('c4s-workflow/1');
    expect(D.inputs).toEqual({ brief: { type: 'artifact', kind: 'briefs' } });
    expect(D.commitRepository).toBe('code');
  });

  it('[section:lp42hwva] is a template of the catalog with no problem of the static rules', () => {
    expect(workflowDescriptionProblems(D)).toEqual([]);
    const template = workflowTemplateCatalog().get('brief-implementation');
    expect(template).toBeDefined();
    expect(JSON.parse(template!.content)).toEqual(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'brief-implementation.json'), 'utf8')));
    expect(template!.inputKind).toBe('briefs');
  });

  it('[section:1zgve19j] reading nodes run in code_reader, writing nodes in brief_implementation', () => {
    const contextTypes = Object.fromEntries(
      describedNodes(D).flatMap(({ id, node }) => (node.type === 'context-agent' ? [[id, node.contextType]] : [])),
    );
    expect(contextTypes).toEqual({
      planner: 'code_reader',
      wavePlanner: 'code_reader',
      builder: 'brief_implementation',
      fixer: 'brief_implementation',
      verifier: 'code_reader',
      reviewer: 'code_reader',
      auditor: 'code_reader',
      remedy: 'brief_implementation',
      followUp: 'codebase_chat',
      finalize: 'brief_implementation',
    });
  });

  it('[section:kr027fcn] top level: planner → plannedWaves → waves → audit loop → finalize (or followUp when exhausted) → close commit → done', () => {
    expect(D.entry).toBe('planner');
    expect(edge(top, 'planner', 'next')).toBe('plannedWaves');
    expect(edge(top, 'plannedWaves', 'true')).toBe('waves');
    expect(edge(top, 'waves', 'next')).toBe('audit');
    expect(edge(top, 'audit', 'next')).toBe('finalize');
    expect(edge(top, 'audit', 'exhausted')).toBe('followUp');
    expect(edge(top, 'finalize', 'next')).toBe('closeCommit');
    expect(edge(top, 'closeCommit', 'next')).toBe('followedUp');
    expect(edge(top, 'followedUp', 'false')).toBe('done');
    expect(D.nodes.closeCommit).toEqual({ type: 'commit', subject: 'Brief {{input.brief}} implemented' });
    // No `end` `incomplete` any more: an `incomplete` verdict repeats the loop.
    expect(D.nodes).not.toHaveProperty('incomplete');
  });

  it('[ac:ac-pusty-plan-fal-konczy-przebieg-brief] [ac:ac-pusty-plan-fal-zostawia-brief-zrodlow] an empty plan goes plannedWaves → stopCommit → end stopped-at-planner, never to finalize', () => {
    expect(D.nodes.plannedWaves).toEqual({ type: 'branch', predicate: { path: 'nodes.planner.waves', is: 'nonEmpty' } });
    expect(edge(top, 'plannedWaves', 'false')).toBe('stopCommit');
    expect(D.nodes.stopCommit).toEqual({ type: 'commit', subject: 'Plan {{run.id}} stopped' });
    expect(edge(top, 'stopCommit', 'next')).toBe('stopped');
    expect(edge(top, 'stopCommit', 'empty')).toBe('stopped');
    expect(D.nodes.stopped).toEqual({ type: 'end', reason: 'stopped-at-planner' });
    // `stopped` is an end: nothing after it reaches `finalize`, the only node calling mark_brief_implemented.
    expect(D.edges?.some((e) => e.from === 'stopped')).toBe(false);
  });

  it('[ac:ac-werdykt-incomplete-audytora-przy-niew] [ac:ac-przy-auditrounds-0-werdykt-incomplete] the audit loop: the first pass audits, every further pass opens with remedy; at most settings.auditRounds repeats', () => {
    expect(D.nodes.audit).toMatchObject({ type: 'loop', max: 'settings.auditRounds' });
    expect(D.settings?.auditRounds).toEqual({ type: 'integer', default: 2, minimum: 0, maximum: 5 });
    expect(audit.entry).toBe('auditFirst');
    expect(audit.nodes.auditFirst).toEqual({ type: 'branch', predicate: { path: 'loop.round', equals: 0 } });
    expect(edge(audit, 'auditFirst', 'true')).toBe('auditChecks');
    expect(edge(audit, 'auditFirst', 'false')).toBe('remedy');
    expect(edge(audit, 'remedy', 'next')).toBe('remedyCommit');
    expect(audit.nodes.remedyCommit).toEqual({ type: 'commit', subject: 'Audit fixes {{run.id}} {{loop.round}}' });
    expect(edge(audit, 'remedyCommit', 'next')).toBe('auditChecks');
    expect(edge(audit, 'remedyCommit', 'empty')).toBe('auditChecks');
    expect(edge(audit, 'auditor', 'next')).toBe('auditCommit');
    expect(audit.nodes.auditCommit).toEqual({ type: 'commit', subject: 'Audit {{run.id}} {{loop.round}}' });
    expect(edge(audit, 'auditCommit', 'next')).toBe('complete');
    expect(edge(audit, 'auditCommit', 'empty')).toBe('complete');
    expect(audit.nodes.complete).toEqual({ type: 'branch', predicate: { path: 'nodes.auditor.verdict', equals: 'complete' } });
    expect(edge(audit, 'complete', 'true')).toBe('@break');
    expect(edge(audit, 'complete', 'false')).toBe('@continue');
    // remedy reads the gaps of the previous pass's auditor.
    const remedy = audit.nodes.remedy;
    expect(remedy?.type === 'context-agent' ? remedy.prompt : '').toContain('{{previous.nodes.auditor.findings}}');
  });

  it('[ac:ac-czerwony-check-calosci-nie-pomija-aud] [ac:ac-czerwony-check-calosci-przed-audytem] a red check of the whole reaches the auditor in the same pass: both ports of auditChecks lead to it', () => {
    expect(audit.nodes.auditChecks).toEqual({ type: 'checks', kind: 'check' });
    expect(edge(audit, 'auditChecks', 'pass')).toBe('auditor');
    expect(edge(audit, 'auditChecks', 'fail')).toBe('auditor');
    const auditor = audit.nodes.auditor;
    const prompt = auditor?.type === 'context-agent' ? auditor.prompt : '';
    expect(prompt).toContain('{{nodes.auditChecks.findings}}');
    expect(prompt).toContain('Czerwony check zawsze daje `incomplete`');
    expect(prompt).toContain('Każda uwaga zaczyna się od `[r{{loop.round}}]`.');
  });

  it('[section:atirhbai] the plan in two steps: the planner hands waves only, each wave opens with its wave planner and its commit', () => {
    const planner = D.nodes.planner;
    const waveItem = planner?.type === 'context-agent' ? (planner.result as { properties: { waves: { items: unknown } } }).properties.waves.items : null;
    expect(waveItem).toEqual({
      type: 'object',
      required: ['id', 'title', 'goal', 'scope'],
      properties: {
        scope: {
          type: 'object',
          required: ['sections', 'criteria', 'entities'],
          properties: { sections: { type: 'array' }, criteria: { type: 'array' }, entities: { type: 'array' } },
        },
      },
    });
    expect(waves.entry).toBe('wavePlanner');
    expect(waves.nodes.wavePlanner).toMatchObject({ type: 'context-agent', contextType: 'code_reader' });
    const wavePlanner = waves.nodes.wavePlanner;
    expect(wavePlanner?.type === 'context-agent' ? wavePlanner.prompt : '').toContain('You plan wave `{{wave.id}}`');
    expect(wavePlanner?.type === 'context-agent' ? (wavePlanner.result as { properties: { units: unknown } }).properties.units : null).toMatchObject({
      type: 'array',
      minItems: 1,
      items: { required: ['id', 'title', 'goal', 'dependsOn', 'read', 'portions'], properties: { portions: { type: 'array', minItems: 1 } } },
    });
    expect(waves.nodes.wavePlanCommit).toEqual({ type: 'commit', subject: 'Wave plan {{wave.id}} ({{run.id}})' });
    expect(edge(waves, 'wavePlanner', 'next')).toBe('wavePlanCommit');
    expect(edge(waves, 'wavePlanCommit', 'next')).toBe('units');
    expect(edge(waves, 'wavePlanCommit', 'empty')).toBe('units');
  });

  it('[section:bfkmw9v8] waves → units → portions are nested forEach over the two-step plan, the builder per portion', () => {
    expect(D.nodes.waves).toMatchObject({ type: 'forEach', items: 'nodes.planner.waves', as: 'wave' });
    expect(waves.nodes.units).toMatchObject({ type: 'forEach', items: 'nodes.wavePlanner.units', as: 'unit' });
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
    // 2.1.129: the graph executor renders the `question` of the wait node itself (`renderTemplate`).
    const gate = (id: string) => describedNodes(BRIEF_IMPLEMENTATION_DESCRIPTION).find((n) => n.id === id)?.node;
    expect(gate('unitGate')).toMatchObject({ type: 'wait', gate: true, question: 'Unit `{{unit.title}}` committed. Continue implementing?' });
    expect(gate('waveGate')).toMatchObject({ type: 'wait', gate: true, question: 'Wave `{{wave.title}}` committed. Continue implementing?' });
  });

  it('[section:bfkmw9v8] the fix loop starts every pass at checks; a red check reruns through the fixer, not a wait', () => {
    expect(units.nodes.fixes).toMatchObject({ type: 'loop', max: 'settings.maxRounds' });
    expect(fixes.entry).toBe('firstPass');
    expect(fixes.nodes.firstPass).toEqual({ type: 'branch', predicate: { path: 'loop.round', equals: 0 } });
    expect(edge(fixes, 'firstPass', 'true')).toBe('checks');
    expect(edge(fixes, 'firstPass', 'false')).toBe('fixer');
    expect(edge(fixes, 'fixer', 'next')).toBe('fixCommit');
    expect(fixes.nodes.checks).toEqual({ type: 'checks', kind: 'check' });
    expect(edge(fixes, 'checks', 'fail')).toBe('@continue');
    expect(edge(fixes, 'checks', 'pass')).toBe('verifier');
    expect(describedNodes(D).some(({ node }) => node.type === 'wait' && /check/i.test(node.reason))).toBe(false);
  });

  it('[ac:ac-przejscie-fixera-przebiegu-brief-impl] [ac:ac-przejscie-fixera-przebiegu-brief-impl-2] [ac:ac-temat-commitu-unitu-przebiegu-brief-i] [section:yobq3eyb] a fixer pass ends in its own commit, subject starting with the unit title, before checks; an empty one goes straight to checks', () => {
    expect(fixes.nodes.fixCommit).toEqual({ type: 'commit', subject: '{{unit.title}}: fixes {{loop.round}}' });
    expect(edge(fixes, 'fixCommit', 'next')).toBe('checks');
    expect(edge(fixes, 'fixCommit', 'empty')).toBe('checks');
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

  it('[section:t7fw7nwq] reads only the settings the template declares: auditRounds, gates, maxRounds, review', () => {
    const settings = new Set<string>();
    const scan = (v: unknown) => {
      if (typeof v === 'string') for (const m of v.matchAll(/settings\.([a-zA-Z.]+)/g)) settings.add(m[1]!);
      else if (v && typeof v === 'object') for (const x of Object.values(v)) scan(x);
    };
    scan(D.nodes);
    expect([...settings].sort()).toEqual(['auditRounds', 'gates', 'maxRounds', 'review']);
    expect(Object.keys(D.settings ?? {}).sort()).toEqual(['auditRounds', 'gates', 'maxRounds', 'review']);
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
    expect(unitCommitEmptyLeadsOn(D)).toBe(true);
  });

  it('[ac:ac-po-zakonczeniu-implementacji-brief-w] [ac:ac-rola-sprawdzajaca-calosc-w-przebiegu] only the verdict complete (the audit loop\'s break) or the follow-up reaches finalize, and the close commit stands after it', () => {
    expect(edge(audit, 'complete', 'true')).toBe('@break');
    expect(edge(top, 'audit', 'next')).toBe('finalize');
    expect(D.nodes.finalize).toMatchObject({ type: 'context-agent', contextType: 'brief_implementation' });
    expect(D.nodes.finalize?.type === 'context-agent' ? D.nodes.finalize.prompt : '').toContain('mark_brief_implemented');
    expect(edge(top, 'finalize', 'next')).toBe('closeCommit');
    // The close commit's `empty` port has no edge: a finalize that marked nothing is a wait no-changes.
    expect(edge(top, 'closeCommit', 'empty')).toBeUndefined();
  });

  it('[ac:ac-wyczerpanie-auditrounds-z-pozostalymi] [ac:ac-wezel-followup-ktory-uznal-wszystkie] [ac:ac-przebieg-brief-implementation-z-werdy] [ac:ac-przebieg-brief-implementation-w-ktory] [ac:ac-werdykt-incomplete-roli-auditor-zosta] [section:h14yypvd] the exhausted audit loop goes to followUp (codebase_chat); hasFollowup on its brief path leads through followUpCommit to finalize, an empty path straight to finalize; followed-up only with a follow-up note', () => {
    expect(edge(top, 'audit', 'exhausted')).toBe('followUp');
    expect(D.nodes.followUp).toMatchObject({ type: 'context-agent', contextType: 'codebase_chat' });
    expect(edge(top, 'followUp', 'next')).toBe('hasFollowup');
    expect(D.nodes.hasFollowup).toEqual({ type: 'branch', predicate: { path: 'nodes.followUp.followupBrief', is: 'nonEmpty' } });
    expect(edge(top, 'hasFollowup', 'true')).toBe('followUpCommit');
    expect(edge(top, 'hasFollowup', 'false')).toBe('finalize');
    expect(D.nodes.followUpCommit).toEqual({ type: 'commit', subject: 'Follow-up brief {{run.id}}' });
    expect(edge(top, 'followUpCommit', 'next')).toBe('finalize');
    // The follow-up commit's `empty` port has no edge: a returned path must be a brief written in the tree.
    expect(edge(top, 'followUpCommit', 'empty')).toBeUndefined();
    expect(D.nodes.followedUp).toEqual({ type: 'branch', predicate: { path: 'all.nodes.followUp.followupNote', is: 'nonEmpty' } });
    expect(edge(top, 'followedUp', 'true')).toBe('followedUpEnd');
    expect(D.nodes.followedUpEnd).toEqual({ type: 'end', reason: 'followed-up' });
    expect(D.nodes.done).toEqual({ type: 'end' });
  });

  it('[ac:ac-brief-follow-up-przebiegu-brief-imple] [ac:ac-cialo-briefu-follow-up-przebiegu-brie] [section:y25ecgwj] the followUp prompt: the run id in the title, a back-reference to the source brief, resolved only with evidence, no marking of the source brief', () => {
    const followUp = D.nodes.followUp;
    const prompt = followUp?.type === 'context-agent' ? followUp.prompt : '';
    expect(prompt).toContain('{{all.nodes.auditor.findings}}');
    expect(prompt).toContain('pierwszym `update_brief` z `title` zawierającym `{{run.id}}`');
    expect(prompt).toContain('ciało odsyła do briefu źródłowego `{{input.brief}}` i przebiegu `{{run.id}}`');
    expect(prompt).toContain('Błąd czerwonego checka nigdy nie trafia do `resolved`.');
    expect(prompt).toContain('oddaj jego ścieżkę zamiast zakładać drugi');
    expect(prompt).toContain('oddaj `followupBrief: \"\"` i pustą listę `followupNote`');
    expect(prompt).toContain('Nie wołasz `ask`, nie zmieniasz kodu, nie zapisujesz skilli i nie oznaczasz briefu źródłowego.');
    expect(followUp?.type === 'context-agent' ? followUp.result : null).toEqual({
      type: 'object',
      required: ['followupBrief', 'followupNote', 'resolved'],
      properties: {
        followupBrief: { type: 'string' },
        followupNote: { type: 'array', maxItems: 1, items: { type: 'object', required: ['kind', 'description'] } },
        resolved: { type: 'array', items: { type: 'object', required: ['kind', 'description'] } },
      },
    });
  });

  it('[ac:ac-tura-roli-petli-implementacji-biegnie] [section:9db3elwt] no node sets a model or an effort: every turn runs on the defaults', () => {
    for (const { id, node } of describedNodes(D)) {
      expect(node, id).not.toHaveProperty('model');
      expect(node, id).not.toHaveProperty('effort');
    }
  });

  it('[ac:ac-pole-decisions-raportu-koncowego-nies] [section:zz8f1kjj] outputs: decisions are the deviations of every builder, fixer and remedy, then the follow-up\'s lines; no conflicts', () => {
    expect(D.outputs).toEqual({
      decisions: [
        'all.nodes.builder.deviations',
        'all.nodes.fixer.deviations',
        'all.nodes.remedy.deviations',
        'all.nodes.followUp.resolved',
        'all.nodes.followUp.followupNote',
      ],
    });
  });
});
