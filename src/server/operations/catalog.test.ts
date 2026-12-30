import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  CATALOG,
  HUMAN_DECISION_TAG,
  auditCatalog,
  isOwnerTag,
  ownerTagProblem,
  OperationCatalog,
  OperationCatalogError,
  direct,
  na,
  type ChannelCell,
  type ChannelName,
  type ContentInputMode,
  type OperationDeclaration,
} from './catalog.js';
import {
  FIELD_CLOSED_RULES,
  RULE_IDS,
  WITHDRAWN_RULE_IDS,
  isWithdrawnRule,
  recordsCitingUnknownRules,
  ruleVocabulary,
  type RuleCitation,
  type RuleId,
} from './rules.js';
import { registerCoreOperations } from './core-operations.js';
import { KNOWN_OPERATION_CLASSES, PROFILES, classOfCell, mcpServerSetForProfile, operationClassOf, profileAdmits } from './profiles.js';
import { pluginServerNamesFor, toolAdmittedByProfile, withheldTools } from './profile-gate.js';
import { toolError, toolSuccess } from './envelope.js';
import { PLAN_MODE_DELEGATION_DENIED, STATUS_FOR_CODE, httpStatusForCode } from './error-codes.js';
import { OPERATION_RULES } from './operation-rules.js';
import { HUMAN_DECISION_OPERATIONS } from './human-decision.js';
import { markBriefImplementedCommand } from '../../bin/c4s/commands/mark-brief-implemented.js';
import { createC4sReaderServer } from '../mcp/c4s-reader.js';
import { createReferenceToolsServer, type ReferenceToolsDeps } from '../mcp/reference-tools.js';
import { buildEntityTools, type EntityToolsDeps } from '../mcp/entity-tools.js';
import { READ_TOOL_RECORDS } from '../../../tests/helpers/read-tool-records.js';
import { CONSISTENCY_RULE_IDS } from '../discovery/ops/consistency.js';
import { WRITE_TOOL_RECORDS } from '../../../tests/helpers/write-tool-records.js';
import { expectOperationMatchesRecord } from '../../../tests/helpers/operation-records.js';
import { TAG_TOOL_RECORDS } from '../../../tests/helpers/tag-tool-records.js';
import { CATALOGUE_TOOL_RECORDS, SPEC_OPERATION_RECORDS } from '../../../tests/helpers/spec-operation-records.js';
import { RELEASE_TOOL_RECORDS } from '../../../tests/helpers/release-tool-records.js';
import { createEndpointToolsServer } from '../../../plugins/c4s-plugin-api-contracts/src/entity/endpoint/backend/mcp.js';
import { createPageToolsServer, type PageToolsDeps } from '../mcp/page-tools.js';
import type { LinkDtoDeps } from '../../../plugins/c4s-plugin-api-contracts/src/entity/endpoint/backend/link-dto.js';

/**
 * 2.1.43 — the `cli` reasons of the operations no `c4s` command renders, as the
 * records carry them (compared literally, backticks and Polish characters included).
 */
const CLI_NA_ENTITY = 'Komendy nie zaprojektowano: generyczne komendy encji `c4s` są wyłącznie odczytem.';
const CLI_NA_PAGES = 'Komendy nie zaprojektowano: rejestr komend `c4s` nie ma kontrybucji zapisu stron.';
const CLI_NA_TAGS = 'Komendy nie zaprojektowano: rejestr komend `c4s` nie ma kontrybucji zapisu tagów.';
const CLI_NA_SECTION = 'Komendy punktowej edycji sekcji nie zaprojektowano; rejestr komend jej nie zna.';

registerCoreOperations();

const CHANNELS: ChannelName[] = ['internal', 'cli', 'mcp', 'rest'];

/** A minimal valid declaration, for the registry's own rules. */
const decl = (over: Partial<OperationDeclaration> = {}): OperationDeclaration => ({
  name: 'get_thing',
  summary: 'x',
  scope: 'project',
  mediation: 'direct',
  przedmiot: 'pages',
  dzialanie: 'read',
  cele: [],
  towarzyszy: null,
  inputSchema: {},
  errorCodes: [],
  sideEffects: ['none'],
  idempotent: true,
  channels: { internal: direct(), cli: direct(), mcp: direct(), rest: direct() },
  ...over,
});

describe('operation catalog — declaration rules', () => {
  /**
   * 0.2.37 — the same class of rule as the missing-cell one below, and here for
   * the same reason: an operation that writes a file without saying how its
   * content is described leaves a reader inferring "no differential mode" from
   * an absence, which is indistinguishable from someone having forgotten.
   */
  it('rejects a file-writing declaration that does not declare contentInput', () => {
    const cat = new OperationCatalog();
    const broken = decl({ name: 'update_thing', dzialanie: 'write', sideEffects: ['file', 'db'] });
    expect(() => cat.register(broken)).toThrow(OperationCatalogError);
    expect(() => cat.register(broken)).toThrow(/does not declare 'contentInput'/);
  });

  it('leaves operations with no file side effect free of the requirement', () => {
    const cat = new OperationCatalog();
    expect(() => cat.register(decl({ sideEffects: ['db'] }))).not.toThrow();
  });

  /**
   * 2.2.8 (L3 `g8adono9`, M44 `3f5ej79s`) — `przedmiot` and `dzialanie` are
   * optional in the record's type schema: a row without them registers, the
   * audit reports `missing-przedmiot` / `missing-dzialanie`, and the profile
   * gate treats a row without `dzialanie` as a tool without a record. The
   * former `missing-klasa` category is gone with `klasa`.
   */
  it('[section:g8adono9] [section:3f5ej79s] accepts a row without przedmiot or dzialanie, audits each as missing and admits a cell-less row to no profile', () => {
    const cat = new OperationCatalog();
    const { przedmiot: _p, dzialanie: _d, ...rest } = decl({ name: 'get_cellless' });
    const cellless: OperationDeclaration = rest;
    expect(() => cat.register(cellless)).not.toThrow();
    const { przedmiot: _p2, ...noSubject } = decl({ name: 'get_subjectless' });
    cat.register(noSubject);
    cat.register(decl({ name: 'get_celled' }));
    // A plugin row is not audited for przedmiot / dzialanie.
    const { przedmiot: _p3, dzialanie: _d3, ...pluginRest } = decl({ name: 'link_thing', contributedBy: 'plugin' });
    cat.register(pluginRest);
    expect(auditCatalog(cat)).toEqual([
      { code: 'missing-przedmiot', operation: 'get_cellless' },
      { code: 'missing-dzialanie', operation: 'get_cellless' },
      { code: 'missing-przedmiot', operation: 'get_subjectless' },
    ]);
    expect(auditCatalog(cat).some((f) => (f.code as string) === 'missing-klasa')).toBe(false);
    // 2.2.8 (M12 `ecawzsbr`, M44 `3f5ej79s`): the profile counts cells, and a
    // row without its cell has none — it fails closed.
    for (const profile of Object.keys(PROFILES) as Array<keyof typeof PROFILES>) {
      expect(profileAdmits(profile, cellless), profile).toBe(false);
    }
  });

  /**
   * 2.2.8 (L3 `g8adono9`, M43 `l3route0`) — the read-effect rule: `dzialanie`
   * `read` admits the effect `none` or a DB write marked as a derived index
   * (`db`); any other effect beside `read` is a record error.
   */
  it('[section:g8adono9] [section:l3route0] rejects a read row whose effects are anything but none or a derived-index db', () => {
    const cat = new OperationCatalog();
    expect(() => cat.register(decl({ name: 'get_plain' }))).not.toThrow();
    expect(() => cat.register(decl({ name: 'get_indexed', sideEffects: ['db'] }))).not.toThrow();
    expect(() => cat.register(decl({ name: 'get_notifying', sideEffects: ['ui-notify'] }))).toThrow(
      /dzialanie 'read' but declares 'ui-notify'/,
    );
    expect(() =>
      cat.register(decl({ name: 'get_writing', sideEffects: ['file', 'db'], contentInput: 'n/a' })),
    ).toThrow(/dzialanie 'read' but declares 'file'/);
    // The same effects are legal on a write and on a dispatch.
    expect(() =>
      cat.register(decl({ name: 'update_thing', dzialanie: 'write', sideEffects: ['file', 'ui-notify'], contentInput: 'literal' })),
    ).not.toThrow();
    expect(() =>
      cat.register(decl({ name: 'run_thing', przedmiot: 'threads', dzialanie: 'dispatch', sideEffects: ['file', 'db', 'ui-notify'], contentInput: 'n/a' })),
    ).not.toThrow();
  });

  it('[section:l3route0] every host row with dzialanie read declares only none or db', () => {
    for (const op of CATALOG.list()) {
      if (op.dzialanie !== 'read') continue;
      for (const effect of op.sideEffects) expect(['none', 'db'], op.name).toContain(effect);
    }
  });

  /**
   * 2.2.8 (M43 `1bym2p10`, `k0ddfllq`) — `companion-operation`: the record's
   * `towarzyszy` closes it, and a non-null value names a registered operation
   * whose `dzialanie` is `dispatch`.
   */
  it('[section:1bym2p10] audits a towarzyszy that does not name a registered dispatch operation', () => {
    const cat = new OperationCatalog();
    cat.register(decl({ name: 'run_thing', przedmiot: 'threads', dzialanie: 'dispatch', sideEffects: ['db'] }));
    cat.register(decl({ name: 'get_thing_state', towarzyszy: 'run_thing' }));
    cat.register(decl({ name: 'get_by_read', towarzyszy: 'get_thing_state' }));
    cat.register(decl({ name: 'get_by_nothing', towarzyszy: 'no_such_op' }));
    expect(() => cat.register(decl({ name: 'get_self', towarzyszy: 'get_self' }))).toThrow(/names itself/);
    const findings = auditCatalog(cat).filter((f) => f.code === 'companion-not-dispatch');
    expect(findings.map((f) => f.operation)).toEqual(['get_by_read', 'get_by_nothing']);
    expect(findings[0]!.detail).toMatch(/not 'dispatch'/);
    expect(findings[1]!.detail).toMatch(/not a registered operation/);
  });

  it('[section:k0ddfllq] companion-operation is the fourth field-closed rule and is never cited', () => {
    expect(RULE_IDS).toContain('companion-operation');
    expect([...FIELD_CLOSED_RULES].sort()).toEqual(
      ['batch-required', 'companion-operation', 'diff-mode-declared', 'guard-declared'],
    );
    const cat = new OperationCatalog();
    expect(() => cat.register(decl({ rules: [{ id: 'companion-operation' }] }))).toThrow(/closed by a record field/);
  });

  /**
   * 2.2.8 — the temporary adapter of the turn gating: the old class read back
   * from the cell through the class-to-cell table of the brief (§4.1).
   */
  it('derives the old class from the cell through the class-to-cell table', () => {
    expect(classOfCell('pages', 'read')).toBe('read');
    expect(classOfCell('briefs', 'read')).toBe('read');
    expect(classOfCell('plans', 'write')).toBe('plan');
    expect(classOfCell('briefs', 'write')).toBe('brief');
    expect(classOfCell('consultations', 'dispatch')).toBe('peer');
    expect(classOfCell('threads', 'dispatch')).toBe('transagent');
    for (const s of ['remote-runs', 'workflow', 'workflow-runs']) expect(classOfCell(s, 'dispatch')).toBe('runs');
    expect(classOfCell('entities', 'write')).toBe('write');
    expect(classOfCell('workflow-runs', 'write')).toBe('write');
    expect(classOfCell('commands', 'dispatch')).toBe('write');
    expect(operationClassOf({})).toBeUndefined();
  });

  /**
   * 2.1.26 — the criterion's wording: a row describing a CONTENT write says how
   * the caller describes the new content — `dosłowny`, `różnicowy` or `obydwa`
   * (`literal`, `diff`, `literal+diff`) — and never `n/d` (`n/a`). `n/a` stays
   * legal for a file write that takes no content from the caller (a delete, a
   * move, a flag), which is why the check keys on the input: a row whose input
   * carries the new content (`content`, `body`, `textEdits`, a section batch's
   * `edits`) is a content write.
   */
  it('[ac:ac-kazdy-wiersz-katalogu-l3-opisujacy-op] every operation that writes content declares literal, diff or both — never n/a, never silence', () => {
    const CONTENT_FIELDS = ['content', 'body', 'textEdits', 'edits'];
    const writesFiles = CATALOG.list().filter((op) => op.sideEffects.includes('file'));
    const contentWrites = writesFiles.filter((op) => CONTENT_FIELDS.some((f) => f in op.inputSchema));
    // A guard against the guard: if this ever comes back empty the assertion
    // below would pass while proving nothing.
    expect(contentWrites.length).toBeGreaterThan(3);
    for (const op of writesFiles) expect(op.contentInput, op.name).toBeDefined();
    for (const op of contentWrites) {
      expect(['literal', 'diff', 'literal+diff'], op.name).toContain(op.contentInput);
    }
    // The page-content writes: both modes on the two the criterion names, the
    // literal one on create; the page writes that carry no content say so.
    expect(CATALOG.require('update_page').contentInput).toBe('literal+diff');
    expect(CATALOG.require('update_sections').contentInput).toBe('literal+diff');
    expect(CATALOG.require('create_page').contentInput).toBe('literal');
    expect(CATALOG.require('delete_page').contentInput).toBe('n/a');
    expect(CATALOG.require('move_page').contentInput).toBe('n/a');
  });

  it('the three operations that got a differential mode declare it, and the three that did not say so', () => {
    expect(CATALOG.require('update_page').contentInput).toBe('literal+diff');
    expect(CATALOG.require('update_sections').contentInput).toBe('literal+diff');
    // 0.2.43: `update_plan` joined them; 0.2.86: `update_brief` too (M43
    // `diff-mode-declared` — the brief was the named remaining consumer).
    expect(CATALOG.require('update_plan').contentInput).toBe('literal+diff');
    expect(CATALOG.require('update_brief').contentInput).toBe('literal+diff');
    for (const name of ['update_entities', 'create_patch']) {
      expect(CATALOG.require(name).contentInput, name).toBe('literal');
    }
  });

  it('rejects a declaration missing a channel cell', () => {
    const cat = new OperationCatalog();
    const broken = decl({
      channels: { internal: direct(), cli: direct(), mcp: direct() } as never,
    });
    expect(() => cat.register(broken)).toThrow(OperationCatalogError);
    expect(() => cat.register(broken)).toThrow(/no 'rest' cell/);
  });

  it('rejects a name that is not snake_case', () => {
    const cat = new OperationCatalog();
    expect(() => cat.register(decl({ name: 'getThing' }))).toThrow(/snake_case/);
    expect(() => cat.register(decl({ name: 'get__thing' }))).toThrow(/snake_case/);
    expect(() => cat.register(decl({ name: '_get' }))).toThrow(/snake_case/);
  });

  it('rejects a duplicate registration rather than silently replacing it', () => {
    const cat = new OperationCatalog();
    cat.register(decl());
    expect(() => cat.register(decl())).toThrow(/already registered/);
  });

  it('accepts an `na` cell — a declared gap is legal, an undeclared one is not', () => {
    const cat = new OperationCatalog();
    const op = cat.register(
      decl({ name: 'list_projects', channels: { internal: direct(), cli: direct(), mcp: direct(), rest: na('deferred') } }),
    );
    expect(op.channels.rest).toEqual({ kind: 'na', reason: 'deferred' });
  });
});

describe('the seeded catalog', () => {
  it('every declaration answers for all four channels', () => {
    for (const op of CATALOG.list()) {
      for (const channel of CHANNELS) {
        expect(op.channels[channel], `${op.name}.${channel}`).toBeDefined();
      }
    }
  });

  it('an `na` cell always carries a written reason', () => {
    for (const op of CATALOG.list()) {
      for (const channel of CHANNELS) {
        const cell = op.channels[channel];
        if (cell.kind === 'na') {
          expect(cell.reason.length, `${op.name}.${channel}`).toBeGreaterThan(0);
        }
      }
    }
  });

  it('declares every M39 read operation with full four-channel parity, bar the three with a recorded reason', () => {
    const M39 = [
      'describe_types',
      'list_pages',
      'get_sections',
      'search_pages',
      'search_entities',
      'list_entities',
      'get_entities',
      'list_tags',
      'find_references',
      'check_consistency',
      'resolve_identity',
    ];
    expect(M39).toHaveLength(11);
    for (const name of M39) {
      const op = CATALOG.get(name);
      expect(op, name).toBeDefined();
      expect(op!.scope).toBe('project');
      expect(op!.mediation).toBe('direct');
      expect(operationClassOf(op!)).toBe('read');
      expect(op!.sideEffects).toEqual(['none']);
      for (const channel of CHANNELS) {
        expect(op!.channels[channel].kind, `${name}.${channel}`).toBe('direct');
      }
    }
  });

  /**
   * 0.2.92 — `direct` is an expectation, not an exemption. For `internal` and
   * `mcp` it holds only with a pointable rendering: a declared tool rendering the
   * operation in that channel. A `direct` cell with none makes the row INVALID —
   * so this is a failing assertion, never a TODO list.
   *
   * Parity is operational, not nominal: one rendering may carry another name
   * (`describe_entity_type` renders `describe_types` internally), and the alias
   * is written down here rather than inferred.
   */
  it('every internal/mcp `direct` cell of an M39 row has a tool registered on its server (the whole-catalogue check is in `the catalogue against the window\'s 78 records`)', () => {
    const mcpDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../mcp');
    const declared = (file: string): Set<string> =>
      new Set(
        Array.from(fs.readFileSync(path.join(mcpDir, file), 'utf-8').matchAll(/\b(?:mcpTool|op)\(\s*\n?\s*'([a-z_]+)'/g)).map(
          (m) => m[1]!,
        ),
      );
    const external = declared('c4s-reader.ts');
    const inProcess = new Set([...declared('entity-tools.ts'), ...declared('reference-tools.ts')]);
    const INTERNAL_ALIAS: Record<string, string> = { describe_types: 'describe_entity_type' };

    const m39 = [...external];
    expect(m39).toHaveLength(15);
    const invalid: string[] = [];
    for (const name of m39) {
      const op = CATALOG.require(name);
      if (op.channels.internal.kind === 'direct' && !inProcess.has(INTERNAL_ALIAS[name] ?? name)) {
        invalid.push(`${name}.internal`);
      }
      if (op.channels.mcp.kind === 'direct' && !external.has(name)) invalid.push(`${name}.mcp`);
      if (op.channels.internal.kind === 'na' && inProcess.has(name)) invalid.push(`${name}.internal says n/a but renders`);
    }
    expect(invalid).toEqual([]);
  });

  /**
   * 0.2.92 — `overview` has no `internal` rendering, and that is a decision: the
   * prompt carries roots, active types and tooling statically, and record counts
   * are `list_entities({ mode: 'count' })`. The two M39 `n/a` cells have
   * disjoint reasons — one channel each.
   */
  it('`overview` declares its internal gap rather than claiming parity', () => {
    const op = CATALOG.require('overview');
    expect(op.channels.internal.kind).toBe('na');
    expect((op.channels.internal as { reason: string }).reason).toContain("list_entities({ mode: 'count' })");
    expect(op.channels.cli.kind).toBe('direct');
    expect(op.channels.mcp.kind).toBe('direct');
    expect(op.channels.rest.kind).toBe('direct');

    const m39NaCells = ['overview', 'get_page_outline', 'get_page'].flatMap((name) =>
      CHANNELS.filter((ch) => CATALOG.require(name).channels[ch].kind === 'na').map((ch) => `${name}.${ch}`),
    );
    expect(m39NaCells).toEqual(['overview.internal', 'get_page_outline.rest', 'get_page.rest']);
  });

  /**
   * 2.1.6 — the structured `get_page` has no REST rendering: `GET /api/pages/:rootId/*`
   * is M02's raw read for the editor (`page-detail`), not a transport over it.
   */
  it('`get_page` declares its REST gap, naming the editor route it is not', () => {
    const op = CATALOG.require('get_page');
    expect(op.channels.internal.kind).toBe('direct');
    expect(op.channels.cli.kind).toBe('direct');
    expect(op.channels.mcp.kind).toBe('direct');
    expect(op.channels.rest.kind).toBe('na');
    expect((op.channels.rest as { reason: string }).reason).toContain('/api/pages/:rootId/*');
    // 2.1.26 — the record's `powody.rest`: M02's raw read for the editor, the file byte for byte with `hash`.
    expect((op.channels.rest as { reason: string }).reason).toContain('M02');
    expect((op.channels.rest as { reason: string }).reason).toContain('`hash`');
  });

  /**
   * 0.2.59 — `get_page_outline` is the one M39 read that does NOT claim parity, and
   * the gap is a decision rather than a backlog item.
   *
   * Asserted as its own case rather than dropped from the list above, because
   * "absent from a roster" and "declared n/a with a reason" are different states and
   * only the second is a contract. The reason has to be there too: an empty `n/a` is
   * exactly the unexplained gap the four-channel rule exists to prevent.
   */
  it('`get_page_outline` declares its REST gap rather than claiming parity', () => {
    const op = CATALOG.require('get_page_outline');
    expect(op.channels.internal.kind).toBe('direct');
    expect(op.channels.cli.kind).toBe('direct');
    expect(op.channels.mcp.kind).toBe('direct');
    expect(op.channels.rest.kind).toBe('na');
    expect(op.channels.rest).toHaveProperty('reason');
    // `GET /api/sections` is the route the reason is ABOUT — it stays M06's own
    // semantics, and the cell says so rather than pointing at a route to build.
    expect((op.channels.rest as { reason: string }).reason).toContain('/api/sections');
  });

  /**
   * `find_references` used to declare `ENTITY_NOT_FOUND` / `MISSING_TARGET`,
   * and neither is reachable: `discovery/ops/references.ts` raises
   * `INVALID_ARGUMENT` for a missing `target`, a missing page key or an
   * unknown `rootId`, and `INVALID_TYPE` for an unknown entity type. A target
   * nothing cites is a SUCCESS with `total: 0`, which is why no `*_NOT_FOUND`
   * belongs on this operation at all — declaring one tells an agent to expect
   * an error where it will get an empty list.
   */
  it('declares only the error codes find_references can actually raise', () => {
    const op = CATALOG.get('find_references');
    expect(op).toBeDefined();
    // Exactly the shared read-operation set — no per-operation additions.
    // 0.2.77 — `INDEX_STALE` joins that shared set: `find_references` reads the
    // M14 link map, and its backref answer is exactly the kind a caller writes
    // against (rename-sync rewrites every page in it).
    // 0.2.86 — `INDEX_NOT_MATERIALIZED` is internal-only and no longer declared.
    expect([...op!.errorCodes].sort()).toEqual([
      'INDEX_STALE',
      'INVALID_ARGUMENT',
      'INVALID_TYPE',
    ]);
    expect(op!.errorCodes).not.toContain('ENTITY_NOT_FOUND');
    expect(op!.errorCodes).not.toContain('MISSING_TARGET');
  });

  /**
   * 2.1.26 — the record `get-field-content` (M39): one generic core operation,
   * rendered `direct` on all four channels. Its internal rendering is the
   * `entity-tools` tool (`entity-tools-get-field-content`), its mcp rendering
   * the external reader's own tool (`c4s-reader-get-field-content`); `cli` is
   * `c4s get-field-content`. `kodyBledow` is declared once each.
   */
  it('[entity:get-field-content] get_field_content is declared as its record says: project, direct on every channel, no effects, idempotent, four codes once each', () => {
    const op = CATALOG.require('get_field_content');
    expect(op.name).toBe('get_field_content');
    expect(op.scope).toBe('project');
    expect(op.mediation).toBe('direct');
    expect(operationClassOf(op)).toBe('read');
    for (const channel of CHANNELS) expect(op.channels[channel].kind, channel).toBe('direct');
    expect(op.sideEffects).toEqual(['none']);
    expect(op.idempotent).toBe(true);
    // `opisTresci: n/d` — no file is written, so no content-input mode is declared.
    expect(op.contentInput).toBeUndefined();
    // Addressing `(type, slug, field)`, one field of one entity per call.
    expect(Object.keys(op.inputSchema).sort()).toEqual(['field', 'slug', 'type']);
    // `error-code-once`: the list carries no duplicate…
    expect(new Set(op.errorCodes).size).toBe(op.errorCodes.length);
    // …and is exactly the record's `kodyBledow`.
    expect([...op.errorCodes].sort()).toEqual(['ENTITY_NOT_FOUND', 'INDEX_STALE', 'INVALID_ARGUMENT', 'INVALID_TYPE']);

    // `narzedzia`: each agentic `direct` cell names a registered tool.
    const mcpDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../mcp');
    const toolsIn = (file: string): string[] =>
      Array.from(fs.readFileSync(path.join(mcpDir, file), 'utf-8').matchAll(/\b(?:mcpTool|op)\(\s*\n?\s*'([a-z_]+)'/g)).map(
        (m) => m[1]!,
      );
    // internal → entity-tools-get-field-content; mcp → c4s-reader-get-field-content. One each.
    expect(toolsIn('entity-tools.ts').filter((n) => n === 'get_field_content')).toHaveLength(1);
    expect(toolsIn('c4s-reader.ts').filter((n) => n === 'get_field_content')).toHaveLength(1);
    // …and the row points at exactly those two renderings.
    expect(op.renderings).toEqual({ internal: ['entity-tools.get_field_content'], mcp: ['c4s-reader.get_field_content'] });
  });

  it('every class derived from a row\'s cell is one the profile registry knows', () => {
    for (const op of CATALOG.list()) {
      const cls = operationClassOf(op);
      if (cls !== undefined) expect(KNOWN_OPERATION_CLASSES).toContain(cls);
    }
  });

  /**
   * 2.2.8 — every host row carries its `przedmiot` and `dzialanie` (the gate
   * needs a cell), filled per operation by the record table (brief §4.2,
   * `operation-cells.ts`), and no row names a companion that is not a
   * registered dispatch.
   */
  it('[section:g8adono9] [section:1bym2p10] the host catalog audits without missing-przedmiot, missing-dzialanie or companion findings', () => {
    expect(auditCatalog(CATALOG)).toEqual([]);
  });

  /**
   * 2.2.8 (brief §4.2, M43 `1bym2p10`) — the companion reads and lists name
   * the dispatching operation they serve, and every other row names none.
   */
  it('[section:1bym2p10] the companion operations of the full catalog: get_run → run_remote, list_patches and list_plans → spawn_child_turn, get_run_overview → run_workflow; 2.2.47: get_command_output → run_command', () => {
    const companions = Object.fromEntries(
      CATALOG.list()
        .filter((op) => op.towarzyszy !== null)
        .map((op) => [op.name, op.towarzyszy]),
    );
    expect(companions).toEqual({
      get_run: 'run_remote',
      list_patches: 'spawn_child_turn',
      list_plans: 'spawn_child_turn',
      get_run_overview: 'run_workflow',
      get_command_output: 'run_command',
    });
    for (const dispatcher of Object.values(companions)) {
      expect(CATALOG.require(dispatcher!).dzialanie, dispatcher!).toBe('dispatch');
    }
  });

  /**
   * 2.2.8 (L3 `g8adono9`, M43 `l3route0`) — the read-effect rule holds on the
   * full catalog: a `read` row declares only `none` or a derived-index `db`.
   */
  it('[section:g8adono9] every read row of the full catalog declares only the effect none or a derived-index db', () => {
    for (const op of CATALOG.list()) {
      if (op.dzialanie !== 'read') continue;
      for (const effect of op.sideEffects) expect(['none', 'db'], `${op.name}: ${effect}`).toContain(effect);
    }
  });

  it('[section:l3route0] the host catalog knows seven classes: `turn` is split into `transagent` and `runs`', () => {
    expect([...KNOWN_OPERATION_CLASSES].sort()).toEqual(['brief', 'peer', 'plan', 'read', 'runs', 'transagent', 'write']);
    expect(KNOWN_OPERATION_CLASSES as readonly string[]).not.toContain('turn');
  });

  it('[entity:list-projects] `list_projects` is workspace-scoped and rendered directly on rest (GET /api/workspace/projects)', () => {
    const op = CATALOG.require('list_projects');
    expect(op.scope).toBe('workspace');
    expect(op.channels.rest).toEqual(direct());
  });

  it('`create_patch` is not idempotent — two filings of one drift are two files', () => {
    expect(CATALOG.require('create_patch').idempotent).toBe(false);
  });

  it('`abort_turn` IS idempotent — aborting a thread with no live turn is a no-op', () => {
    expect(CATALOG.require('abort_turn').idempotent).toBe(true);
  });
});

describe('context profiles', () => {
  it('an external connection with no profile named gets `chat`', async () => {
    const { DEFAULT_PROFILE } = await import('./profiles.js');
    expect(DEFAULT_PROFILE).toBe('chat');
  });

  it('[ac:ac-profil-patch-w-kanale-mcp-daje-ten-sa] `patch` admits exactly what `chat` admits', () => {
    expect([...PROFILES.patch.operationClasses].sort()).toEqual([...PROFILES.chat.operationClasses].sort());
  });

  it('[ac:ac-profil-pages-reader-w-kanale-mcp-wyst] `pages_reader` admits reads only — plan reads included — and nothing that writes (a plan neither) or delegates', () => {
    expect(profileAdmits('pages_reader', CATALOG.require('get_page'))).toBe(true);
    expect(profileAdmits('pages_reader', CATALOG.require('get_plan'))).toBe(true);
    // 2.2.18 (M12 `ecawzsbr`, M02 `6exnmup9`): the row's `self` is `*:read` only.
    expect(profileAdmits('pages_reader', CATALOG.require('create_plan'))).toBe(false);
    expect(profileAdmits('pages_reader', CATALOG.require('update_plan'))).toBe(false);
    expect(profileAdmits('pages_reader', CATALOG.require('create_entities'))).toBe(false);
    expect(profileAdmits('pages_reader', CATALOG.require('tag_entity'))).toBe(false);
    // The recursion guard is a property of the profile, so no channel routes around it.
    expect(profileAdmits('pages_reader', CATALOG.require('ask'))).toBe(false);
    expect(profileAdmits('pages_reader', CATALOG.require('abort_turn'))).toBe(false);
  });

  it('[section:t6h0l0p3] the `codebase_chat` profile (2.1.151: replaces the retired `brief`) admits by its `self` cells — reads, brief writes, skill writes; no plan, no turn', () => {
    expect(Object.keys(PROFILES)).not.toContain('brief');
    expect([...PROFILES.codebase_chat.operationClasses].sort()).toEqual(['brief', 'peer', 'read', 'write']);
    expect(profileAdmits('codebase_chat', CATALOG.require('get_brief'))).toBe(true);
    expect(profileAdmits('codebase_chat', CATALOG.require('create_brief'))).toBe(true);
    expect(profileAdmits('codebase_chat', CATALOG.require('list_entities'))).toBe(true);
    // 2.2.8 (M77 `nwxg2305`): a connection profile counts `self` only —
    // `patches:write` and `consultations:dispatch` are in the row's `others`.
    expect(profileAdmits('codebase_chat', CATALOG.require('create_patch'))).toBe(false);
    expect(profileAdmits('codebase_chat', CATALOG.require('ask'))).toBe(false);
    expect(profileAdmits('codebase_chat', CATALOG.require('create_plan'))).toBe(false);
    expect(profileAdmits('codebase_chat', CATALOG.require('spawn_child_turn'))).toBe(false);
  });

  it('[section:pj3hrslu] [section:g6kq8zug] 2.1.134: the `brief_implementation` profile admits `read`, `write` and `brief` — the code writes by the class `write` of their records, `create_patch` and `mark_brief_implemented` by `brief`', () => {
    expect([...PROFILES.brief_implementation.operationClasses].sort()).toEqual(['brief', 'read', 'write']);
    for (const name of ['write_code_file', 'smart_replace', 'move_code_file', 'delete_code_file']) {
      expect(operationClassOf(CATALOG.require(name)), name).toBe('write');
      expect(profileAdmits('brief_implementation', CATALOG.require(name)), name).toBe(true);
    }
    // 2.2.8: `create_patch` (`patches:write`) is not in the row's `self`.
    expect(profileAdmits('brief_implementation', CATALOG.require('create_patch'))).toBe(false);
    expect(profileAdmits('brief_implementation', CATALOG.require('mark_brief_implemented'))).toBe(true);
    expect(profileAdmits('brief_implementation', CATALOG.require('get_code_file'))).toBe(true);
    // No `transagent`, `runs`, `plan` or `peer`: a node thread founds no turn and consults no peer.
    expect(profileAdmits('brief_implementation', CATALOG.require('spawn_child_turn'))).toBe(false);
    expect(profileAdmits('brief_implementation', CATALOG.require('ask'))).toBe(false);
    expect(profileAdmits('brief_implementation', CATALOG.require('create_plan'))).toBe(false);
    // 2.2.10 (M43 `p3th8bt4`, M44 `3f5ej79s`): the command tools and get_dependencies
    // have their rows — a host tool without one would have no cell.
    expect(operationClassOf(CATALOG.require('list_commands'))).toBe('read');
    expect(operationClassOf(CATALOG.require('get_dependencies'))).toBe('read');
    expect(operationClassOf(CATALOG.require('run_command'))).toBe('write');
    for (const name of ['list_commands', 'run_command', 'get_dependencies']) {
      expect(profileAdmits('brief_implementation', CATALOG.require(name)), name).toBe(true);
    }
  });

  it('[entity:get-dependencies] 2.2.18: the description of get_dependencies says it has no refusal state — no pin takes the tool out of the turn — and no error code of the record carries a refusal for a missing pin', () => {
    const NO_REFUSAL = 'Operacja nie ma stanu, w którym odmawia: brak przypięcia zdejmuje narzędzie z tury, zamiast dawać odmowę.';
    const record = SPEC_OPERATION_RECORDS.find((r) => r.slug === 'get-dependencies')!;
    const op = CATALOG.require('get_dependencies');
    expect(record.zachowanie).toContain(NO_REFUSAL);
    expect(op.summary).toBe(record.podsumowanie);
    expect(record.kodyBledow).toEqual(['n/d']);
    expect(op.errorCodes).toEqual([]);
    // The row's description in core-operations.ts carries the same sentence.
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = fs.readFileSync(path.join(here, 'core-operations.ts'), 'utf8');
    const doc = src.slice(0, src.indexOf('function registerImplementationToolOperations('));
    expect(doc.slice(doc.lastIndexOf('/**')).replace(/\s*\n\s*\*\s*/g, ' ')).toContain(NO_REFUSAL);
  });

  it('[entity:run-command] 2.2.47: the row of run_command takes `id` and optional `args`, refuses with COMMAND_NOT_AVAILABLE, INVALID_ARGUMENT and COMMAND_SHELL_UNAVAILABLE, and its `echo-free` rule excludes `run`', () => {
    const record = SPEC_OPERATION_RECORDS.find((r) => r.slug === 'run-command')!;
    const op = CATALOG.require('run_command');
    expect(Object.keys(op.inputSchema)).toEqual(['id', 'args']);
    expect(op.inputSchema.args!.safeParse(undefined).success).toBe(true);
    expect(op.inputSchema.args!.safeParse({ files: ['a.ts', 'b.ts'], mode: 'x' }).success).toBe(true);
    expect(op.inputSchema.args!.safeParse({ n: 1 }).success).toBe(false);
    expect(op.errorCodes).toEqual(['COMMAND_NOT_AVAILABLE', 'INVALID_ARGUMENT', 'COMMAND_SHELL_UNAVAILABLE']);
    expect(record.kodyBledow).toEqual(op.errorCodes);
    const echoFree = record.reguly.find((r) => r.id === 'echo-free') as { id: string; wykluczenie?: string } | undefined;
    expect(echoFree?.wykluczenie).toMatch(/^`run` jest jedynym echem wejścia/);
  });

  it('[entity:get-command-output] 2.2.47: the row of get_command_output is the companion read of run_command — commands:read, internal only, idempotent, no effects, codes COMMAND_OUTPUT_NOT_AVAILABLE and INVALID_ARGUMENT, input executionId + the text-read core\'s parameters, no hash', () => {
    const op = CATALOG.require('get_command_output');
    expect([op.przedmiot, op.dzialanie, op.towarzyszy]).toEqual(['commands', 'read', 'run_command']);
    expect(operationClassOf(op)).toBe('read');
    expect(op.scope).toBe('project');
    expect(op.idempotent).toBe(true);
    expect(op.sideEffects).toEqual(['none']);
    expect(op.errorCodes).toEqual(['COMMAND_OUTPUT_NOT_AVAILABLE', 'INVALID_ARGUMENT']);
    expect(Object.keys(op.inputSchema)).toEqual(['executionId', 'range', 'regex', 'query', 'limit', 'offset']);
    expect(op.channels.internal.kind).toBe('direct');
    for (const channel of ['cli', 'mcp', 'rest'] as const) expect(op.channels[channel].kind, channel).toBe('na');
    expect(op.renderings).toEqual({ internal: ['implementation-tools.get_command_output'] });
    expect(profileAdmits('brief_implementation', op)).toBe(true);
  });

  it('[entity:list-commands] 2.2.18: the description of list_commands says it has no refusal state — an empty set is an empty list and no granted set takes the tool out of the turn — and no error code of the record carries a refusal', () => {
    const NO_REFUSAL = 'a brak przyznanego zestawu zdejmuje narzędzie z tury, więc operacja nie ma stanu, w którym odmawia.';
    const record = SPEC_OPERATION_RECORDS.find((r) => r.slug === 'list-commands')!;
    const op = CATALOG.require('list_commands');
    expect(record.zachowanie).toContain('Pusty zestaw daje pustą listę, nie odmowę, ' + NO_REFUSAL);
    expect(op.summary).toBe(record.podsumowanie);
    expect(record.kodyBledow).toEqual(['n/d']);
    expect(op.errorCodes).toEqual([]);
    // The row's description in core-operations.ts carries the same sentence.
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = fs.readFileSync(path.join(here, 'core-operations.ts'), 'utf8');
    const doc = src.slice(0, src.indexOf('function registerImplementationToolOperations('));
    expect(doc.slice(doc.lastIndexOf('/**')).replace(/\s*\n\s*\*\s*/g, ' ')).toContain(NO_REFUSAL);
  });

  it('[entity:validate-result] 2.2.18: the description of validate_result says it has no refusal state — a draft against the schema is the result and no pin takes the tool out of the turn — and no error code of the record carries a refusal', () => {
    const NO_REFUSAL = 'a brak przypięcia zdejmuje narzędzie z tury, więc operacja nie ma stanu, w którym odmawia.';
    const record = SPEC_OPERATION_RECORDS.find((r) => r.slug === 'validate-result')!;
    const op = CATALOG.require('validate_result');
    expect(record.zachowanie).toContain('Szkic niezgodny ze schematem jest wynikiem operacji, a nie odmową, ' + NO_REFUSAL);
    expect(op.summary).toBe(record.podsumowanie);
    expect(record.kodyBledow).toEqual(['n/d']);
    expect(op.errorCodes).toEqual([]);
    expect(op.sideEffects).toEqual(['none']);
    expect(op.idempotent).toBe(true);
    // The row's description in core-operations.ts carries the same sentence.
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = fs.readFileSync(path.join(here, 'core-operations.ts'), 'utf8');
    const doc = src.slice(0, src.indexOf("name: 'validate_result',"));
    expect(doc.slice(doc.lastIndexOf('/**')).replace(/\s*\n\s*\*\s*/g, ' ')).toContain(NO_REFUSAL);
  });

  it('[section:ecawzsbr] 2.2.8: the server set of an external connection is DERIVED from the profile\'s cells over the operations the `mcp` channel renders', () => {
    // A server is mounted when an operation the `mcp` channel renders on it
    // passes the profile's `self`. `brief-tools`, `transagent-tools`,
    // `run-tools` and `spec-skill-tools` render nothing in `mcp`; `ask`
    // (`c4s-tools`) needs `consultations:dispatch` in `self`, which no row has.
    expect(mcpServerSetForProfile('chat')).toEqual({
      planTools: true,
      briefTools: false,
      c4sTools: false,
      transagentTools: false,
      runTools: false,
      specSkillTools: false,
    });
    expect(mcpServerSetForProfile('codebase_chat')).toEqual({
      planTools: true,
      briefTools: false,
      c4sTools: false,
      transagentTools: false,
      runTools: false,
      specSkillTools: false,
    });
    expect(mcpServerSetForProfile('patch')).toEqual(mcpServerSetForProfile('chat'));
    // A project without `plans`: the plan tools fail the Capability Model.
    expect(mcpServerSetForProfile('chat', { capabilities: new Set(['pages']) }).planTools).toBe(false);
    expect(mcpServerSetForProfile('pages_reader')).toEqual({
      planTools: true,
      briefTools: false,
      c4sTools: false,
      transagentTools: false,
      runTools: false,
      specSkillTools: false,
    });
  });

  it('[section:ecawzsbr] 2.1.121: no profile carries the explicit brief-target switch — the `mcp` channel has no `brief` row and no threadless brief mount', () => {
    for (const p of Object.keys(PROFILES) as Array<keyof typeof PROFILES>) {
      expect(PROFILES[p], p).not.toHaveProperty('requiresExplicitBriefTarget');
    }
    for (const name of ['get_brief', 'update_brief', 'list_brief_versions', 'get_brief_version']) {
      const op = CATALOG.require(name);
      expect(op.channels.mcp.kind, name).toBe('na');
      expect(op.renderings?.mcp ?? [], name).toEqual([]);
    }
  });
});

describe('idempotence declarations', () => {
  /**
   * 0.2.86 — this row said `true` while the handler said otherwise, and the
   * declaration is what a caller plans a retry against.
   */
  it('delete_entities is NOT idempotent — an absent slug fails its item', () => {
    expect(CATALOG.require('delete_entities').idempotent).toBe(false);
    expect(CATALOG.require('delete_entities').summary).toMatch(/brokenReferences/);
    // Its neighbours are unaffected: an update of an existing row is a no-op
    // when nothing changed, a create always conflicts on a duplicate slug.
    expect(CATALOG.require('update_entities').idempotent).toBe(true);
    expect(CATALOG.require('create_entities').idempotent).toBe(false);
  });
});

describe('the profile gate', () => {
  it('[ac:ac-operacja-spoza-profilu-polaczenia-nie] withholds the entity write tools from `ask` — the peer that used to get them', () => {
    // The real entity-tools surface. Before 0.2.13 `ask` was handed all seven and
    // held back only by forced plan mode, which does not apply to MCP.
    const entityTools = [
      'create_entities',
      'get_entities',
      'update_entities',
      'delete_entities',
      'list_entities',
      'search_entities',
      'describe_entity_type',
    ].map((name) => ({ name, description: '', inputSchema: {}, handler: async () => ({}) }));

    // `describe_entity_type` has no row of its own name: it resolves to the
    // `describe_types` record through its declared rendering, which needs the server.
    expect(withheldTools('pages_reader', entityTools, { server: 'entity-tools' }).sort()).toEqual([
      'create_entities',
      'delete_entities',
      'update_entities',
    ]);
    // `chat` loses nothing.
    expect(withheldTools('chat', entityTools, { server: 'entity-tools' })).toEqual([]);
  });

  it('[section:3f5ej79s] does not admit an undeclared tool on a HOST-owned server', () => {
    // 2.2.10 (M43 `p3th8bt4`, M44 `3f5ej79s`): every host tool has an operation
    // record, and a host tool without one has no cell, so no profile admits it.
    //
    // "Undeclared" means no record at all — neither a row of the tool's name nor
    // a row whose declared renderings name it (2.1.83, M44): a fixture name.
    expect(CATALOG.has('zz_fixture_host_probe')).toBe(false);
    for (const profile of Object.keys(PROFILES) as Array<keyof typeof PROFILES>) {
      expect(toolAdmittedByProfile(profile, 'zz_fixture_host_probe', { server: 'transagent-tools' }), profile).toBe(false);
    }

    // `runTransagent` is the TOOL name, and stays without a row of its own name on
    // purpose: the OPERATION it renders is `spawn_child_turn` (2.1.26 — its
    // `renderings`). Since 2.1.83 that rendering IS its record in the gate, so it
    // is no longer an undeclared pass-through: `transagent`, which `codebase_chat` withholds
    // (and `codebase_chat` never mounts `transagent-tools` anyway).
    expect(CATALOG.has('runTransagent')).toBe(false);
    expect(toolAdmittedByProfile('codebase_chat', 'runTransagent', { server: 'transagent-tools' })).toBe(false);
    expect(toolAdmittedByProfile('chat', 'runTransagent', { server: 'transagent-tools' })).toBe(true);
  });

  it('declares run_turn, reached internally via spawn_child_turn, whose rendering is the differently-named runTransagent', () => {
    /**
     * 0.2.15. The spec has always called this operation `run_turn`; the code has
     * always called its one rendering `runTransagent`, and the catalog knew
     * neither — so the gate took the permissive branch for it, which makes an
     * omission indistinguishable from a decision. 2.1.26: the `run-turn` record
     * has `mcp: n/a` — an external connection is not a turn — and the tool is
     * recorded as the rendering of `spawn_child_turn`, the `via` target.
     */
    const row = CATALOG.require('run_turn');
    expect(operationClassOf(row)).toBe('transagent');
    expect(row.idempotent).toBe(false);
    expect(row.channels.mcp.kind).toBe('na');
    expect(CATALOG.require('spawn_child_turn').renderings).toEqual({ internal: ['transagent-tools.runTransagent'] });
    // 0.2.87 (M46): internally a turn run is reached only by spawning a child thread.
    expect(row.channels.internal).toMatchObject({ kind: 'via', operation: 'spawn_child_turn' });
    const spawn = CATALOG.require('spawn_child_turn');
    expect(spawn.mediation).toBe('agent-mediated');
    expect(spawn.channels.internal.kind).toBe('direct');
    expect([spawn.channels.cli.kind, spawn.channels.mcp.kind, spawn.channels.rest.kind]).toEqual(['na', 'na', 'na']);
    expect(spawn.sideEffects).toEqual(['file', 'db', 'ui-notify']);
    // 0.2.107: a child stopped by its own idle clock (or its parent's) ends IDLE_TIMEOUT.
    expect(spawn.errorCodes).toEqual(expect.arrayContaining(['TIMEOUT', 'IDLE_TIMEOUT', 'ABORTED']));
    // 2.1.193: every call runs a new turn — never idempotent — and a continuation
    // (in the same delegated thread) is refused while its thread is busy or its config changed.
    expect(spawn.idempotent).toBe(false);
    expect(spawn.errorCodes).toEqual(expect.arrayContaining(['STREAM_IN_PROGRESS', 'RESUME_CONFIG_LOCKED']));
    // No CLI and no REST door: a delegated turn is dispatched from inside a turn.
    expect(row.channels.cli.kind).toBe('na');
    expect(row.channels.rest.kind).toBe('na');
    // The guard is stateful, not hash-based — there is no expectedHash for
    // "a turn is already running".
    expect(row.errorCodes).toContain('STREAM_IN_PROGRESS');
  });

  it('withholds the release WRITES from every read-only profile', () => {
    /**
     * `release-tools` is host-owned, so the pass-through above applied to it —
     * and it mounts on `ask` (row `Serwery: pula`) and on `brief`
     * (row `Serwery` names it), the two profiles built to be unable to
     * mutate the specification. `release_create` stamps every unreleased
     * version row and makes a git commit; `release_update` renames the latest
     * release and can sweep the queue into it. Both were reachable from a
     * consulted peer and from a brief-authoring turn.
     *
     * That the gate's default was permissive here is not the bug — the reason
     * for it is stated in `profile-gate.ts` and holds. The bug is that nobody
     * had written the row, which is precisely the condition the default assumes
     * is temporary.
     *
     * 0.2.13 makes it urgent rather than theoretical: the MCP config entry
     * claude4spec generates for every project asks for `?profile=ask`, so that
     * consulted peer is now every editor the user opens.
     */
    const releaseTools = [
      'release_list',
      'release_show',
      'release_diff',
      'release_create',
      'release_update',
    ].map((name) => ({ name, description: '', inputSchema: {}, handler: async () => ({}) }));

    // 2.1.151: `brief` is retired; its successor `codebase_chat` admits `write`, so `pages_reader`
    // (2.1.176; formerly `ask`) is the read-only profile here.
    for (const profile of ['pages_reader'] as const) {
      expect(withheldTools(profile, releaseTools).sort(), profile).toEqual([
        'release_create',
        'release_update',
      ]);
    }
    // The readers survive — they are what these profiles mount release-tools for.
    expect(withheldTools('chat', releaseTools)).toEqual([]);
    expect(withheldTools('patch', releaseTools)).toEqual([]);
  });

  it('[ac:ac-crud-stron-dziala-przez-ui-i-wbudowane-n] withholds the whole page write path from a read-only profile', () => {
    /**
     * 0.2.13 item 28. `page-tools` is host-owned, so without these rows the
     * gate's permissive default would hand a consulted peer — and, through the
     * generated MCP config entry, every editor the user opens — the ability to
     * overwrite any page in the specification it was asked a question about.
     *
     * The whole server, not a subset: unlike `release-tools`, every operation on
     * it writes, so `ask` and `brief` are left with nothing and the server is
     * dropped rather than mounted empty.
     */
    const pageTools = ['create_page', 'update_page', 'delete_page', 'move_page', 'update_sections'].map((name) => ({
      name,
      description: '',
      inputSchema: {},
      handler: async () => ({}),
    }));

    for (const profile of ['pages_reader'] as const) {
      expect(withheldTools(profile, pageTools).sort(), profile).toEqual([
        'create_page',
        'delete_page',
        'move_page',
        'update_page',
        'update_sections',
      ]);
    }
    // The profiles that author a specification keep all five.
    expect(withheldTools('chat', pageTools)).toEqual([]);
    expect(withheldTools('patch', pageTools)).toEqual([]);
  });

  it('[ac:ac-operacja-spoza-profilu-polaczenia-nie] withholds a PLUGIN\'s declared write tools from `ask`', () => {
    // The real spreadsheet-tools surface, with the classes its envelope
    // declares (2.1.78: the plugin's `mcpTool(..., operationClass)`, not a host
    // catalog row). Six of these eight mutate a specification.
    const reads = new Set(['get_overview', 'get_range']);
    const spreadsheet = [
      'get_overview',
      'get_range',
      'set_cell',
      'set_range',
      'insert_row',
      'insert_column',
      'delete_row',
      'delete_column',
    ].map((name) => ({
      name,
      description: '',
      inputSchema: {},
      handler: async () => ({}),
      operationClass: (reads.has(name) ? 'read' : 'write') as 'read' | 'write',
    }));

    expect(withheldTools('pages_reader', spreadsheet, { plugin: true }).sort()).toEqual([
      'delete_column',
      'delete_row',
      'insert_column',
      'insert_row',
      'set_cell',
      'set_range',
    ]);
    // The declared reads survive on a base envelope; a bare NAME carries no
    // declaration, so on a plugin server it is a write.
    expect(toolAdmittedByProfile('pages_reader', spreadsheet[0]!, { plugin: true })).toBe(true);
    expect(toolAdmittedByProfile('pages_reader', 'get_overview', { plugin: true })).toBe(false);
    // A project-local overlay's declaration is not trusted.
    expect(withheldTools('pages_reader', spreadsheet, { plugin: true, overlay: true })).toHaveLength(8);
    // `chat` admits writes, so it loses nothing.
    expect(withheldTools('chat', spreadsheet, { plugin: true })).toEqual([]);
  });

  it('fails CLOSED on an UNDECLARED plugin tool for a profile that admits no writes', () => {
    // The case the catalog cannot enumerate in advance: a plugin published
    // tomorrow. Guessing "probably a read" is what made this a hole.
    const unknown = [{ name: 'obliterate_everything', description: '', inputSchema: {}, handler: async () => ({}) }];
    expect(withheldTools('pages_reader', unknown, { plugin: true })).toEqual(['obliterate_everything']);
    // …but a write-admitting profile still gets it; the same tool on a
    // host-owned server has no record, so no profile admits it (2.2.10, M44 `3f5ej79s`).
    expect(withheldTools('chat', unknown, { plugin: true })).toEqual([]);
    // 2.1.151: `codebase_chat` admits `write`, so it is a write-admitting profile too.
    expect(withheldTools('codebase_chat', unknown, { plugin: true })).toEqual([]);
    expect(withheldTools('pages_reader', unknown)).toEqual(['obliterate_everything']);
    expect(withheldTools('chat', unknown)).toEqual(['obliterate_everything']);
  });

  it('derives plugin server names the same way the host mounts them', () => {
    expect([...pluginServerNamesFor(['spreadsheet', 'endpoint'])].sort()).toEqual([
      'endpoint-tools',
      'spreadsheet-tools',
    ]);
  });
});

describe('envelope and error taxonomy', () => {
  it('serializes success into a single text block', () => {
    expect(toolSuccess({ a: 1 })).toEqual({ content: [{ type: 'text', text: '{"a":1}' }] });
  });

  it('marks errors with isError and carries the code inside the payload', () => {
    const env = toolError('NOT_FOUND', 'no such page', 'try list_pages');
    expect(env.isError).toBe(true);
    expect(JSON.parse(env.content[0]!.text)).toEqual({
      error: 'no such page',
      code: 'NOT_FOUND',
      hint: 'try list_pages',
    });
  });

  it('maps the shared codes onto HTTP without inventing new ones', () => {
    expect(httpStatusForCode('INVALID_TYPE')).toBe(404);
    expect(httpStatusForCode('BRIEF_NOT_FOUND')).toBe(404);
    expect(httpStatusForCode('THREAD_NOT_FOUND')).toBe(404);
    expect(httpStatusForCode('PATCH_WRITE_FAILED')).toBe(500);
    expect(httpStatusForCode('VALIDATION')).toBe(400);
    // Unknown ⇒ client error, never a 500 the caller cannot act on.
    expect(httpStatusForCode('SOMETHING_NOBODY_DECLARED')).toBe(400);
  });

  it('a thrown DomainError gets the same status as the tool proxy gives the same code', async () => {
    /**
     * The shared table's own comment claims "the two paths out of the same
     * failure now agree". They did not: `routes/errors.ts` read only
     * `STATUS_FOR_CODE`, so a `DomainError` carrying a code that lives ONLY in
     * the discovery table flattened to 400 while the identical code raised
     * through `entities-router`'s proxy — which does call `httpStatusForCode` —
     * answered 404/409/503. And `DomainError('INTERNAL')`, what
     * `decodeToolFailure` yields for a crashed plugin handler, reported a server
     * fault as a malformed request, so a client's 4xx/5xx branch did the wrong
     * thing twice: no retry, no escalation.
     */
    const express = (await import('express')).default;
    const request = (await import('supertest')).default;
    const { errorHandler } = await import('../routes/errors.js');
    const { DomainError } = await import('../services/tags.js');

    const app = express();
    app.get('/boom/:code', (req, _res, next) => next(new DomainError(req.params.code!, 'x')));
    app.use(errorHandler);

    for (const [code, status] of [
      ['ENTITY_NOT_FOUND', 404],
      ['PAGE_NOT_FOUND', 404],
      ['INVALID_TYPE', 404],
      ['INTERNAL', 500],
      ['VALIDATION', 400],
    ] as const) {
      const res = await request(app).get(`/boom/${code}`);
      expect(res.status, code).toBe(status);
      expect(res.status, code).toBe(httpStatusForCode(code));
    }

    /**
     * The one code the shared resolver must NOT decide here. Dispatch in
     * `routes/errors.ts` is by error CLASS on purpose: `SECTION_NOT_FOUND` is 404
     * when the discovery core cannot ADDRESS a section and 400 when a domain
     * write is malformed about one. `httpStatusForCode` prefers the discovery
     * table, so handing this branch to it wholesale would collapse the two.
     */
    expect((await request(app).get('/boom/SECTION_NOT_FOUND')).status).toBe(400);
    expect(httpStatusForCode('SECTION_NOT_FOUND')).toBe(404);
  });
});

/**
 * 2.1.26 — the fourteen M39/M19 read rows against their `spec-operation` records
 * (`check-consistency` … `search-pages`): canonical name, scope, mediation,
 * the four channel cells (an `n/a` carrying the record's `powody` entry), no side
 * effects (`efekty: brak`), idempotent (`idempotencja: tak`), no content input
 * (`opisTresci: n/d`), `errorCodes` exactly the record's `kodyBledow` (each once;
 * `n/d` is the empty list), and `renderings` exactly its `narzedzia` — every
 * named tool registered on its server, every agentic `direct` cell pointing at
 * one and no `n/a` cell pointing at any.
 */
describe('the M39 read rows as their 2.1.26 records declare them', () => {
  type Kind = 'direct' | 'na';
  interface ReadRecord {
    nazwa: string;
    zasieg: 'project' | 'workspace';
    mediacja: 'direct';
    channels: Record<ChannelName, Kind>;
    powody: Partial<Record<ChannelName, string>>;
    kodyBledow: string[];
    narzedzia: Partial<Record<'internal' | 'mcp', string[]>>;
  }

  /** The tools each server actually registers — built, not grepped. */
  const registered = new Map<string, Set<string>>([
    [
      'c4s-reader',
      new Set(
        createC4sReaderServer({ reader: null, discovery: null, db: null, projectDir: null, packageVersion: 'test' }).tools.map(
          (t) => t.name,
        ),
      ),
    ],
    [
      'reference-tools',
      new Set(createReferenceToolsServer({} as unknown as ReferenceToolsDeps).tools.map((t) => t.name)),
    ],
    ['entity-tools', new Set(buildEntityTools({} as unknown as EntityToolsDeps).map((t) => t.name))],
  ]);

  function expectRecordRow(record: ReadRecord): void {
    const op = CATALOG.require(record.nazwa);
    expect(op.name).toBe(record.nazwa);
    expect(op.scope).toBe(record.zasieg);
    expect(op.mediation).toBe(record.mediacja);
    expect(operationClassOf(op)).toBe('read');
    for (const channel of CHANNELS) {
      const cell = op.channels[channel];
      expect(cell.kind, `${record.nazwa}.${channel}`).toBe(record.channels[channel]);
      if (cell.kind === 'na') expect(cell.reason, `${record.nazwa}.${channel} reason`).toBe(record.powody[channel]);
    }
    expect(op.sideEffects).toEqual(['none']);
    expect(op.idempotent).toBe(true);
    expect(op.contentInput).toBeUndefined();
    // `error-code-once`, and exactly the record's subset of the taxonomy.
    expect(new Set(op.errorCodes).size).toBe(op.errorCodes.length);
    expect([...op.errorCodes].sort()).toEqual([...record.kodyBledow].sort());

    // `narzedzia` → `renderings`, as `<server>.<tool>` of each named mcp-tool record.
    const expected: Partial<Record<'internal' | 'mcp', string[]>> = {};
    for (const [channel, slugs] of Object.entries(record.narzedzia) as Array<['internal' | 'mcp', string[]]>) {
      expected[channel] = slugs.map((slug) => {
        const tool = READ_TOOL_RECORDS[slug];
        expect(tool, `mcp-tool record ${slug}`).toBeDefined();
        return `${tool!.server}.${tool!.name}`;
      });
    }
    expect(op.renderings ?? {}).toEqual(expected);
    for (const channel of ['internal', 'mcp'] as const) {
      const named = op.renderings?.[channel] ?? [];
      if (op.channels[channel].kind === 'direct') expect(named.length, `${record.nazwa}.${channel}`).toBeGreaterThan(0);
      else expect(named, `${record.nazwa}.${channel}`).toEqual([]);
      for (const rendering of named) {
        const [server, name] = rendering.split('.') as [string, string];
        expect(registered.get(server)?.has(name), rendering).toBe(true);
      }
    }
  }

  it('[entity:check-consistency] check_consistency: project, direct, channels internal direct/cli direct/mcp direct/rest direct, no effects, idempotent, codes INVALID_ARGUMENT', () => {
    expectRecordRow({
      nazwa: 'check_consistency',
      zasieg: 'project',
      mediacja: 'direct',
      channels: { internal: 'direct', cli: 'direct', mcp: 'direct', rest: 'direct' },
      powody: {},
      kodyBledow: ['INVALID_ARGUMENT'],
      narzedzia: { internal: ['reference-tools-check-consistency'], mcp: ['c4s-reader-check-consistency'] },
    });
  });

  it('[entity:check-consistency] 2.1.118 — the pass covers 17 rules: the operation\'s rule catalogue is 1–17, and its `rule` input takes 17', () => {
    // `zachowanie`: "Przebieg pokrywa 17 reguł" — rule 17 being the payload-upgrade refusals.
    expect(CONSISTENCY_RULE_IDS).toEqual(Array.from({ length: 17 }, (_, i) => i + 1));
    const input = z.object(CATALOG.require('check_consistency').inputSchema);
    expect(input.safeParse({ rule: 17 }).success).toBe(true);
    expect(input.safeParse({ rule: 'rejected-payload' }).success).toBe(true);
  });

  it('[entity:describe-types] describe_types: project, direct, channels internal direct/cli direct/mcp direct/rest direct, no effects, idempotent, codes INVALID_TYPE', () => {
    expectRecordRow({
      nazwa: 'describe_types',
      zasieg: 'project',
      mediacja: 'direct',
      channels: { internal: 'direct', cli: 'direct', mcp: 'direct', rest: 'direct' },
      powody: {},
      kodyBledow: ['INVALID_TYPE'],
      narzedzia: { internal: ['entity-tools-describe-entity-type'], mcp: ['c4s-reader-describe-types', 'entity-tools-describe-entity-type'] },
    });
  });

  it('[entity:find-references] find_references: project, direct, channels internal direct/cli direct/mcp direct/rest direct, no effects, idempotent, codes INVALID_ARGUMENT, INVALID_TYPE, INDEX_STALE', () => {
    expectRecordRow({
      nazwa: 'find_references',
      zasieg: 'project',
      mediacja: 'direct',
      channels: { internal: 'direct', cli: 'direct', mcp: 'direct', rest: 'direct' },
      powody: {},
      kodyBledow: ['INVALID_ARGUMENT', 'INVALID_TYPE', 'INDEX_STALE'],
      narzedzia: { internal: ['reference-tools-find-references'], mcp: ['c4s-reader-find-references'] },
    });
  });

  it('[entity:get-entities] get_entities: project, direct, channels internal direct/cli direct/mcp direct/rest direct, no effects, idempotent, codes INVALID_TYPE, INVALID_ARGUMENT, INDEX_STALE', () => {
    expectRecordRow({
      nazwa: 'get_entities',
      zasieg: 'project',
      mediacja: 'direct',
      channels: { internal: 'direct', cli: 'direct', mcp: 'direct', rest: 'direct' },
      powody: {},
      kodyBledow: ['INVALID_TYPE', 'INVALID_ARGUMENT', 'INDEX_STALE'],
      narzedzia: { internal: ['entity-tools-get-entities'], mcp: ['c4s-reader-get-entities'] },
    });
  });

  it('[entity:get-page] get_page: project, direct, channels internal direct/cli direct/mcp direct/rest na, no effects, idempotent, codes PAGE_NOT_FOUND, INVALID_ARGUMENT', () => {
    expectRecordRow({
      nazwa: 'get_page',
      zasieg: 'project',
      mediacja: 'direct',
      channels: { internal: 'direct', cli: 'direct', mcp: 'direct', rest: 'na' },
      powody: { rest: 'odczyt pliku dla edytora należy do M02: `GET /api/pages/:rootId/*` wydaje surowy plik bajt w bajt z `hash`, a nie strukturę tej operacji, więc renderowaniem `get_page` nie jest' },
      kodyBledow: ['PAGE_NOT_FOUND', 'INVALID_ARGUMENT'],
      narzedzia: { internal: ['reference-tools-get-page'], mcp: ['c4s-reader-get-page'] },
    });
  });

  it('[entity:get-page-outline] get_page_outline: project, direct, channels internal direct/cli direct/mcp direct/rest na, no effects, idempotent, codes PAGE_NOT_FOUND, INVALID_ARGUMENT, INDEX_STALE', () => {
    expectRecordRow({
      nazwa: 'get_page_outline',
      zasieg: 'project',
      mediacja: 'direct',
      channels: { internal: 'direct', cli: 'direct', mcp: 'direct', rest: 'na' },
      powody: { rest: '`GET /api/sections` nie jest renderowaniem tej operacji: bez `pagePath` zwraca płaską listę globalną przez wszystkie strony, a outline jest z definicji kluczowany jedną stroną. Doprowadzenie trasy do parytetu jest osobną zmianą o własnym uzasadnieniu' },
      kodyBledow: ['PAGE_NOT_FOUND', 'INVALID_ARGUMENT', 'INDEX_STALE'],
      narzedzia: { internal: ['reference-tools-get-page-outline'], mcp: ['c4s-reader-get-page-outline'] },
    });
  });

  it('[entity:get-sections] get_sections: project, direct, channels internal direct/cli direct/mcp direct/rest direct, no effects, idempotent, codes SECTION_NOT_FOUND, PAGE_NOT_FOUND, INVALID_ARGUMENT, INDEX_STALE', () => {
    expectRecordRow({
      nazwa: 'get_sections',
      zasieg: 'project',
      mediacja: 'direct',
      channels: { internal: 'direct', cli: 'direct', mcp: 'direct', rest: 'direct' },
      powody: {},
      kodyBledow: ['SECTION_NOT_FOUND', 'PAGE_NOT_FOUND', 'INVALID_ARGUMENT', 'INDEX_STALE'],
      narzedzia: { internal: ['reference-tools-get-sections'], mcp: ['c4s-reader-get-sections'] },
    });
  });

  it('[entity:list-entities] list_entities: project, direct, channels internal direct/cli direct/mcp direct/rest direct, no effects, idempotent, codes INVALID_TYPE, INVALID_ARGUMENT, INDEX_STALE', () => {
    expectRecordRow({
      nazwa: 'list_entities',
      zasieg: 'project',
      mediacja: 'direct',
      channels: { internal: 'direct', cli: 'direct', mcp: 'direct', rest: 'direct' },
      powody: {},
      kodyBledow: ['INVALID_TYPE', 'INVALID_ARGUMENT', 'INDEX_STALE'],
      narzedzia: { internal: ['entity-tools-list-entities'], mcp: ['c4s-reader-list-entities'] },
    });
  });

  it('[entity:list-pages] list_pages: project, direct, channels internal direct/cli direct/mcp direct/rest direct, no effects, idempotent, codes INVALID_ARGUMENT', () => {
    expectRecordRow({
      nazwa: 'list_pages',
      zasieg: 'project',
      mediacja: 'direct',
      channels: { internal: 'direct', cli: 'direct', mcp: 'direct', rest: 'direct' },
      powody: {},
      kodyBledow: ['INVALID_ARGUMENT'],
      narzedzia: { internal: ['reference-tools-list-pages'], mcp: ['c4s-reader-list-pages'] },
    });
  });

  it('[entity:list-tags] list_tags: project, direct, channels internal direct/cli direct/mcp direct/rest direct, no effects, idempotent, codes INVALID_ARGUMENT, INDEX_STALE', () => {
    expectRecordRow({
      nazwa: 'list_tags',
      zasieg: 'project',
      mediacja: 'direct',
      channels: { internal: 'direct', cli: 'direct', mcp: 'direct', rest: 'direct' },
      powody: {},
      kodyBledow: ['INVALID_ARGUMENT', 'INDEX_STALE'],
      narzedzia: { internal: ['reference-tools-list-tags'], mcp: ['c4s-reader-list-tags'] },
    });
  });

  it('[entity:overview] overview: project, direct, channels internal na/cli direct/mcp direct/rest direct, no effects, idempotent, codes none', () => {
    expectRecordRow({
      nazwa: 'overview',
      zasieg: 'project',
      mediacja: 'direct',
      channels: { internal: 'na', cli: 'direct', mcp: 'direct', rest: 'direct' },
      powody: { internal: 'kanał wewnętrzny nie ma renderowania tej operacji i nie potrzebuje go: prompt niesie rooty, aktywne typy i tooling statycznie, a liczności rekordów odświeża `list_entities({ mode: \'count\' })`' },
      kodyBledow: [],
      narzedzia: { mcp: ['c4s-reader-overview'] },
    });
  });

  it('[entity:resolve-identity] resolve_identity: project, direct, channels internal direct/cli direct/mcp direct/rest direct, no effects, idempotent, codes INVALID_TYPE, INDEX_STALE', () => {
    expectRecordRow({
      nazwa: 'resolve_identity',
      zasieg: 'project',
      mediacja: 'direct',
      channels: { internal: 'direct', cli: 'direct', mcp: 'direct', rest: 'direct' },
      powody: {},
      kodyBledow: ['INVALID_TYPE', 'INDEX_STALE'],
      narzedzia: { internal: ['entity-tools-resolve-identity'], mcp: ['c4s-reader-resolve-identity'] },
    });
  });

  it('[entity:search-entities] search_entities: project, direct, channels internal direct/cli direct/mcp direct/rest direct, no effects, idempotent, codes INVALID_TYPE, INVALID_ARGUMENT, SEARCH_BUDGET_EXCEEDED, INDEX_STALE', () => {
    expectRecordRow({
      nazwa: 'search_entities',
      zasieg: 'project',
      mediacja: 'direct',
      channels: { internal: 'direct', cli: 'direct', mcp: 'direct', rest: 'direct' },
      powody: {},
      kodyBledow: ['INVALID_TYPE', 'INVALID_ARGUMENT', 'SEARCH_BUDGET_EXCEEDED', 'INDEX_STALE'],
      narzedzia: { internal: ['entity-tools-search-entities'], mcp: ['c4s-reader-search-entities'] },
    });
    // Addressed by the query plus `type` — `type` is the one required input.
    const shape = z.object(CATALOG.require('search_entities').inputSchema as z.ZodRawShape);
    expect(shape.safeParse({ query: 'x' }).success).toBe(false);
    expect(shape.safeParse({ type: 'ac', query: 'x', filters: { status: ['active'] } }).success).toBe(true);
  });

  it('[entity:search-pages] search_pages: project, direct, channels internal direct/cli direct/mcp direct/rest direct, no effects, idempotent, codes INVALID_ARGUMENT, INDEX_STALE, SEARCH_BUDGET_EXCEEDED', () => {
    expectRecordRow({
      nazwa: 'search_pages',
      zasieg: 'project',
      mediacja: 'direct',
      channels: { internal: 'direct', cli: 'direct', mcp: 'direct', rest: 'direct' },
      powody: {},
      kodyBledow: ['INVALID_ARGUMENT', 'INDEX_STALE', 'SEARCH_BUDGET_EXCEEDED'],
      narzedzia: { internal: ['reference-tools-search-pages'], mcp: ['c4s-reader-search-pages'] },
    });
    // Addressed by the pattern plus a path filter — no input is required by the schema.
    const shape = z.object(CATALOG.require('search_pages').inputSchema as z.ZodRawShape);
    expect(shape.safeParse({}).success).toBe(true);
    expect(shape.safeParse({ regex: 'x', rootId: 'pages', pathInclude: '^modules/', pathExclude: 'drift' }).success).toBe(true);
  });
});

/**
 * 2.1.26 — the M13 mutation rows as their `spec-operation` records declare them
 * (`create-entities`, `update-entities`, `delete-entities`, `link-dto`,
 * `unlink-dto`, `restore-entity-version`): scope `project`, the record's
 * mediation and four channel cells (a `via` / `n/a` cell carrying the record's
 * `powody` verbatim), effects file/db/ui-notify, idempotence, content input
 * (`dosłowny` → `literal`, `n/d` → `n/a`), `errorCodes` exactly the record's
 * `kodyBledow` (each once), and `renderings` exactly its `narzedzia` — every named
 * tool registered on its server, every agentic `direct` cell pointing at one and
 * no `n/a` cell pointing at any.
 */
describe('the M13 mutation rows as their 2.1.26 records declare them', () => {
  type Cell = { kind: 'direct' } | { kind: 'via'; operation: string; reason: string } | { kind: 'na'; reason: string };
  interface WriteRecord {
    nazwa: string;
    mediacja: 'direct' | 'human-mediated';
    channels: Record<ChannelName, Cell>;
    idempotencja: boolean;
    opisTresci: 'literal' | 'n/a';
    kodyBledow: string[];
    narzedzia: Partial<Record<'internal' | 'mcp', string[]>>;
  }
  const D: Cell = { kind: 'direct' };

  const registered = new Map<string, Set<string>>([
    ['entity-tools', new Set(buildEntityTools({} as unknown as EntityToolsDeps).map((t) => t.name))],
    [
      'endpoint-tools',
      new Set(
        (
          createEndpointToolsServer({ links: {} as unknown as LinkDtoDeps }) as unknown as { tools: ReadonlyArray<{ name: string }> }
        ).tools.map((t) => t.name),
      ),
    ],
  ]);

  function expectRecordRow(record: WriteRecord): void {
    const op = CATALOG.require(record.nazwa);
    expect(op.name).toBe(record.nazwa);
    expect(op.scope).toBe('project');
    expect(op.mediation).toBe(record.mediacja);
    expect(operationClassOf(op)).toBe('write');
    for (const channel of CHANNELS) {
      expect(op.channels[channel], `${record.nazwa}.${channel}`).toEqual(record.channels[channel]);
    }
    expect(op.sideEffects).toEqual(['file', 'db', 'ui-notify']);
    expect(op.idempotent).toBe(record.idempotencja);
    expect(op.contentInput).toBe(record.opisTresci);
    expect(new Set(op.errorCodes).size).toBe(op.errorCodes.length);
    expect([...op.errorCodes].sort()).toEqual([...record.kodyBledow].sort());

    const expected: Partial<Record<'internal' | 'mcp', string[]>> = {};
    for (const [channel, slugs] of Object.entries(record.narzedzia) as Array<['internal' | 'mcp', string[]]>) {
      expected[channel] = slugs.map((slug) => {
        const tool = WRITE_TOOL_RECORDS[slug];
        expect(tool, `mcp-tool record ${slug}`).toBeDefined();
        return `${tool!.server}.${tool!.name}`;
      });
    }
    expect(op.renderings ?? {}).toEqual(expected);
    for (const channel of ['internal', 'mcp'] as const) {
      const named = op.renderings?.[channel] ?? [];
      if (op.channels[channel].kind === 'direct') expect(named.length, `${record.nazwa}.${channel}`).toBeGreaterThan(0);
      else expect(named, `${record.nazwa}.${channel}`).toEqual([]);
      for (const rendering of named) {
        const [server, name] = rendering.split('.') as [string, string];
        expect(registered.get(server)?.has(name), rendering).toBe(true);
      }
    }
  }

  it('[entity:create-entities] create_entities: project, direct, internal/mcp/rest direct and cli n/a (generic c4s entity commands only read), file/db/ui-notify, not idempotent, literal, codes INVALID_TYPE, SLUG_CONFLICT, VALIDATION, rendered by entity-tools · create_entities', () => {
    expectRecordRow({
      nazwa: 'create_entities',
      mediacja: 'direct',
      channels: { internal: D, cli: { kind: 'na', reason: CLI_NA_ENTITY }, mcp: D, rest: D },
      idempotencja: false,
      opisTresci: 'literal',
      kodyBledow: ['INVALID_TYPE', 'SLUG_CONFLICT', 'VALIDATION'],
      narzedzia: { internal: ['entity-tools-create-entities'], mcp: ['entity-tools-create-entities'] },
    });
  });

  it('[entity:update-entities] update_entities: project, direct, internal/mcp/rest direct and cli n/a (generic c4s entity commands only read), file/db/ui-notify, idempotent, literal, codes INVALID_TYPE, ENTITY_NOT_FOUND, VALIDATION, ENTITY_CONFLICT, rendered by entity-tools · update_entities, addressed by (type, slug) with an optional per-item expectedHash guard', () => {
    expectRecordRow({
      nazwa: 'update_entities',
      mediacja: 'direct',
      channels: { internal: D, cli: { kind: 'na', reason: CLI_NA_ENTITY }, mcp: D, rest: D },
      idempotencja: true,
      opisTresci: 'literal',
      kodyBledow: ['INVALID_TYPE', 'ENTITY_NOT_FOUND', 'VALIDATION', 'ENTITY_CONFLICT'],
      narzedzia: { internal: ['entity-tools-update-entities'], mcp: ['entity-tools-update-entities'] },
    });
    const shape = z.object(CATALOG.require('update_entities').inputSchema as z.ZodRawShape);
    expect(shape.safeParse({ type: 'ac', updates: [{ slug: 'a', data: { title: 'x' }, newSlug: 'b' }] }).success).toBe(true);
    expect(shape.safeParse({ type: 'ac', updates: [{ data: { title: 'x' } }] }).success).toBe(false);
    // Guard `opcjonalny`: an item may carry a string `expectedHash` (the entity file hash), or none.
    expect(shape.safeParse({ type: 'ac', updates: [{ slug: 'a', data: {}, expectedHash: 'a'.repeat(64) }] }).success).toBe(true);
    expect(shape.safeParse({ type: 'ac', updates: [{ slug: 'a', data: {}, expectedHash: 3 }] }).success).toBe(false);
    // The version-number guard is gone: `expectedVersion` is no field of the item any more.
    expect(Object.keys((CATALOG.require('update_entities').inputSchema as { updates: z.ZodArray<z.ZodObject> }).updates.element.shape)).not.toContain('expectedVersion');
    // ENTITY_CONFLICT is a conflict with server state the caller can resolve by re-reading.
    expect(httpStatusForCode('ENTITY_CONFLICT')).toBe(409);
    // VERSION_CONFLICT is no longer a code of this operation, nor a mapped one.
    expect(httpStatusForCode('VERSION_CONFLICT')).toBe(400);
  });

  it('[entity:delete-entities] delete_entities: project, direct, all four channels direct, file/db/ui-notify, not idempotent, no content input, codes INVALID_TYPE, ENTITY_NOT_FOUND, VALIDATION, rendered by entity-tools · delete_entities', () => {
    expectRecordRow({
      nazwa: 'delete_entities',
      mediacja: 'direct',
      channels: { internal: D, cli: { kind: 'na', reason: CLI_NA_ENTITY }, mcp: D, rest: D },
      idempotencja: false,
      opisTresci: 'n/a',
      kodyBledow: ['INVALID_TYPE', 'ENTITY_NOT_FOUND', 'VALIDATION'],
      narzedzia: { internal: ['entity-tools-delete-entities'], mcp: ['entity-tools-delete-entities'] },
    });
  });

  it('[entity:link-dto] link_dto: project, direct, all four channels direct (rest through the endpoint plugin routes /api/endpoints/:slug/dtos), file/db/ui-notify, idempotent, no content input, codes NOT_FOUND, VALIDATION, rendered by endpoint-tools · link_dto', () => {
    expectRecordRow({
      nazwa: 'link_dto',
      mediacja: 'direct',
      channels: { internal: D, cli: { kind: 'na', reason: CLI_NA_ENTITY }, mcp: D, rest: D },
      idempotencja: true,
      opisTresci: 'n/a',
      kodyBledow: ['NOT_FOUND', 'VALIDATION'],
      narzedzia: { internal: ['endpoint-tools-link-dto'], mcp: ['endpoint-tools-link-dto'] },
    });
    // Addressed by the (endpoint, dto) pair with the relation role.
    const shape = z.object(CATALOG.require('link_dto').inputSchema as z.ZodRawShape);
    expect(shape.safeParse({ endpointSlug: 'e', dtoSlug: 'd', relation: 'response', statusCode: 200 }).success).toBe(true);
    expect(shape.safeParse({ endpointSlug: 'e', dtoSlug: 'd' }).success).toBe(false);
  });

  it('[entity:unlink-dto] unlink_dto: project, direct, all four channels direct (rest through the endpoint plugin routes /api/endpoints/:slug/dtos), file/db/ui-notify, idempotent, no content input, codes NOT_FOUND, VALIDATION, rendered by endpoint-tools · unlink_dto', () => {
    expectRecordRow({
      nazwa: 'unlink_dto',
      mediacja: 'direct',
      channels: { internal: D, cli: { kind: 'na', reason: CLI_NA_ENTITY }, mcp: D, rest: D },
      idempotencja: true,
      opisTresci: 'n/a',
      kodyBledow: ['NOT_FOUND', 'VALIDATION'],
      narzedzia: { internal: ['endpoint-tools-unlink-dto'], mcp: ['endpoint-tools-unlink-dto'] },
    });
    // statusCode is optional: without it every binding of the pair in that relation goes.
    const shape = z.object(CATALOG.require('unlink_dto').inputSchema as z.ZodRawShape);
    expect(shape.safeParse({ endpointSlug: 'e', dtoSlug: 'd', relation: 'error' }).success).toBe(true);
  });

  it('[entity:restore-entity-version] restore_entity_version: project, human-mediated, internal/cli/mcp n/a with the record\'s reason, rest direct, file/db/ui-notify, idempotent, literal, codes INVALID_TYPE, VALIDATION, NOT_FOUND, INTERNAL, no renderings, addressed by (type, slug, version)', () => {
    const reason = 'akt user-initiated, bo cofa cudzą pracę; przegląd klasyfikacji otwarty';
    expectRecordRow({
      nazwa: 'restore_entity_version',
      mediacja: 'human-mediated',
      channels: { internal: { kind: 'na', reason }, cli: { kind: 'na', reason }, mcp: { kind: 'na', reason }, rest: D },
      idempotencja: true,
      opisTresci: 'literal',
      kodyBledow: ['INVALID_TYPE', 'VALIDATION', 'NOT_FOUND', 'INTERNAL'],
      narzedzia: {},
    });
    const shape = z.object(CATALOG.require('restore_entity_version').inputSchema as z.ZodRawShape);
    expect(shape.safeParse({ type: 'ac', slug: 'a', version: 3 }).success).toBe(true);
    expect(shape.safeParse({ type: 'ac', slug: 'a' }).success).toBe(false);
    // Not an agentic operation: no entity-tools tool carries its name.
    expect(registered.get('entity-tools')!.has('restore_entity_version')).toBe(false);
  });
});

/**
 * 2.1.26 — the page operations (M02 `create-page`, `update-page`, `delete-page`,
 * `move-page`; M06 `update-sections`) and the UI read routes of M08, M14 and M30
 * (`get-todo-counts`, `list-todos`, `get-page-link-counts`, `list-page-links`,
 * `search-link-targets`, `get-static-file`) as their `spec-operation` records
 * declare them. Each row: name = `nazwa`, scope, mediation, the four channel
 * cells (an `n/a` / `via` carrying the record's `powody` verbatim), side effects
 * (`efekty`), idempotence (`warunkowa` → `'conditional'`), content input
 * (`opisTresci`: `dosłowny` → `literal`, `obydwa` → `literal+diff`, `n/d` →
 * `n/a` on a file write and nothing on a read), `errorCodes` exactly the record's
 * `kodyBledow` (`n/d` → none), and `renderings` exactly its `narzedzia`.
 */
describe('the page, TODO, page-link and static-file rows as their 2.1.26 records declare them', () => {
  type Cell = { kind: 'direct' } | { kind: 'via'; operation: string; reason: string } | { kind: 'na'; reason: string };
  interface PageRecord {
    nazwa: string;
    dzialanie: 'write' | 'read';
    channels: Record<ChannelName, Cell>;
    efekty: string[];
    idempotencja: boolean | 'conditional';
    opisTresci: 'literal' | 'literal+diff' | 'n/a' | undefined;
    kodyBledow: string[];
    narzedzia: Partial<Record<'internal' | 'mcp', string[]>>;
  }
  const D: Cell = { kind: 'direct' };
  const NO_CLI = (reason: string): Record<ChannelName, Cell> => ({ internal: D, cli: { kind: 'na', reason }, mcp: D, rest: D });
  const PAGE_EFFECTS = ['file', 'db', 'ui-notify'];

  const pageTools = new Set(
    createPageToolsServer({
      sections: {},
      resolveRoot: () => undefined,
      rootIds: () => [],
    } as unknown as PageToolsDeps).tools.map((t) => t.name),
  );

  function expectRecordRow(record: PageRecord): void {
    const op = CATALOG.require(record.nazwa);
    expect(op.name).toBe(record.nazwa);
    expect(op.scope).toBe('project');
    expect(op.mediation).toBe('direct');
    expect(op.dzialanie).toBe(record.dzialanie);
    for (const channel of CHANNELS) {
      expect(op.channels[channel], `${record.nazwa}.${channel}`).toEqual(record.channels[channel]);
    }
    expect(op.sideEffects).toEqual(record.efekty);
    expect(op.idempotent).toBe(record.idempotencja);
    expect(op.contentInput).toBe(record.opisTresci);
    expect(new Set(op.errorCodes).size).toBe(op.errorCodes.length);
    expect([...op.errorCodes].sort()).toEqual([...record.kodyBledow].sort());

    const expected: Partial<Record<'internal' | 'mcp', string[]>> = {};
    for (const [channel, slugs] of Object.entries(record.narzedzia) as Array<['internal' | 'mcp', string[]]>) {
      expected[channel] = slugs.map((slug) => {
        const tool = WRITE_TOOL_RECORDS[slug];
        expect(tool, `mcp-tool record ${slug}`).toBeDefined();
        return `${tool!.server}.${tool!.name}`;
      });
    }
    expect(op.renderings ?? {}).toEqual(expected);
    for (const channel of ['internal', 'mcp'] as const) {
      const named = op.renderings?.[channel] ?? [];
      if (op.channels[channel].kind === 'direct') expect(named.length, `${record.nazwa}.${channel}`).toBeGreaterThan(0);
      else expect(named, `${record.nazwa}.${channel}`).toEqual([]);
      for (const rendering of named) {
        const [server, name] = rendering.split('.') as [string, string];
        expect(server).toBe('page-tools');
        expect(pageTools.has(name), rendering).toBe(true);
      }
    }
  }

  const required = (name: string, key: string): boolean =>
    !(CATALOG.require(name).inputSchema[key] as unknown as { isOptional(): boolean }).isOptional();

  it('[entity:create-page] create_page: project, direct, internal/mcp/rest direct and cli n/a, file/db/ui-notify, not idempotent, literal, codes PAGE_EXISTS, ROOT_NOT_FOUND, ROOT_NOT_WRITABLE, INVALID_ARGUMENT, VALIDATION, rendered by page-tools · create_page, addressed by (rootId, path), no guard', () => {
    expectRecordRow({
      nazwa: 'create_page',
      dzialanie: 'write',
      channels: NO_CLI(CLI_NA_PAGES),
      efekty: PAGE_EFFECTS,
      idempotencja: false,
      opisTresci: 'literal',
      kodyBledow: ['PAGE_EXISTS', 'ROOT_NOT_FOUND', 'ROOT_NOT_WRITABLE', 'INVALID_ARGUMENT', 'VALIDATION'],
      narzedzia: { internal: ['page-tools-create-page'], mcp: ['page-tools-create-page'] },
    });
    expect(Object.keys(CATALOG.require('create_page').inputSchema).sort()).toEqual(['content', 'path', 'rootId', 'title']);
    expect(required('create_page', 'rootId') && required('create_page', 'path')).toBe(true);
    // `guard: n/d` — the path collision is the guard; no expectedHash.
    expect(CATALOG.require('create_page').inputSchema).not.toHaveProperty('expectedHash');
  });

  it('[entity:update-page] update_page: project, direct, internal/mcp/rest direct and cli n/a, file/db/ui-notify, conditionally idempotent, literal+diff, codes PAGE_CONFLICT, ROOT_NOT_FOUND, ROOT_NOT_WRITABLE, INVALID_ARGUMENT, FIND_NOT_FOUND, MATCH_COUNT_MISMATCH, ANCHOR_LOSS, VALIDATION, rendered by page-tools · update_page, required guard', () => {
    expectRecordRow({
      nazwa: 'update_page',
      dzialanie: 'write',
      channels: NO_CLI(CLI_NA_PAGES),
      efekty: PAGE_EFFECTS,
      idempotencja: 'conditional',
      opisTresci: 'literal+diff',
      kodyBledow: ['PAGE_CONFLICT', 'ROOT_NOT_FOUND', 'ROOT_NOT_WRITABLE', 'INVALID_ARGUMENT', 'FIND_NOT_FOUND', 'MATCH_COUNT_MISMATCH', 'ANCHOR_LOSS', 'VALIDATION'],
      narzedzia: { internal: ['page-tools-update-page'], mcp: ['page-tools-update-page'] },
    });
    expect(required('update_page', 'rootId') && required('update_page', 'path')).toBe(true);
    expect(required('update_page', 'expectedHash')).toBe(true);
    // The two content descriptions are both offered, each optional: `body` (+ `frontmatter`) or `textEdits`.
    for (const key of ['body', 'frontmatter', 'textEdits']) expect(required('update_page', key), key).toBe(false);
  });

  it('[entity:delete-page] delete_page: project, direct, internal/mcp/rest direct and cli n/a, file/db/ui-notify, idempotent, no content input, codes ROOT_NOT_FOUND, ROOT_NOT_WRITABLE, PAGE_CONFLICT, VALIDATION, rendered by page-tools · delete_page, optional guard', () => {
    expectRecordRow({
      nazwa: 'delete_page',
      dzialanie: 'write',
      channels: NO_CLI(CLI_NA_PAGES),
      efekty: PAGE_EFFECTS,
      idempotencja: true,
      opisTresci: 'n/a',
      kodyBledow: ['ROOT_NOT_FOUND', 'ROOT_NOT_WRITABLE', 'PAGE_CONFLICT', 'VALIDATION'],
      narzedzia: { internal: ['page-tools-delete-page'], mcp: ['page-tools-delete-page'] },
    });
    expect(Object.keys(CATALOG.require('delete_page').inputSchema).sort()).toEqual(['expectedHash', 'path', 'rootId']);
    // `guard: opcjonalny`.
    expect(required('delete_page', 'expectedHash')).toBe(false);
  });

  it('[entity:move-page] move_page: project, direct, internal/mcp/rest direct and cli n/a, file/db/ui-notify, not idempotent, no content input, codes PAGE_CONFLICT, PAGE_EXISTS, NOT_FOUND, ROOT_NOT_FOUND, ROOT_NOT_WRITABLE, INVALID_ARGUMENT, NOT_IMPLEMENTED, rendered by page-tools · move_page, addressed by (rootId, from → to), required guard', () => {
    expectRecordRow({
      nazwa: 'move_page',
      dzialanie: 'write',
      channels: NO_CLI(CLI_NA_PAGES),
      efekty: PAGE_EFFECTS,
      idempotencja: false,
      opisTresci: 'n/a',
      kodyBledow: ['PAGE_CONFLICT', 'PAGE_EXISTS', 'NOT_FOUND', 'ROOT_NOT_FOUND', 'ROOT_NOT_WRITABLE', 'INVALID_ARGUMENT', 'NOT_IMPLEMENTED'],
      narzedzia: { internal: ['page-tools-move-page'], mcp: ['page-tools-move-page'] },
    });
    expect(Object.keys(CATALOG.require('move_page').inputSchema).sort()).toEqual(['expectedHash', 'from', 'rootId', 'to']);
    for (const key of ['rootId', 'from', 'to', 'expectedHash']) expect(required('move_page', key), key).toBe(true);
  });

  it('[entity:update-sections] update_sections: project, direct, all four channels direct, file/db/ui-notify, conditionally idempotent, literal+diff, codes SECTION_NOT_FOUND, INVALID_ARGUMENT, FIND_NOT_FOUND, MATCH_COUNT_MISMATCH, ANCHOR_LOSS, ANCHOR_DUPLICATE, INDEX_STALE, PAGE_CONFLICT, ROOT_NOT_FOUND, VALIDATION, rendered by page-tools · update_sections, addressed by anchor, a batch under one required guard', () => {
    expectRecordRow({
      nazwa: 'update_sections',
      dzialanie: 'write',
      channels: NO_CLI(CLI_NA_SECTION),
      efekty: PAGE_EFFECTS,
      idempotencja: 'conditional',
      opisTresci: 'literal+diff',
      kodyBledow: [
        'SECTION_NOT_FOUND',
        'INVALID_ARGUMENT',
        'FIND_NOT_FOUND',
        'MATCH_COUNT_MISMATCH',
        'ANCHOR_LOSS',
        'ANCHOR_DUPLICATE',
        'INDEX_STALE',
        'PAGE_CONFLICT',
        'ROOT_NOT_FOUND',
        'VALIDATION',
      ],
      narzedzia: { internal: ['page-tools-update-sections'], mcp: ['page-tools-update-sections'] },
    });
    // Addressed by anchor — no rootId, no path: the index resolves both.
    const shape = z.object(CATALOG.require('update_sections').inputSchema as z.ZodRawShape);
    expect(Object.keys(CATALOG.require('update_sections').inputSchema).sort()).toEqual(['dropAnchors', 'edits', 'expectedHash']);
    expect(shape.safeParse({ expectedHash: 'h', edits: [{ anchor: 'a', action: 'rename', heading: 'H' }, { anchor: 'b', action: 'delete' }] }).success).toBe(true);
    expect(shape.safeParse({ expectedHash: 'h', edits: [] }).success).toBe(false);
    expect(shape.safeParse({ edits: [{ anchor: 'a', action: 'delete' }] }).success).toBe(false);
  });

  const uiRouteOnly = (): Record<ChannelName, Cell> => ({
    internal: { kind: 'na', reason: 'kod renderuje operację wyłącznie trasą REST interfejsu, a katalog operacji kodu jej nie deklaruje' },
    cli: { kind: 'na', reason: 'brak komendy `c4s`; kod renderuje operację wyłącznie trasą REST interfejsu' },
    mcp: { kind: 'na', reason: 'kod renderuje operację wyłącznie trasą REST interfejsu, a katalog operacji kodu jej nie deklaruje' },
    rest: D,
  });

  it('[entity:get-todo-counts] get_todo_counts: project, direct, internal/cli/mcp n/a with the record\'s reasons, rest direct, no effects, idempotent, no codes, no renderings, no target', () => {
    expectRecordRow({
      nazwa: 'get_todo_counts',
      dzialanie: 'read',
      channels: uiRouteOnly(),
      efekty: ['none'],
      idempotencja: true,
      opisTresci: undefined,
      kodyBledow: [],
      narzedzia: {},
    });
    expect(CATALOG.require('get_todo_counts').inputSchema).toEqual({});
  });

  it('[entity:list-todos] list_todos: project, direct, internal/cli/mcp n/a with the record\'s reasons, rest direct, no effects, idempotent, no codes, no renderings, the whole project at once (no window parameters)', () => {
    expectRecordRow({
      nazwa: 'list_todos',
      dzialanie: 'read',
      channels: uiRouteOnly(),
      efekty: ['none'],
      idempotencja: true,
      opisTresci: undefined,
      kodyBledow: [],
      narzedzia: {},
    });
    // No window and no response budget: no limit/offset to pass.
    expect(CATALOG.require('list_todos').inputSchema).toEqual({});
  });

  it('[entity:get-page-link-counts] get_page_link_counts: project, direct, internal/cli/mcp n/a with the record\'s reasons, rest direct, no effects, idempotent, no codes, no renderings, no target', () => {
    expectRecordRow({
      nazwa: 'get_page_link_counts',
      dzialanie: 'read',
      channels: uiRouteOnly(),
      efekty: ['none'],
      idempotencja: true,
      opisTresci: undefined,
      kodyBledow: [],
      narzedzia: {},
    });
    expect(CATALOG.require('get_page_link_counts').inputSchema).toEqual({});
  });

  it('[entity:list-page-links] list_page_links: project, direct, internal/cli/mcp n/a with the record\'s reasons, rest direct, no effects, idempotent, no codes, no renderings, the whole project at once (no window parameters)', () => {
    expectRecordRow({
      nazwa: 'list_page_links',
      dzialanie: 'read',
      channels: uiRouteOnly(),
      efekty: ['none'],
      idempotencja: true,
      opisTresci: undefined,
      kodyBledow: [],
      narzedzia: {},
    });
    expect(CATALOG.require('list_page_links').inputSchema).toEqual({});
  });

  it('[entity:search-link-targets] search_link_targets: project, direct, internal/cli/mcp via search_pages with the record\'s reasons, rest direct, no effects, idempotent, no codes, no renderings, at most 50 candidates', () => {
    const viaSearch = (reason: string): Cell => ({ kind: 'via', operation: 'search_pages', reason });
    const agentReason =
      'podpowiadanie pod kursor jest potrzebą edytora, a agent adresuje strony pełną ścieżką i sięga po `pathInclude`';
    expectRecordRow({
      nazwa: 'search_link_targets',
      dzialanie: 'read',
      channels: {
        internal: viaSearch(agentReason),
        cli: viaSearch(
          'podpowiadanie pod kursor jest potrzebą edytora; w terminalu stronę znajduje się wyszukiwaniem stron zawężonym po ścieżce (`pathInclude`)',
        ),
        mcp: viaSearch(agentReason),
        rest: D,
      },
      efekty: ['none'],
      idempotencja: true,
      opisTresci: undefined,
      kodyBledow: [],
      narzedzia: {},
    });
    // The operation it goes via is in the catalog.
    expect(CATALOG.has('search_pages')).toBe(true);
    // Top-N: 50 at most, never the whole map.
    const shape = z.object(CATALOG.require('search_link_targets').inputSchema as z.ZodRawShape);
    expect(shape.safeParse({ q: 'guides/', limit: 50, root: 'pages' }).success).toBe(true);
    expect(shape.safeParse({ q: 'guides/', limit: 51 }).success).toBe(false);
    expect(shape.safeParse({}).success).toBe(true);
  });

  it('[entity:get-static-file] get_static_file: project, direct, internal/cli/mcp n/a with the record\'s reasons, rest direct, no effects, idempotent, code ROOT_NOT_FOUND, no renderings, addressed by (rootId, path)', () => {
    const agentReason = 'wynikiem są bajty pod render w iframe; treść spec agent czyta operacjami rdzenia M39';
    expectRecordRow({
      nazwa: 'get_static_file',
      dzialanie: 'read',
      channels: {
        internal: { kind: 'na', reason: agentReason },
        cli: { kind: 'na', reason: 'plik jest adresowalny wprost URL-em, więc komenda nie dodaje nic ponad pobranie bajtów' },
        mcp: { kind: 'na', reason: agentReason },
        rest: D,
      },
      efekty: ['none'],
      idempotencja: true,
      opisTresci: undefined,
      kodyBledow: ['ROOT_NOT_FOUND'],
      narzedzia: {},
    });
    expect(Object.keys(CATALOG.require('get_static_file').inputSchema).sort()).toEqual(['path', 'rootId']);
    expect(required('get_static_file', 'rootId') && required('get_static_file', 'path')).toBe(true);
  });

  it('none of the six read rows is a tool name on any server the profile gate could be asked about', () => {
    // The rows are `read`; were a tool to carry one of these names the gate would
    // classify it by this row. No MCP rendering exists (`narzedzia: []`).
    for (const name of ['get_todo_counts', 'list_todos', 'get_page_link_counts', 'list_page_links', 'search_link_targets', 'get_static_file']) {
      expect(pageTools.has(name), name).toBe(false);
      expect(CATALOG.require(name).renderings, name).toBeUndefined();
    }
  });
});

/**
 * 2.1.55 — M25 Release Push is gone, and with it its three `spec-operation`
 * records (`push-release`, `list-release-pushes`, `get-release-push`): the
 * catalogue declares none of the three rows, so no channel serves them, and
 * the codes only they raised are no longer in the status table.
 */
describe('the M25 release-push rows are no longer declared (2.1.55)', () => {
  it('[entity:push-release] push_release is not declared in the catalogue — no channel serves it', () => {
    expect(CATALOG.has('push_release')).toBe(false);
    expect(CATALOG.get('push_release')).toBeUndefined();
    expect(OPERATION_RULES).not.toHaveProperty('push_release');
    expect(STATUS_FOR_CODE).not.toHaveProperty('ACCOUNT_NOT_ACTIVE');
    expect(STATUS_FOR_CODE).not.toHaveProperty('PUSH_FAILED');
  });

  it('[entity:list-release-pushes] list_release_pushes is not declared in the catalogue — no channel serves it', () => {
    expect(CATALOG.has('list_release_pushes')).toBe(false);
    expect(CATALOG.get('list_release_pushes')).toBeUndefined();
    expect(OPERATION_RULES).not.toHaveProperty('list_release_pushes');
  });

  it('[entity:get-release-push] get_release_push is not declared in the catalogue — no channel serves it', () => {
    expect(CATALOG.has('get_release_push')).toBe(false);
    expect(CATALOG.get('get_release_push')).toBeUndefined();
    expect(OPERATION_RULES).not.toHaveProperty('get_release_push');
    expect(STATUS_FOR_CODE).not.toHaveProperty('RELEASE_PUSH_NOT_FOUND');
  });

  it('no catalogue row names a release push, on any channel', () => {
    for (const op of CATALOG.list()) expect(op.name, op.name).not.toMatch(/release_push/);
  });
});

/**
 * 2.1.26 — the M05 / M11 / M46 turn and thread rows as their `spec-operation`
 * records declare them (`ask`, `abort-turn`, `create-thread`, `delete-thread`,
 * `list-threads`, `run-turn`, `spawn-child-turn`). The `na` / `via` reasons are
 * the records' `powody`, verbatim; `narzedzia` resolves through the two mcp-tool
 * records named here. The behaviour (`zachowanie`) is held where it is
 * implemented: `routes/chat.ts` (abort), `routes/threads.ts` +
 * `services/chat.ts` (threads), `mcp/transagent-tools.test.ts` (spawn) and
 * `mcp/c4s-tools.test.ts` (ask).
 */
describe('the turn and thread rows as their 2.1.26 records declare them', () => {
  const D = { kind: 'direct' } as const;
  const TOOLS = {
    'c4s-tools-ask': { server: 'c4s-tools', name: 'ask' },
    'transagent-tools-runtransagent': { server: 'transagent-tools', name: 'runTransagent' },
  } as const;
  const THREADS = 'katalog wątków jest wewnętrzną sprawą interfejsu';
  const THREAD_CHANNELS = {
    internal: { kind: 'na', reason: THREADS },
    cli: { kind: 'na', reason: THREADS },
    mcp: { kind: 'na', reason: THREADS },
    rest: D,
  } as const;
  const optional = (name: string, key: string): boolean =>
    (CATALOG.require(name).inputSchema[key] as unknown as { isOptional(): boolean }).isOptional();

  it('[entity:ask] ask: workspace, agent-mediated, all four channels direct, db only (2.2.18), not idempotent, no content input, the nineteen codes with RESUME_CONFIG_LOCKED, WORKSPACE_NOT_REGISTERED, WORKSPACE_FILE_INVALID, PROJECT_WITHOUT_CONSULTATION and WORKFLOW_THREAD_NO_TURN, rendered by c4s-tools-ask in internal and mcp, effort a closed choice', () => {
    const op = expectOperationMatchesRecord(
      {
        nazwa: 'ask',
        zasieg: 'workspace',
        mediacja: 'agent-mediated',
        channels: { internal: D, cli: D, mcp: D, rest: D },
        efekty: ['db'],
        idempotencja: false,
        opisTresci: 'n/a',
        kodyBledow: [
          'PROJECT_NOT_FOUND',
          'PROJECT_ID_NOT_FOUND',
          'AMBIGUOUS_WORKSPACE',
          'AMBIGUOUS_PROJECT',
          'WORKSPACE_NOT_REGISTERED',
          'WORKSPACE_FILE_INVALID',
          'PROJECT_NOT_IN_WORKSPACE',
          'PROJECT_WITHOUT_CONSULTATION',
          'SERVER_NOT_RUNNING',
          'SERVER_NOT_RECOGNIZED',
          'INVALID_ARGS',
          'NOT_FOUND',
          'STREAM_IN_PROGRESS',
          'WORKFLOW_THREAD_NO_TURN',
          'AGENT_UNAVAILABLE',
          'AGENT_ERROR',
          'TIMEOUT',
          'ABORTED',
          'RESUME_CONFIG_LOCKED',
          // 2.2.8 (M77 `3wkpfj2n`): the access evaluation's refusal toward the peer.
          'ACCESS_DENIED',
        ],
        narzedzia: { internal: ['c4s-tools-ask'], mcp: ['c4s-tools-ask'] },
      },
      TOOLS,
    );
    expect(op.errorCodes).toHaveLength(20);
    expect(operationClassOf(op)).toBe('peer');
    // The peer's context is fixed, not a parameter: no contextType / brief input.
    expect(Object.keys(op.inputSchema).sort()).toEqual(
      ['effort', 'message', 'model', 'project', 'server', 'threadId', 'workspace'].sort(),
    );
    const shape = z.object(op.inputSchema as z.ZodRawShape);
    // 2.1.108 — the full set of reasoning levels, still a closed choice.
    for (const effort of ['off', 'low', 'medium', 'high', 'max']) {
      expect(shape.safeParse({ message: 'q', project: 'p', effort }).success, effort).toBe(true);
    }
    expect(shape.safeParse({ message: 'q', project: 'p', effort: 'extreme' }).success).toBe(false);
  });

  it('[entity:abort-turn] abort_turn: project, direct, internal/cli/mcp n/a (rest is the only rendering), rest direct, db/ui-notify, idempotent, no content input, codes THREAD_NOT_FOUND, VALIDATION and WORKFLOW_THREAD_NO_TURN, addressed by threadId or the request id, no rendering', () => {
    // Not through the shared matcher: the record's `opisTresci` is `n/d` on a row
    // with no `file` effect, which the row leaves undeclared. Every other field is
    // asserted the way the matcher asserts it.
    const op = CATALOG.require('abort_turn');
    expect(op.name).toBe('abort_turn');
    expect(op.scope).toBe('project');
    expect(op.mediation).toBe('direct');
    expect(op.channels.rest).toEqual(D);
    for (const channel of ['internal', 'cli', 'mcp'] as const) expect(op.channels[channel].kind, channel).toBe('na');
    expect([...op.sideEffects].sort()).toEqual(['db', 'ui-notify']);
    expect(op.idempotent).toBe(true);
    expect(op.contentInput).toBeUndefined();
    expect(new Set(op.errorCodes).size).toBe(op.errorCodes.length);
    expect([...op.errorCodes].sort()).toEqual(['THREAD_NOT_FOUND', 'VALIDATION', 'WORKFLOW_THREAD_NO_TURN']);
    expect(op.renderings ?? {}).toEqual({});
    expect(operationClassOf(op)).toBe('transagent');
    expect(Object.keys(op.inputSchema).sort()).toEqual(['requestId', 'threadId']);
    expect(optional('abort_turn', 'threadId')).toBe(true);
    expect(optional('abort_turn', 'requestId')).toBe(true);
    // The answer is a confirmation, not the thread's state.
    expect(op.summary).toMatch(/\{ aborted, clearedTexts \}/);
  });

  it('[entity:create-thread] create_thread: project, human-mediated, internal/cli/mcp n/a (the thread catalogue is the UI\'s), rest direct, db/ui-notify, not idempotent, code VALIDATION, no renderings', () => {
    const op = expectOperationMatchesRecord(
      {
        nazwa: 'create_thread',
        mediacja: 'human-mediated',
        channels: THREAD_CHANNELS,
        efekty: ['db', 'ui-notify'],
        idempotencja: false,
        opisTresci: undefined,
        kodyBledow: ['VALIDATION'],
        narzedzia: {},
      },
      TOOLS,
    );
    expect(Object.keys(op.inputSchema).sort()).toEqual(['context_type', 'title']);
    expect(op.summary).toMatch(/VALIDATION/);
    // 2.1.74 — the refusal's reason: a brief / patch thread needs an existing
    // artifact file, so the kind's owner or the bubble dispatcher founds it.
    expect(op.summary).toMatch(/existing artifact file/);
    expect(op.summary).toMatch(/kind's owner or the bubble dispatcher/);
    expect(op.summary).not.toMatch(/founded with their artifact/);
  });

  it('[entity:delete-thread] delete_thread: project, human-mediated, internal/cli/mcp n/a, rest direct, db/ui-notify, idempotent, code NOT_FOUND, addressed by threadId, no renderings', () => {
    const op = expectOperationMatchesRecord(
      {
        nazwa: 'delete_thread',
        mediacja: 'human-mediated',
        channels: THREAD_CHANNELS,
        efekty: ['db', 'ui-notify'],
        idempotencja: true,
        opisTresci: undefined,
        kodyBledow: ['NOT_FOUND'],
        narzedzia: {},
      },
      TOOLS,
    );
    expect(Object.keys(op.inputSchema)).toEqual(['threadId']);
    expect(optional('delete_thread', 'threadId')).toBe(false);
  });

  it('[entity:list-threads] list_threads: project, human-mediated, internal/cli/mcp n/a, rest direct, no effects, idempotent, no codes of its own, a limit/offset window', () => {
    const op = expectOperationMatchesRecord(
      {
        nazwa: 'list_threads',
        mediacja: 'human-mediated',
        channels: THREAD_CHANNELS,
        efekty: ['none'],
        idempotencja: true,
        opisTresci: undefined,
        kodyBledow: [],
        narzedzia: {},
      },
      TOOLS,
    );
    expect(Object.keys(op.inputSchema).sort()).toEqual(['limit', 'offset']);
    expect(op.summary).toMatch(/20 rows/);
    // M05 (`vxt6l2bs`): top-level threads of both kinds, never a child thread.
    expect(op.summary).toMatch(/top-level threads of both kinds/);
    expect(op.summary).toMatch(/child threads .* never/);
  });

  it('[entity:run-turn] run_turn: project, direct, internal via spawn_child_turn, cli/mcp/rest n/a, file/db/ui-notify, not idempotent, no content input, codes AGENT_ERROR, STREAM_IN_PROGRESS, RESUME_CONFIG_LOCKED, NOT_FOUND, no renderings', () => {
    expectOperationMatchesRecord(
      {
        nazwa: 'run_turn',
        channels: {
          internal: {
            kind: 'via',
            operation: 'spawn_child_turn',
            reason:
              'agent wbudowany osiąga bieg tury zleconej wyłącznie przez zlecenie tury; turę, którą prowadzi we własnym wątku, prowadzi bez tej operacji',
          },
          cli: { kind: 'na', reason: 'brak powierzchni CLI — turę zleconą zakłada się wyłącznie z wnętrza tury' },
          mcp: {
            kind: 'na',
            reason:
              'połączenie zewnętrzne nie jest turą: serwer zlecający turę montuje się tylko w wątku czatu najwyższego poziomu, który nie jest wątkiem zleconym, nigdy na zewnątrz',
          },
          rest: { kind: 'na', reason: 'brak powierzchni REST — jedynym wołającym jest tura zleceniodawcy' },
        },
        efekty: ['file', 'db', 'ui-notify'],
        idempotencja: false,
        opisTresci: 'n/a',
        kodyBledow: ['AGENT_ERROR', 'STREAM_IN_PROGRESS', 'RESUME_CONFIG_LOCKED', 'NOT_FOUND'],
        narzedzia: {},
      },
      TOOLS,
    );
  });

  it('[entity:spawn-child-turn] spawn_child_turn: project, agent-mediated, internal direct rendered by transagent-tools-runtransagent, cli/mcp/rest n/a, file/db/ui-notify, not idempotent, no content input, its eleven codes', () => {
    expectOperationMatchesRecord(
      {
        nazwa: 'spawn_child_turn',
        mediacja: 'agent-mediated',
        channels: {
          internal: D,
          cli: { kind: 'na', reason: 'operacja wewnętrzna — osiągalna wyłącznie przez `run_turn` z wnętrza tury' },
          mcp: {
            kind: 'na',
            reason: 'operacja wewnętrzna; połączenie zewnętrzne nie jest turą, więc nie ma tury, z której wątek byłby zlecony',
          },
          rest: {
            kind: 'na',
            reason:
              'operacja wewnętrzna: zleca ją agent w biegu własnej tury, więc żądanie z zewnątrz nie ma tury, z której by ją wykonać',
          },
        },
        efekty: ['file', 'db', 'ui-notify'],
        idempotencja: false,
        opisTresci: 'n/a',
        kodyBledow: [
          'AGENT_ERROR',
          'TIMEOUT',
          'IDLE_TIMEOUT',
          'ABORTED',
          'INVALID_ARGS',
          'NOT_FOUND',
          'STREAM_IN_PROGRESS',
          'RESUME_CONFIG_LOCKED',
          // 2.2.8 (M77 `3wkpfj2n`): `threads:dispatch` refused toward another project.
          'ACCESS_DENIED',
          'PLAN_MODE_UNAVAILABLE',
          'PLAN_MODE_DELEGATION_DENIED',
        ],
        narzedzia: { internal: ['transagent-tools-runtransagent'] },
      },
      TOOLS,
    );
  });

  it('[entity:spawn-child-turn] [section:j9aeyfam] spawn_child_turn: PLAN_MODE_DELEGATION_DENIED after PLAN_MODE_UNAVAILABLE closes the codes (2.2.8: no PROJECT_DELEGATION_DENIED), and `plan-mode-delegation` cited last', () => {
    const op = CATALOG.require('spawn_child_turn');
    expect(op.errorCodes.slice(-2)).toEqual(['PLAN_MODE_UNAVAILABLE', 'PLAN_MODE_DELEGATION_DENIED']);
    expect(op.errorCodes).not.toContain('PROJECT_DELEGATION_DENIED');
    expect(op.errorCodes).toContain('ACCESS_DENIED');
    expect(op.rules).toEqual([
      { id: 'echo-free' },
      { id: 'error-code-once' },
      { id: 'reachable-error-code' },
      { id: 'error-navigation' },
      { id: 'explicit-addressing' },
      {
        id: 'project-addressing',
        exclusion:
          'operacja tury, nie odczytu; projekt celu rozstrzyga wydanie kontekstu dla zlecenia (M31), bez kroku dopuszczalności odczytu',
      },
      { id: 'plan-mode-delegation' },
    ]);
  });
});

/**
 * 2.1.26 — the five M18 tag write rows as their `spec-operation` records declare
 * them: project, direct, all four channels direct, file/db/ui-notify, no content
 * input, the record's own `kodyBledow` (no dedicated `INACTIVE_TYPE` /
 * `ENTITY_NOT_FOUND` any more), and the namesake `reference-tools` tool as the
 * rendering in both agentic channels. The behaviour (`zachowanie`) is held in
 * `mcp/reference-tools.tags.test.ts`.
 */
describe('the M18 tag write rows as their 2.1.26 records declare them', () => {
  const D = { kind: 'direct' } as const;
  const TAG_CHANNELS = { internal: D, cli: { kind: 'na', reason: CLI_NA_TAGS }, mcp: D, rest: D } as const;
  const keys = (name: string) => Object.keys(CATALOG.require(name).inputSchema).sort();
  const tagRow = (nazwa: string, slug: string, idempotencja: boolean, kodyBledow: string[]) =>
    expectOperationMatchesRecord(
      {
        nazwa,
        channels: TAG_CHANNELS,
        efekty: ['file', 'db', 'ui-notify'],
        idempotencja,
        opisTresci: 'n/a',
        kodyBledow,
        narzedzia: { internal: [slug], mcp: [slug] },
      },
      TAG_TOOL_RECORDS,
    );

  it('[entity:create-tag] create_tag: project, direct, all four channels direct, file/db/ui-notify, not idempotent, no content input, codes VALIDATION, SLUG_CONFLICT, rendered by reference-tools · create_tag, no address (the slug is derived, never supplied)', () => {
    const op = tagRow('create_tag', 'reference-tools-create-tag', false, ['VALIDATION', 'SLUG_CONFLICT']);
    expect(operationClassOf(op)).toBe('write');
    expect(keys('create_tag')).toEqual(['color', 'description', 'name']);
    expect(op.errorCodes).not.toContain('NOT_FOUND');
  });

  it('[entity:update-tag] update_tag: project, direct, all four channels direct, file/db/ui-notify, idempotent, no content input, codes VALIDATION, NOT_FOUND, SLUG_CONFLICT, rendered by reference-tools · update_tag, addressed by the tag slug', () => {
    const op = tagRow('update_tag', 'reference-tools-update-tag', true, ['VALIDATION', 'NOT_FOUND', 'SLUG_CONFLICT']);
    expect(operationClassOf(op)).toBe('write');
    expect(keys('update_tag')).toEqual(['data', 'slug']);
  });

  it('[entity:delete-tag] delete_tag: project, direct, all four channels direct, file/db/ui-notify, idempotent, no content input, codes VALIDATION, NOT_FOUND, rendered by reference-tools · delete_tag, addressed by the tag slug', () => {
    const op = tagRow('delete_tag', 'reference-tools-delete-tag', true, ['VALIDATION', 'NOT_FOUND']);
    expect(operationClassOf(op)).toBe('write');
    expect(keys('delete_tag')).toEqual(['slug']);
  });

  it('[entity:tag-entity] tag_entity: project, direct, all four channels direct, file/db/ui-notify, idempotent, no content input, codes VALIDATION, NOT_FOUND (no INACTIVE_TYPE / ENTITY_NOT_FOUND), rendered by reference-tools · tag_entity, addressed by (type, slug) plus the tag list', () => {
    const op = tagRow('tag_entity', 'reference-tools-tag-entity', true, ['VALIDATION', 'NOT_FOUND']);
    expect(operationClassOf(op)).toBe('write');
    expect(op.errorCodes).not.toContain('INACTIVE_TYPE');
    expect(op.errorCodes).not.toContain('ENTITY_NOT_FOUND');
    expect(keys('tag_entity')).toEqual(['slug', 'tags', 'type']);
  });

  it('[entity:untag-entity] untag_entity: project, direct, all four channels direct, file/db/ui-notify, idempotent, no content input, codes VALIDATION, NOT_FOUND (no INACTIVE_TYPE / ENTITY_NOT_FOUND), rendered by reference-tools · untag_entity, addressed by (type, slug) plus the tag list', () => {
    const op = tagRow('untag_entity', 'reference-tools-untag-entity', true, ['VALIDATION', 'NOT_FOUND']);
    expect(operationClassOf(op)).toBe('write');
    expect(op.errorCodes).not.toContain('INACTIVE_TYPE');
    expect(op.errorCodes).not.toContain('ENTITY_NOT_FOUND');
    expect(keys('untag_entity')).toEqual(['slug', 'tags', 'type']);
  });
});

/**
 * 2.1.26 — the whole code catalogue against the window's 80 `spec-operation`
 * records (`tests/helpers/spec-operation-records.ts`), not a sample: every record
 * has its row and every row but the plugin ones the window has no record for has
 * a record; each row answers for the record's fields; and the four L3/M43
 * criteria on `reguly` and `narzedzia` hold for every row at once.
 */
describe("the catalogue against the window's 80 records", () => {
  const RECORD_CHANNEL: Record<ChannelCell['kind'], string> = { direct: 'direct', via: 'via', na: 'n/a' };
  const EFFECT: Record<string, string> = { brak: 'none', plik: 'file', db: 'db', 'ui-notify': 'ui-notify' };
  const IDEMPOTENCE: Record<string, boolean | 'conditional'> = { tak: true, nie: false, warunkowa: 'conditional' };
  const CONTENT_INPUT: Record<string, ContentInputMode> = { dosłowny: 'literal', różnicowy: 'diff', obydwa: 'literal+diff' };
  /** The rows the window carries no record for: plugin-contributed, declared for the profile gate. */
  // 2.1.78 (M44) — none left: a plugin tool's class comes from its own
  // `mcpTool(..., operationClass)` declaration, so the rows that existed only
  // to classify plugin tools for the gate are gone.
  const PLUGIN_ROWS_WITHOUT_RECORD: string[] = [];
  /** The identifiers of M43's domain section (`ke1jxhqh`), as the page declares them. */
  const M43_RULE_IDS = [
    'echo-free',
    'guard-declared',
    'destructive-declared',
    'batch-required',
    'rename-heading-only',
    // 2.1.199 — "Zlecenie z trybu planowania" (`j9aeyfam`), the last subsection of the binding rules.
    'plan-mode-delegation',
    // 2.2.8 — "Operacja towarzysząca" (`1bym2p10`), closed by the record's `towarzyszy`.
    'companion-operation',
    'error-code-once',
    // 2.2.10 — `reachable-error-code` (`2pqs0xky`) and `error-navigation` (`izpfwu3d`) of "Reguły osiągalności i taksonomii błędu".
    'reachable-error-code',
    'error-navigation',
    'explicit-addressing',
    'operation-only-write',
    // 2.1.166 — "Adresowanie projektu" (`r7tzdg5b`), the last subsection of the reachability rules.
    'project-addressing',
    'diff-mode-declared',
    'literal-match',
    'match-count-declared',
    'edit-set-not-procedure',
    'replacements-returned',
    'diff-field-names',
    'claimed-spans-disjoint',
    'insertion-order',
    'delete-exclusive',
    'one-action-per-anchor',
  ];
  /**
   * The agentic `direct` cells whose own record names no tool in that channel.
   * 2.1.43 closes the list: the four records that broke L3 `g8adono9`
   * (`direct-without-tool`) are `n/a` now, so every agentic `direct` cell points
   * at a tool.
   */
  const RECORD_DIRECT_WITHOUT_TOOL: string[] = [];
  /**
   * 2.1.198 (M70 `robuufo2`) — the renderings the catalog declares before their
   * tool lands: the rows of the partial read and the point edit name their
   * `workflow-description-tools` tools as the records do, but the server has no
   * adapter for them yet and leaves them out. Each must still be absent from its
   * server, so the entry goes away with the adapter that brings the tool.
   * `dispatch-tools.get_run_overview`, the other rendering the 2.1.198 records
   * name before this unit, is not pending: `src/server/mcp/dispatch-tools.ts`
   * registers it, so the check holds it like any landed tool.
   */
  const RENDERINGS_WITHOUT_ADAPTER: readonly string[] = [
    'workflow-description-tools.get_workflow_overview',
    'workflow-description-tools.get_workflow_nodes',
    'workflow-description-tools.edit_workflow_description',
  ];

  /** Source files whose tool registrations make up each server a rendering may name. */
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const SERVER_SOURCES: Record<string, string[]> = {
    'c4s-reader': ['src/server/mcp/c4s-reader.ts', 'src/server/mcp/skill-tools.ts'],
    'reference-tools': ['src/server/mcp/reference-tools.ts'],
    'entity-tools': ['src/server/mcp/entity-tools.ts'],
    'page-tools': ['src/server/mcp/page-tools.ts'],
    'brief-tools': ['src/server/mcp/brief-tools.ts'],
    'plan-tools': ['src/server/mcp/plan-tools.ts'],
    'patch-tools': ['src/server/mcp/patch-tools.ts'],
    'transagent-tools': ['src/server/mcp/transagent-tools.ts'],
    'c4s-tools': ['src/server/mcp/c4s-tools.ts'],
    'skill-tools': ['src/server/mcp/skill-tools.ts'],
    'spec-skill-tools': ['src/server/mcp/spec-skill-tools.ts'],
    'workspace-tools': ['src/server/mcp/workspace-tools.ts'],
    'run-tools': ['src/server/mcp/run-tools.ts'],
    // 2.1.193 (M66 `vk0kul02`): `run_workflow`, `stop_workflow`; 2.1.198: `get_run_overview`.
    'dispatch-tools': ['src/server/mcp/dispatch-tools.ts'],
    // 2.1.198 (M66 `vk0kul02`): `get_run_overview`, `get_run_diff`; 2.2.10: `get_run_input`, `get_my_step`, `submit_result`, `validate_result`.
    'workflow-tools': ['src/server/mcp/workflow-tools.ts'],
    // 2.1.134 (M65 `g6kq8zug`): the code writes, `create_patch` and `mark_brief_implemented`.
    'implementation-tools': ['src/server/mcp/implementation-tools.ts'],
    // The server name is a constant of the schema module (`CODE_TOOLS_SERVER`).
    'code-tools': ['src/server/mcp/code-tools.ts', 'src/server/code-root/code-tools-schema.ts'],
    // 2.1.129 (M70): the server name is a constant of the schema module.
    'workflow-description-tools': [
      'src/server/mcp/workflow-description-tools.ts',
      'src/server/workflow-description/workflow-description-tools-schema.ts',
    ],
    'release-tools': ['src/server/mcp/release-tools/index.ts'],
    'endpoint-tools': ['plugins/c4s-plugin-api-contracts/src/entity/endpoint/backend/mcp.ts'],
    'spreadsheet-tools': ['plugins/c4s-plugin-spreadsheets/src/entity/spreadsheet/mcp.ts'],
    // 2.1.119 — no `ac-tools`: `c4s-plugin-ac` declares no backend, so the type
    // has only the host's generic CRUD and no server of its own.
    // The server and tool names are constants in the package's `identity.ts`
    // (`UI_KIT_TOOLS_SERVER`, `UI_KIT_AUDIT_TOOL`), which `mcp.ts` registers by name.
    'ui-kit-component-tools': [
      'plugins/c4s-plugin-host-ui-kit-components/src/entity/ui-kit-component/backend/mcp.ts',
      'plugins/c4s-plugin-host-ui-kit-components/src/identity.ts',
    ],
  };
  /** The plugin `${type}-tools` servers whose tools the record-less plugin rows name. */
  // 2.1.63 — no `diagram-tools`: it ships in the prebuilt `diagrams` envelope,
  // and the host catalog declares none of its tools.
  const PLUGIN_TYPE_SERVERS = ['endpoint-tools', 'spreadsheet-tools', 'ui-kit-component-tools'];
  const sourceOf = (server: string): string | undefined => {
    const files = SERVER_SOURCES[server];
    return files?.map((f) => fs.readFileSync(path.join(repoRoot, f), 'utf-8')).join('\n');
  };
  /** A tool exists when its server's source names the server and registers the tool by name. */
  const toolExists = (rendering: string): boolean => {
    const [server, tool] = rendering.split('.') as [string, string];
    const src = sourceOf(server);
    if (!src || !src.includes(`'${server}'`)) return false;
    if (new RegExp(`\\(\\s*'${tool}'`).test(src)) return true;
    // 2.1.95 (M62 `hi30kf0r`): a server built from the catalog registers each
    // rendered tool through its `ADAPTERS` map, keyed by the tool name.
    if (/\bconst ADAPTERS\b/.test(src) && new RegExp(`^\\s+${tool}:\\s*\\{`, 'm').test(src)) return true;
    // Registered through a named constant: `const X = '<tool>'` in the server's
    // sources, and `X` passed as the first argument of a registration call.
    const constants = [...src.matchAll(new RegExp(`\\b([A-Z][A-Z0-9_]*)\\s*=\\s*'${tool}'`, 'g'))].map((m) => m[1]!);
    return constants.some((name) => new RegExp(`\\(\\s*${name}\\s*,`).test(src));
  };

  const byName = new Map(SPEC_OPERATION_RECORDS.map((r) => [r.nazwa, r]));

  it('every one of the 122 records has its row (2.2.47: mark_patch_rejected, get_command_output; 2.2.43: save_external_skills_locally out; 2.2.8: get_dependencies, list_commands, run_command; 2.2.10: get_run_input, get_my_step, submit_result, validate_result; 2.1.198: get_run_overview, get_run_diff, get_workflow_overview, get_workflow_nodes, edit_workflow_description; 2.1.149: list_workflow_node_types; 2.1.129: list_workflow_templates, import_workflow_template; 2.1.97: reject_shadow; 2.1.98: shadow_conflict; 2.1.106: shadow_file_diff; 2.1.114: run_workflow, stop_workflow; 2.1.118: spec_project_release_show; 2.1.121: get_spec_project_scope in, list_spec_project_briefs and get_spec_project_brief out; 2.1.124: list_runs; 2.1.129: get_workflow_description, list_workflows, update_workflow_description; 2.1.134: write_code_file, smart_replace, move_code_file, delete_code_file), and every other row is a plugin row the window has no record for', () => {
    expect(SPEC_OPERATION_RECORDS).toHaveLength(122);
    expect(byName.size).toBe(122);
    for (const record of SPEC_OPERATION_RECORDS) expect(CATALOG.has(record.nazwa), record.nazwa).toBe(true);
    const withoutRecord = CATALOG.list()
      .filter((op) => !byName.has(op.name))
      .map((op) => op.name)
      .sort();
    expect(withoutRecord).toEqual(PLUGIN_ROWS_WITHOUT_RECORD);
    for (const name of withoutRecord) expect(CATALOG.require(name).contributedBy, name).toBe('plugin');
  });

  it('every row answers for its record: scope, mediation, class, the four channel values (a via / n/a with the record\'s reason), effects, idempotence, error codes once each', () => {
    for (const record of SPEC_OPERATION_RECORDS) {
      const op = CATALOG.require(record.nazwa);
      expect(op.scope, record.nazwa).toBe(record.zasieg);
      expect(op.mediation, record.nazwa).toBe(record.mediacja);
      // 2.2.8 (brief §4.2): the row carries the record's cell and targets, field for field.
      expect(op.przedmiot, `${record.nazwa} przedmiot`).toBe(record.przedmiot);
      expect(op.dzialanie, `${record.nazwa} dzialanie`).toBe(record.dzialanie);
      expect(op.cele, `${record.nazwa} cele`).toEqual(record.cele);
      expect(op.towarzyszy, `${record.nazwa} towarzyszy`).toBe(record.towarzyszy);
      for (const channel of CHANNELS) {
        const cell = op.channels[channel];
        expect(RECORD_CHANNEL[cell.kind], `${record.nazwa}.${channel}`).toBe(record[channel]);
        if (cell.kind !== 'direct') expect(cell.reason, `${record.nazwa}.${channel} reason`).toBe(record.powody[channel]);
        // 2.1.43 — the target of a `via` is its own field, and the reason never opens with "via X —".
        if (cell.kind === 'via') {
          expect(cell.operation, `${record.nazwa}.${channel} target`).toBe(record[`${channel}Via` as const]);
          expect(cell.reason, `${record.nazwa}.${channel} reason prefix`).not.toMatch(/^via\s/);
        } else {
          expect(record[`${channel}Via` as const], `${record.nazwa}.${channel} has a target without a via`).toBeUndefined();
        }
      }
      expect([...op.sideEffects].sort(), record.nazwa).toEqual(record.efekty.map((e) => EFFECT[e]).sort());
      expect(op.idempotent, record.nazwa).toBe(IDEMPOTENCE[record.idempotencja]);
      expect(new Set(op.errorCodes).size, record.nazwa).toBe(op.errorCodes.length);
      const codes = record.kodyBledow.length === 1 && record.kodyBledow[0] === 'n/d' ? [] : record.kodyBledow;
      expect([...op.errorCodes].sort(), record.nazwa).toEqual([...codes].sort());
    }
  });

  it('the content description of every row is an allowed value: a record\'s `dosłowny` / `różnicowy` / `obydwa` is literal / diff / literal+diff, and `n/d` is `n/a` — or no declaration where the row writes no file', () => {
    const allowed = new Set<ContentInputMode | undefined>(['literal', 'diff', 'literal+diff', 'n/a']);
    for (const op of CATALOG.list()) {
      if (op.contentInput !== undefined) expect(allowed.has(op.contentInput), op.name).toBe(true);
      if (op.sideEffects.includes('file')) expect(op.contentInput, op.name).toBeDefined();
    }
    for (const record of SPEC_OPERATION_RECORDS) {
      const op = CATALOG.require(record.nazwa);
      if (record.opisTresci === 'n/d') {
        if (op.sideEffects.includes('file')) expect(op.contentInput, record.nazwa).toBe('n/a');
        else expect([undefined, 'n/a'], record.nazwa).toContain(op.contentInput);
      } else {
        expect(op.contentInput, record.nazwa).toBe(CONTENT_INPUT[record.opisTresci]);
      }
    }
  });

  it('[ac:ac-kazdy-identyfikator-zacytowany-w-polu] every identifier cited in the `rules` of any row occurs in the M43 domain section — and the row cites what its record cites', () => {
    expect([...RULE_IDS]).toEqual(M43_RULE_IDS);
    const vocabulary = new Set(M43_RULE_IDS);
    const cited = new Set<string>();
    for (const op of CATALOG.list()) {
      for (const element of op.rules ?? []) {
        if (element.id === 'n/d') continue;
        cited.add(element.id);
        expect(vocabulary.has(element.id), `${op.name}: ${element.id}`).toBe(true);
      }
    }
    // Every record's `reguly` is carried over identifier for identifier.
    for (const record of SPEC_OPERATION_RECORDS) {
      const op = CATALOG.require(record.nazwa);
      expect(
        (op.rules ?? []).map((e) => ({ id: e.id, ...(e.exclusion !== undefined ? { wykluczenie: e.exclusion } : {}) })),
        record.nazwa,
      ).toEqual(record.reguly);
    }
    // The three rules a record field closes are never cited.
    for (const id of FIELD_CLOSED_RULES) expect(cited.has(id), id).toBe(false);
    // The registry refuses an identifier outside the vocabulary.
    expect(() => new OperationCatalog().register(decl({ rules: [{ id: 'made-up-rule' as RuleId }] }))).toThrow(
      /not an identifier of the M43 rules vocabulary/,
    );
  });

  it('[ac:ac-sekcja-domenowa-m43-definiuje-regule] the M43 rules vocabulary defines `project-addressing`, and a row may cite it', () => {
    expect(RULE_IDS).toContain('project-addressing');
    expect(
      new OperationCatalog().register(decl({ name: 'get_addressed', rules: [{ id: 'project-addressing' }] })).rules,
    ).toEqual([{ id: 'project-addressing' }]);
  });

  it('[ac:ac-wycofana-regula-zostaje-w-sekcji-dome] a withdrawn rule stays in the M43 vocabulary under its identifier, marked as withdrawn', () => {
    // M43 2.2.18 withdraws no rule: the marker is empty and lies inside the vocabulary.
    expect([...WITHDRAWN_RULE_IDS]).toEqual([]);
    for (const id of WITHDRAWN_RULE_IDS) expect(M43_RULE_IDS).toContain(id);
    expect(M43_RULE_IDS).toContain('plan-mode-delegation');
    expect(isWithdrawnRule('plan-mode-delegation')).toBe(false);
    expect(ruleVocabulary().every((r) => !r.withdrawn)).toBe(true);
    // The case built on the marker, the list unchanged: withdrawing
    // `plan-mode-delegation` keeps every identifier, in order, and marks that one.
    const withdrawn = new Set<RuleId>(['plan-mode-delegation']);
    const vocabulary = ruleVocabulary(withdrawn);
    expect(vocabulary.map((r) => r.id)).toEqual(M43_RULE_IDS);
    expect(vocabulary.filter((r) => r.withdrawn).map((r) => r.id)).toEqual(['plan-mode-delegation']);
    expect(isWithdrawnRule('plan-mode-delegation', withdrawn)).toBe(true);
    expect([...RULE_IDS]).toEqual(M43_RULE_IDS);
  });

  it('[ac:ac-z-dwoch-regul-mowiacych-to-samo-innym] of two rules saying the same thing in other words only the one with the older identifier stays active', () => {
    // The vocabulary holds each identifier once, so no sense has two active addresses under one id,
    // and M43 2.2.18 merges no two rules: every identifier is active.
    expect(new Set(RULE_IDS).size).toBe(RULE_IDS.length);
    expect([...RULE_IDS]).toEqual(M43_RULE_IDS);
    const active = ruleVocabulary().filter((r) => !r.withdrawn).map((r) => r.id);
    expect(active).toEqual(M43_RULE_IDS);
    // The withdrawn marker (M43 `hdqhc8xp`) carries no successor and M43 2.2.18 names no successor
    // field, so a merge is read off the marker and the order of `RULE_IDS`: of the two identifiers,
    // the one declared earlier (older) stays active and the younger is withdrawn under its identifier.
    for (const id of WITHDRAWN_RULE_IDS) {
      const index = RULE_IDS.indexOf(id);
      expect(index, id).toBeGreaterThan(0);
      expect(
        RULE_IDS.slice(0, index).some((older) => !isWithdrawnRule(older)),
        `${id}: no older active identifier precedes it`,
      ).toBe(true);
    }
    // The case built on the marker: M43 merges `error-navigation` into the older `error-code-once`.
    const older: RuleId = 'error-code-once';
    const younger: RuleId = 'error-navigation';
    expect(RULE_IDS.indexOf(older)).toBeLessThan(RULE_IDS.indexOf(younger));
    const merged = new Set<RuleId>([younger]);
    const vocabulary = ruleVocabulary(merged);
    // Both identifiers stay, in order; only the older is active.
    expect(vocabulary.map((r) => r.id)).toEqual(M43_RULE_IDS);
    expect(vocabulary.find((r) => r.id === older)).toEqual({ id: older, withdrawn: false });
    expect(vocabulary.find((r) => r.id === younger)).toEqual({ id: younger, withdrawn: true });
    expect(vocabulary.filter((r) => r.withdrawn).map((r) => r.id)).toEqual([younger]);
    // A row bound by the merged sense cites the surviving older identifier, not the withdrawn one.
    const cat = new OperationCatalog();
    const row = cat.register(decl({ name: 'get_merged_sense', rules: [{ id: older }] }));
    expect(row.rules).toEqual([{ id: older }]);
    expect((row.rules ?? []).some((e) => isWithdrawnRule(e.id as RuleId, merged))).toBe(false);
    // No catalog row cites, as binding, an identifier M43 withdraws today.
    for (const op of CATALOG.list()) {
      for (const element of op.rules ?? []) {
        if (element.id === 'n/d' || element.exclusion !== undefined) continue;
        expect(isWithdrawnRule(element.id), `${op.name}: ${element.id}`).toBe(false);
      }
    }
  });

  it('[ac:ac-regula-ktora-przestaje-wiazac-czesc-o] a rule that stops binding some operations but still binds others stays in the M43 vocabulary unchanged under its identifier', () => {
    // Every rule the catalog still binds — cited by at least one row, or closed by a record field — stays
    // in `RULE_IDS` under its identifier, at its M43 position, active and without the withdrawn mark.
    const citedBy = new Map<string, string[]>();
    for (const op of CATALOG.list()) {
      for (const element of op.rules ?? []) {
        if (element.id === 'n/d' || element.exclusion !== undefined) continue;
        citedBy.set(element.id, [...(citedBy.get(element.id) ?? []), op.name]);
      }
    }
    const binding = new Set<string>([...citedBy.keys(), ...FIELD_CLOSED_RULES]);
    expect(binding.size).toBeGreaterThan(0);
    const vocabulary = ruleVocabulary();
    for (const id of binding) {
      const index = M43_RULE_IDS.indexOf(id);
      expect(index, id).toBeGreaterThanOrEqual(0);
      expect(RULE_IDS[index], id).toBe(id);
      expect(vocabulary[index], id).toEqual({ id, withdrawn: false });
      expect(isWithdrawnRule(id as RuleId), id).toBe(false);
    }
    // The case itself: a rule several rows cite stops binding part of them.
    const shared = [...citedBy.entries()].find(([, names]) => names.length >= 2);
    expect(shared, 'a rule cited by at least two rows').toBeDefined();
    const ruleId = shared![0] as RuleId;
    const before = ruleVocabulary();
    const cat = new OperationCatalog();
    // Both rows cite it, then the second no longer does: the first still binds it.
    expect(cat.register(decl({ name: 'get_still_bound', rules: [{ id: ruleId }] })).rules).toEqual([{ id: ruleId }]);
    expect(cat.register(decl({ name: 'get_once_bound', rules: [{ id: ruleId }] })).rules).toEqual([{ id: ruleId }]);
    const released = new OperationCatalog();
    released.register(decl({ name: 'get_still_bound', rules: [{ id: ruleId }] }));
    expect(released.register(decl({ name: 'get_once_bound', rules: [{ id: 'n/d' }] })).rules).toEqual([{ id: 'n/d' }]);
    expect(released.list().filter((op) => (op.rules ?? []).some((e) => e.id === ruleId)).map((op) => op.name)).toEqual([
      'get_still_bound',
    ]);
    // The vocabulary does not move: same identifiers, same order, the rule still active.
    expect(ruleVocabulary()).toEqual(before);
    expect([...RULE_IDS]).toEqual(M43_RULE_IDS);
    expect(isWithdrawnRule(ruleId)).toBe(false);
    expect([...WITHDRAWN_RULE_IDS]).not.toContain(ruleId);
  });

  it('[ac:ac-regula-wiazaca-wylacznie-operacje-jed] no identifier of the shared rules binds the operations of one module only: every active rule no record field closes is cited, as binding, by records of more than one owner', () => {
    // The owner tag (L3 `g8adono9`: `mNN` / `srv-{server}`) of the records this check reads, as the
    // `spec-operation` records of 2.2.18 carry it. The mirror of the records carries no tags, so the
    // map names the records that witness each rule's owners; a rule's owner set below is therefore a
    // lower bound, and a rule whose binding citers are not all here must still show two owners.
    const OWNER_TAG: Record<string, string> = {
      describe_types: 'm39',
      find_references: 'm19',
      get_entities: 'm39',
      get_page: 'm39',
      list_tags: 'm39',
      overview: 'm39',
      resolve_identity: 'm39',
      search_pages: 'm39',
      spawn_child_turn: 'm46',
      update_plan: 'm10',
      update_sections: 'm06',
    };
    for (const tag of Object.values(OWNER_TAG)) expect(isOwnerTag(tag), tag).toBe(true);
    /**
     * The rules M43 2.2.18 declares as shared although only one module's records cite them, with why
     * the test holds them apart instead of failing. M43 describes no such exception; the contradiction
     * is filed as a patch to app-spec 2.2.18, and the entry goes away once the release resolves it.
     */
    const SINGLE_OWNER_RULES: Record<string, { owner: string; reason: string }> = {
      'plan-mode-delegation': {
        owner: 'm46',
        reason:
          'M43 `j9aeyfam` declares it in the shared vocabulary, but in 2.2.18 only `spawn-child-turn` (m46) cites it — filed as a patch, not removed from the vocabulary: M43 declares it.',
      },
    };
    const bindingCiters = new Map<string, string[]>();
    for (const op of CATALOG.list()) {
      for (const element of op.rules ?? []) {
        if (element.id === 'n/d' || element.exclusion !== undefined) continue;
        bindingCiters.set(element.id, [...(bindingCiters.get(element.id) ?? []), op.name]);
      }
    }
    const active = RULE_IDS.filter((id) => !FIELD_CLOSED_RULES.has(id) && !isWithdrawnRule(id));
    expect(active.length).toBeGreaterThan(0);
    for (const id of active) {
      const citers = bindingCiters.get(id) ?? [];
      expect(citers.length, `${id}: cited as binding by no row`).toBeGreaterThan(0);
      const owners = new Set(citers.filter((name) => name in OWNER_TAG).map((name) => OWNER_TAG[name]!));
      const exception = SINGLE_OWNER_RULES[id];
      if (exception) {
        // The exception holds only while it is what it says: every binding citer known, one owner.
        expect(exception.reason.trim().length, id).toBeGreaterThan(0);
        for (const name of citers) expect(name in OWNER_TAG, `${id}: ${name} has no owner tag here`).toBe(true);
        expect([...owners], id).toEqual([exception.owner]);
        continue;
      }
      expect(owners.size, `${id}: owners ${[...owners].join(', ') || '(none)'} of ${citers.join(', ')}`).toBeGreaterThan(1);
    }
    // Every exception names an active identifier of the vocabulary.
    for (const id of Object.keys(SINGLE_OWNER_RULES)) expect(active, id).toContain(id);
    // The rules a record field closes are never cited: their owner set is empty by construction.
    for (const id of FIELD_CLOSED_RULES) expect(bindingCiters.has(id), id).toBe(false);
  });

  it('[ac:ac-wyszukiwanie-rekordow-po-reguly-id-wy] searching records by `reguly[].id` lists every record citing an identifier the rules vocabulary does not hold', () => {
    // The window's records cite only identifiers of the vocabulary (or `n/d`): the search finds none.
    expect(recordsCitingUnknownRules(SPEC_OPERATION_RECORDS)).toEqual([]);
    // A set with a made-up identifier: every record citing it is listed, the one citing a real rule is not.
    const records = [
      { nazwa: 'first_made_up', reguly: [{ id: 'echo-free' }, { id: 'made-up-rule' }] },
      { nazwa: 'valid_only', reguly: [{ id: 'echo-free' }, { id: 'error-code-once' }] },
      { nazwa: 'second_made_up', reguly: [{ id: 'made-up-rule', wykluczenie: 'does not bind' }] },
      { nazwa: 'no_rule', reguly: [{ id: 'n/d' }] },
    ];
    const found = recordsCitingUnknownRules(records);
    expect(found).toEqual([
      { nazwa: 'first_made_up', id: 'made-up-rule' },
      { nazwa: 'second_made_up', id: 'made-up-rule' },
    ]);
    expect(found.map((f) => f.nazwa)).not.toContain('valid_only');
    expect(found.map((f) => f.nazwa)).not.toContain('no_rule');
  });

  it('[ac:ac-kazdy-rekord-spec-operation-odczytu-o] every project-scoped read rendered in `internal` or `mcp` by the reader cites `project-addressing` — bound, or `check_consistency` excluded with its reason; `list_plans` cites it only as an exclusion', () => {
    const PROJECT_ADDRESSED_READS = [
      'describe_types',
      'find_references',
      'get_entities',
      'get_field_content',
      'get_page_outline',
      'get_page',
      'get_sections',
      'list_entities',
      'list_pages',
      'list_tags',
      'overview',
      'resolve_identity',
      'search_entities',
      'search_pages',
    ];
    for (const name of PROJECT_ADDRESSED_READS) {
      const record = byName.get(name)!;
      expect(record.zasieg, name).toBe('project');
      expect(record.internal === 'direct' || record.mcp === 'direct', name).toBe(true);
      const citation = CATALOG.require(name).rules?.find((e) => e.id === 'project-addressing');
      expect(citation, name).toEqual({ id: 'project-addressing' });
    }
    expect(CATALOG.require('check_consistency').rules?.find((e) => e.id === 'project-addressing')).toEqual({
      id: 'project-addressing',
      exclusion:
        'Kanał `internal` nie przyjmuje `project`: to diagnostyka własnego projektu, a naprawa naruszeń innego projektu należy do jego autora.',
    });
    // The fifteen are exactly the project-scoped reads the reader (`c4s-reader`) renders
    // outside the skill package reads.
    const readerReads = SPEC_OPERATION_RECORDS.filter(
      (r) =>
        r.zasieg === 'project' &&
        (r.narzedzia.mcp ?? []).some((t) => t.startsWith('c4s-reader-')) &&
        !(r.narzedzia.mcp ?? []).some((t) => /^c4s-reader-(list-skills|load-skill-file)$/.test(t)),
    ).map((r) => r.nazwa);
    expect([...readerReads].sort()).toEqual([...PROJECT_ADDRESSED_READS, 'check_consistency'].sort());
    // 2.1.193 (M36 `9p8nltkf`): `list_plans` cites the rule, but excluded — never bound.
    expect(CATALOG.require('list_plans').rules?.find((e) => e.id === 'project-addressing')).toEqual({
      id: 'project-addressing',
      exclusion: 'lista wybiera adres do przypięcia w tym projekcie; w innym projekcie przypięcie niesie zlecenie tury z project (M46)',
    });
  });

  it('[ac:ac-w-turze-projektu-z-mozliwoscia-cross] [section:9p8nltkf] no plan, brief or patch read in `internal` takes `project` — each cites `project-addressing` excluded (M36 thread isolation)', () => {
    const ARTIFACT_EXCLUSION = 'odczyt artefaktu związanego z pracą wątku; artefakt innego projektu nie jest z nią związany (M36)';
    const LIST_EXCLUSION = 'lista wybiera adres do przypięcia w tym projekcie; w innym projekcie przypięcie niesie zlecenie tury z project (M46)';
    for (const name of ['list_briefs', 'list_patches']) {
      expect(Object.keys(CATALOG.require(name).inputSchema), name).not.toContain('project');
      expect(CATALOG.require(name).rules?.find((e) => e.id === 'project-addressing'), name).toEqual({ id: 'project-addressing', exclusion: LIST_EXCLUSION });
    }
    for (const name of ['get_plan', 'get_plan_version', 'list_plan_versions', 'get_brief', 'get_brief_version', 'list_brief_versions', 'get_patch']) {
      const op = CATALOG.require(name);
      expect(Object.keys(op.inputSchema), name).not.toContain('project');
      expect(op.rules?.find((e) => e.id === 'project-addressing'), name).toEqual({
        id: 'project-addressing',
        exclusion: ARTIFACT_EXCLUSION,
      });
    }
    expect(Object.keys(CATALOG.require('list_plans').inputSchema)).not.toContain('project');
  });

  it('[ac:ac-deklaracje-narzedzi-klasy-write-w-kan] no `write`-class operation rendered in `internal` declares a `project` parameter', () => {
    const writes = CATALOG.list().filter((op) => operationClassOf(op) === 'write' && op.channels.internal.kind === 'direct');
    expect(writes.length).toBeGreaterThan(0);
    for (const op of writes) expect(Object.keys(op.inputSchema), op.name).not.toContain('project');
  });

  it('[ac:ac-kazdy-rekord-spec-operation-zlecajacy] every operation dispatching work in `internal` with a `project` parameter cites `project-addressing` — `spawn_child_turn` with its record\'s exclusion, any other bound', () => {
    // Work dispatch: neither a read (the read variant has its own criterion) nor
    // the peer consultation (`ask`, addressed through the registry, M11).
    const dispatching = CATALOG.list().filter(
      (op) =>
        operationClassOf(op) !== 'read' &&
        operationClassOf(op) !== 'peer' &&
        op.channels.internal.kind === 'direct' &&
        Object.prototype.hasOwnProperty.call(op.inputSchema, 'project'),
    );
    // 2.1.193 — `spawn_child_turn` takes `project` (M46 `4sbakmtp`); its record
    // cites the rule with an exclusion: a turn, not a read, whose target
    // project settles the context release for the delegation (M31).
    expect(dispatching.map((op) => op.name)).toContain('spawn_child_turn');
    const SPAWN_EXCLUSION =
      'operacja tury, nie odczytu; projekt celu rozstrzyga wydanie kontekstu dla zlecenia (M31), bez kroku dopuszczalności odczytu';
    for (const op of dispatching) {
      expect(
        (op.rules ?? []).find((e) => e.id === 'project-addressing'),
        op.name,
      ).toEqual(
        op.name === 'spawn_child_turn'
          ? { id: 'project-addressing', exclusion: SPAWN_EXCLUSION }
          : { id: 'project-addressing' },
      );
    }
  });

  it('[ac:ac-kazdy-wiersz-katalogu-operacji-ma-nie] every row with a record has a non-empty `rules` list — identifiers, elements with an exclusion, or one `n/d`', () => {
    for (const record of SPEC_OPERATION_RECORDS) {
      const rules = CATALOG.require(record.nazwa).rules;
      expect(rules, record.nazwa).toBeDefined();
      expect(rules!.length, record.nazwa).toBeGreaterThan(0);
      const nd = rules!.filter((e) => e.id === 'n/d');
      // `n/d` is the one element of a row nothing binds, never beside another.
      if (nd.length > 0) expect(rules, record.nazwa).toEqual([{ id: 'n/d' }]);
    }
    const cat = new OperationCatalog();
    expect(() => cat.register(decl({ name: 'get_empty', rules: [] }))).toThrow(/'rules' is empty/);
    expect(() => cat.register(decl({ name: 'get_mixed', rules: [{ id: 'n/d' }, { id: 'echo-free' }] }))).toThrow(
      /'n\/d' stands alone/,
    );
    expect(cat.register(decl({ name: 'get_unbound', rules: [{ id: 'n/d' }] })).rules).toEqual([{ id: 'n/d' }]);
    expect(
      cat.register(decl({ name: 'get_excluded', rules: [{ id: 'echo-free', exclusion: 'nie mutuje' }] })).rules,
    ).toEqual([{ id: 'echo-free', exclusion: 'nie mutuje' }]);
  });

  it('[ac:ac-pole-reguly-wiersza-katalogu-nie-zawi] no `rules` element of any row is a descriptive sentence: each carries a rule identifier and, at most, the reason of its exclusion', () => {
    const IDENTIFIER = /^(?:[a-z]+(?:-[a-z]+)*|n\/d)$/;
    let exclusions = 0;
    for (const op of CATALOG.list()) {
      for (const element of op.rules ?? []) {
        expect(Object.keys(element).every((k) => k === 'id' || k === 'exclusion'), `${op.name}: ${JSON.stringify(element)}`).toBe(true);
        expect(element.id, op.name).toMatch(IDENTIFIER);
        if (element.exclusion !== undefined) {
          exclusions += 1;
          expect(element.exclusion.trim().length, `${op.name}: ${element.id}`).toBeGreaterThan(0);
          expect(element.exclusion.length, `${op.name}: ${element.id}`).toBeLessThanOrEqual(300);
        }
      }
    }
    // As many exclusions as the window's records carry (twenty), none dropped and none added.
    expect(exclusions).toBe(SPEC_OPERATION_RECORDS.flatMap((r) => r.reguly).filter((e) => e.wykluczenie !== undefined).length);
    const cat = new OperationCatalog();
    expect(() =>
      cat.register(
        decl({ rules: [{ id: 'Wyjście nie powtarza treści przekazanej w parametrze.' as RuleId }] }),
      ),
    ).toThrow(OperationCatalogError);
    expect(() =>
      cat.register(decl({ name: 'get_extra', rules: [{ id: 'echo-free', note: 'zwraca adres skutku' } as unknown as RuleCitation] })),
    ).toThrow(/only 'id' and 'exclusion'/);
  });

  it('[ac:ac-wiersz-katalogu-operacji-o-wartosci-d] every row with `direct` in `internal` or `mcp` points in `renderings` at a tool rendering it in that channel, as its record\'s `narzedzia` names it', () => {
    const withoutTool: string[] = [];
    const recordless = new Set(PLUGIN_ROWS_WITHOUT_RECORD);
    for (const op of CATALOG.list()) {
      if (recordless.has(op.name)) {
        // A plugin row the window has no record for: the host core names no
        // plugin server, so the row carries no `renderings`. Its `direct` cells
        // are rendered by the contributing plugin's own `${type}-tools` server,
        // mounted at runtime — which must register a tool under the row's name.
        expect(op.contributedBy, op.name).toBe('plugin');
        expect(op.renderings, op.name).toBeUndefined();
        const servers = PLUGIN_TYPE_SERVERS.filter((server) => toolExists(`${server}.${op.name}`));
        expect(servers.length, `${op.name}: no plugin type server registers it`).toBe(1);
        continue;
      }
      for (const channel of ['internal', 'mcp'] as const) {
        const named = op.renderings?.[channel] ?? [];
        if (op.channels[channel].kind === 'direct') {
          if (named.length === 0) withoutTool.push(`${op.name}.${channel}`);
        } else {
          expect(named, `${op.name}.${channel} is not direct but names a rendering`).toEqual([]);
        }
        // Every named rendering is a tool its server registers — but the ones
        // whose adapter has not landed yet, which the server must not carry.
        for (const rendering of named) {
          expect(toolExists(rendering), rendering).toBe(!RENDERINGS_WITHOUT_ADAPTER.includes(rendering));
        }
      }
    }
    // The only direct cells without a tool are the records' own (see RECORD_DIRECT_WITHOUT_TOOL).
    expect(withoutTool.sort()).toEqual(RECORD_DIRECT_WITHOUT_TOOL);
    for (const cell of RECORD_DIRECT_WITHOUT_TOOL) {
      const [name, channel] = cell.split('.') as [string, 'internal' | 'mcp'];
      const record = byName.get(name)!;
      expect(record[channel], cell).toBe('direct');
      expect(record.narzedzia[channel], cell).toBeUndefined();
    }
    // `renderings` is exactly the record's `narzedzia`, each slug resolved to `<server>.<tool>`.
    for (const record of SPEC_OPERATION_RECORDS) {
      const op = CATALOG.require(record.nazwa);
      const expected: Partial<Record<'internal' | 'mcp', string[]>> = {};
      for (const [channel, slugs] of Object.entries(record.narzedzia) as Array<['internal' | 'mcp', string[]]>) {
        expected[channel] = slugs.map((slug) => {
          const tool = CATALOGUE_TOOL_RECORDS[slug];
          expect(tool, `mcp-tool record ${slug}`).toBeDefined();
          return `${tool!.server}.${tool!.name}`;
        });
      }
      expect(op.renderings ?? {}, record.nazwa).toEqual(expected);
    }
  });

  it('[ac:ac-kazdy-rekord-mcp-tool-hosta-jest-wska] every tool a host server registers is named by a `spec-operation` record — the engine\'s `workflow-tools` included, with no list of exceptions', () => {
    // M43 `p3th8bt4`: an MCP tool is always the rendering of an operation, so a
    // host tool without a record pointing at it is a wire contract without an
    // owner. A plugin type server (`PLUGIN_TYPE_SERVERS`) is owned by its type
    // page, not by a host module, and stays out of this check.
    const HOST_SERVERS = Object.keys(SERVER_SOURCES).filter((server) => !PLUGIN_TYPE_SERVERS.includes(server));
    /** `<server>.<tool>` of every tool any record names in `internal` or `mcp`. */
    const named = new Set<string>();
    for (const record of SPEC_OPERATION_RECORDS) {
      for (const slugs of Object.values(record.narzedzia)) {
        for (const slug of slugs ?? []) {
          const tool = CATALOGUE_TOOL_RECORDS[slug];
          if (tool) named.add(`${tool.server}.${tool.name}`);
        }
      }
    }
    // The candidate tool names: every catalog row, every `mcp-tool` record, and
    // every tool a host server's source registers under a literal name.
    const candidates = new Set<string>([
      ...CATALOG.list().map((op) => op.name),
      ...Object.values(CATALOGUE_TOOL_RECORDS).map((tool) => tool.name),
    ]);
    for (const server of HOST_SERVERS) {
      for (const match of (sourceOf(server) ?? '').matchAll(/\bmcpTool\(\s*'([a-z][a-z0-9_]*)'/g)) candidates.add(match[1]!);
    }
    // The external surface merges its servers under one name (`c4s-reader`,
    // `EXTERNAL_MCP_SERVER_NAME`), and the sources it shares with another server
    // (`skill-tools.ts`, whose `list_skills` only the external build registers)
    // are rendered there: such a tool is named by the record under that name.
    const EXTERNAL_SERVER = 'c4s-reader';
    const sharesExternalSource = (server: string): boolean =>
      server !== EXTERNAL_SERVER && (SERVER_SOURCES[server] ?? []).every((f) => SERVER_SOURCES[EXTERNAL_SERVER]!.includes(f));
    const registered: string[] = [];
    const withoutRecord: string[] = [];
    for (const server of HOST_SERVERS) {
      for (const tool of candidates) {
        const rendering = `${server}.${tool}`;
        if (!toolExists(rendering)) continue;
        registered.push(rendering);
        const covered = named.has(rendering) || (sharesExternalSource(server) && named.has(`${EXTERNAL_SERVER}.${tool}`));
        if (!covered) withoutRecord.push(rendering);
      }
    }
    expect(withoutRecord.sort()).toEqual([]);
    // The engine's tools are held like any other: all six are registered and named.
    for (const tool of ['get_my_step', 'get_run_input', 'submit_result', 'validate_result', 'get_run_overview', 'get_run_diff']) {
      expect(registered, `workflow-tools.${tool}`).toContain(`workflow-tools.${tool}`);
      expect(named.has(`workflow-tools.${tool}`), `workflow-tools.${tool}`).toBe(true);
    }
  });
});

/**
 * 2.1.43 — the data wave of the `spec-operation` records: the `cli` cells no
 * command renders, the brief and turn operations the external server does not
 * carry, the patch reads that gained their own REST rendering, and the `via`
 * reasons that no longer repeat their target. The whole-catalogue test above
 * holds every row against the record; this block pins the changed rows by value.
 */
describe('the 2.1.43 catalogue wave', () => {
  const CLI_NA_BRIEF = 'Komendy nie zaprojektowano: komendy briefu tworzą, czytają i oznaczają brief, ale go nie edytują.';
  const CLI_NA_PROJ = "Komendy nie zaprojektowano; `c4s list-workspaces` czyta rejestr workspace'ów, a nie listę projektów serwera.";
  const CLI_NA_ABORT = 'Komendy nie zaprojektowano: przerwanie tury z terminala nie ma kontrybucji w rejestrze komend.';
  const kinds = (name: string) => {
    const c = CATALOG.require(name).channels;
    return [c.internal.kind, c.cli.kind, c.mcp.kind, c.rest.kind].map((k) => ({ direct: 'D', via: 'V', na: 'N' })[k]).join('/');
  };

  it.each([
    ['create_entities', CLI_NA_ENTITY],
    ['delete_entities', CLI_NA_ENTITY],
    ['update_entities', CLI_NA_ENTITY],
    ['link_dto', CLI_NA_ENTITY],
    ['unlink_dto', CLI_NA_ENTITY],
    ['create_page', CLI_NA_PAGES],
    ['delete_page', CLI_NA_PAGES],
    ['update_page', CLI_NA_PAGES],
    ['move_page', CLI_NA_PAGES],
    ['create_tag', CLI_NA_TAGS],
    ['delete_tag', CLI_NA_TAGS],
    ['update_tag', CLI_NA_TAGS],
    ['tag_entity', CLI_NA_TAGS],
    ['untag_entity', CLI_NA_TAGS],
    ['update_sections', CLI_NA_SECTION],
    ['list_projects', CLI_NA_PROJ],
  ])('%s: cli is n/a with the record\'s reason, the other channels direct', (name, reason) => {
    registerCoreOperations();
    expect(CATALOG.require(name).channels.cli).toEqual(na(reason));
    expect(kinds(name)).toBe('D/N/D/D');
  });

  it('update_brief: cli and mcp are n/a with the record\'s reasons (a project with briefs has no external MCP surface), internal and rest direct', () => {
    registerCoreOperations();
    const c = CATALOG.require('update_brief').channels;
    expect(c.cli).toEqual(na(CLI_NA_BRIEF));
    expect(c.mcp).toEqual(
      na('projekt z briefami nie ma powierzchni zewnętrznej MCP: ta wymaga stron, których projekt codebase nie ma'),
    );
    expect(kinds('update_brief')).toBe('D/N/N/D');
  });

  it('abort_turn: rest is the only rendering, every other channel n/a with the record\'s reason', () => {
    registerCoreOperations();
    const c = CATALOG.require('abort_turn').channels;
    expect(kinds('abort_turn')).toBe('N/N/N/D');
    expect(c.internal).toEqual(
      na('moduł tury nie wnosi narzędzia agentowego: przerwanie zleca wołający spoza tury, który zna jej adres (UI albo klient trasy REST), a nie agent wewnątrz biegnącej tury'),
    );
    expect(c.cli).toEqual(na(CLI_NA_ABORT));
    expect(c.mcp).toEqual(
      na('moduł tury nie wnosi narzędzia MCP; przerwanie z zewnątrz renderuje wyłącznie trasa REST, którą woła klient zlecający turę'),
    );
  });

  it('create_brief, list_briefs, mark_brief_implemented: the external server carries none of them', () => {
    registerCoreOperations();
    expect(kinds('create_brief')).toBe('N/D/N/D');
    expect(kinds('list_briefs')).toBe('D/D/N/D');
    // 2.1.121: `mark_brief_implemented` is internal (implementation-tools).
    expect(kinds('mark_brief_implemented')).toBe('D/D/N/D');
    const noExternal = 'projekt z briefami nie ma powierzchni zewnętrznej MCP: ta wymaga stron, których projekt codebase nie ma';
    expect(CATALOG.require('create_brief').channels.mcp).toEqual(na(noExternal));
    expect(CATALOG.require('list_briefs').channels.mcp).toEqual(na(noExternal));
    expect(CATALOG.require('mark_brief_implemented').channels.internal).toEqual(direct());
    expect(CATALOG.require('mark_brief_implemented').channels.mcp).toEqual(
      na(`${noExternal}; znacznik ustawia węzeł przebiegu, implementer przez \`c4s mark-brief-implemented\` albo użytkownik w UI`),
    );
  });

  it('get_patch, mark_patch_applied and mark_patch_rejected: rest is direct, with no reason and no via', () => {
    registerCoreOperations();
    for (const name of ['get_patch', 'mark_patch_applied', 'mark_patch_rejected']) {
      expect(kinds(name), name).toBe('D/N/N/D');
      expect(CATALOG.require(name).channels.rest, name).toEqual({ kind: 'direct' });
    }
  });

  it('run_turn and search_link_targets: the via target is its own field and the reason does not open with "via"', () => {
    registerCoreOperations();
    const run = CATALOG.require('run_turn').channels.internal;
    expect(run).toMatchObject({ kind: 'via', operation: 'spawn_child_turn' });
    const search = CATALOG.require('search_link_targets').channels;
    for (const channel of ['internal', 'cli', 'mcp'] as const) {
      expect(search[channel], channel).toMatchObject({ kind: 'via', operation: 'search_pages' });
    }
    expect(kinds('run_turn')).toBe('V/N/N/N');
    expect(kinds('search_link_targets')).toBe('V/V/V/D');
  });

  it('no via reason in the catalogue opens with "via <operation> —"', () => {
    registerCoreOperations();
    for (const op of CATALOG.list()) {
      for (const channel of CHANNELS) {
        const cell = op.channels[channel];
        if (cell.kind === 'via') expect(cell.reason, `${op.name}.${channel}`).not.toMatch(/^via\s/);
      }
    }
  });
});

/**
 * 2.1.46 — the M17 shadow comparison (record `shadow-diff`): one row, rendered
 * only by its REST route `GET /api/shadow-diff`. Its behaviour (modes, flags,
 * refusals, read-only) is tested against a real repository next to the route
 * (`src/server/routes/shadow-diff.test.ts`).
 */
describe('the 2.1.46 shadow_diff row', () => {
  it('[entity:shadow-diff] shadow_diff: workspace (2.1.121), direct, internal/cli/mcp n/a with the record\'s reason, rest direct (GET /api/shadow-diff), no effects, idempotent, no content input, codes SHADOW_NOT_FOUND / GIT_UNAVAILABLE / VALIDATION once each, rules error-code-once + echo-free (nie mutuje), no renderings, addressed by the shadow id', () => {
    registerCoreOperations();
    const op = CATALOG.require('shadow_diff');
    const reason = 'w tej iteracji wyłącznie podgląd w interfejsie; renderowanie agentowe odłożone (przegląd otwarty)';
    expect(op.scope).toBe('workspace');
    expect(op.mediation).toBe('direct');
    expect(operationClassOf(op)).toBe('read');
    expect(op.channels).toEqual({ internal: na(reason), cli: na(reason), mcp: na(reason), rest: direct() });
    expect(op.sideEffects).toEqual(['none']);
    expect(op.idempotent).toBe(true);
    expect(op.contentInput).toBeUndefined();
    expect([...op.errorCodes].sort()).toEqual(['GIT_UNAVAILABLE', 'SHADOW_NOT_FOUND', 'VALIDATION']);
    expect(op.rules).toEqual([{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }]);
    expect(op.renderings).toBeUndefined();
    expect(Object.keys(op.inputSchema)).toEqual(['repoRoot', 'ref']);
    // The REST rendering of its two own codes.
    expect(httpStatusForCode('SHADOW_NOT_FOUND')).toBe(404);
    expect(httpStatusForCode('GIT_UNAVAILABLE')).toBe(400);
    expect(httpStatusForCode('VALIDATION')).toBe(400);
  });
});

/**
 * 2.1.98 — the M56 conflict preview (record `shadow-conflict`): one row,
 * rendered only by its REST route `GET /api/shadow-conflict`. Its behaviour
 * (the split into hunks, the refusals, the entity of a conflicted file) is
 * tested against real repositories next to the route
 * (`src/server/routes/shadow-conflict.test.ts`).
 */
describe('the 2.1.98 shadow_conflict row', () => {
  it('[entity:shadow-conflict] shadow_conflict: workspace (2.1.121), direct, read, internal/cli/mcp n/a with the record\'s reason, rest direct (GET /api/shadow-conflict), no effects, idempotent, no content input, codes SHADOW_NOT_FOUND / SHADOW_CONFLICT_NOT_FOUND / GIT_UNAVAILABLE / VALIDATION once each with their REST statuses, rules error-code-once + echo-free (nie mutuje), no renderings, addressed by the shadow id and the conflicted file\'s path, one target, no budget and no truncation', () => {
    registerCoreOperations();
    const op = CATALOG.require('shadow_conflict');
    const reason = 'w tej iteracji wyłącznie podgląd w interfejsie; renderowanie agentowe odłożone (przegląd otwarty)';
    expect(op.scope).toBe('workspace');
    expect(op.mediation).toBe('direct');
    expect(operationClassOf(op)).toBe('read');
    expect(op.channels).toEqual({ internal: na(reason), cli: na(reason), mcp: na(reason), rest: direct() });
    expect(op.sideEffects).toEqual(['none']);
    expect(op.idempotent).toBe(true);
    expect(op.contentInput).toBeUndefined();
    expect(op.rules).toEqual([{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }]);
    expect(op.renderings).toBeUndefined();
    // `adresowanie`: the repository, the shadow id and the conflicted file's path; `krotnosc`: one target.
    expect(Object.keys(op.inputSchema)).toEqual(['repoRoot', 'ref', 'path']);
    // `zachowanie`: refuses before reading the content, never an empty result; no budget, no truncation.
    expect(op.summary).toContain('refuses before reading the content, never with an empty result');
    expect(op.summary).toContain('no budget, no truncation');
    const statuses: Record<string, number> = {
      SHADOW_NOT_FOUND: 404,
      SHADOW_CONFLICT_NOT_FOUND: 404,
      GIT_UNAVAILABLE: 400,
      VALIDATION: 400,
    };
    expect([...op.errorCodes].sort()).toEqual(Object.keys(statuses).sort());
    expect(new Set(op.errorCodes).size).toBe(op.errorCodes.length);
    for (const [code, status] of Object.entries(statuses)) expect(httpStatusForCode(code), code).toBe(status);
  });
});

/**
 * 2.1.106 — the M56 preview of a file outside the specification (record
 * `shadow-file-diff`): one row, rendered only by its REST route
 * `GET /api/shadow-file-diff`. Its behaviour (the status, the hunks, the
 * project of the path, the refusals) is tested against real repositories next
 * to the route (`src/server/routes/shadow-file-diff.test.ts`).
 */
describe('the 2.1.106 shadow_file_diff row', () => {
  it('[entity:shadow-file-diff] shadow_file_diff: workspace (2.1.121), direct, read, internal/cli/mcp n/a with the record\'s reason, rest direct (GET /api/shadow-file-diff), no effects, idempotent, no content input, codes SHADOW_NOT_FOUND / SHADOW_FILE_NOT_FOUND / GIT_UNAVAILABLE / VALIDATION once each with their REST statuses, rules error-code-once + echo-free (nie mutuje), no renderings, addressed by the shadow id and the path of a file outside the specification, one target, no budget and no truncation', () => {
    registerCoreOperations();
    const op = CATALOG.require('shadow_file_diff');
    const reason = 'w tej iteracji wyłącznie podgląd w interfejsie; renderowanie agentowe odłożone (przegląd otwarty)';
    expect(op.scope).toBe('workspace');
    expect(op.mediation).toBe('direct');
    expect(operationClassOf(op)).toBe('read');
    expect(op.channels).toEqual({ internal: na(reason), cli: na(reason), mcp: na(reason), rest: direct() });
    expect(op.sideEffects).toEqual(['none']);
    expect(op.idempotent).toBe(true);
    expect(op.contentInput).toBeUndefined();
    expect(op.rules).toEqual([{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }]);
    expect(op.renderings).toBeUndefined();
    // `adresowanie`: the shadow id and the path of a file outside the specification; `krotnosc`: one target.
    expect(Object.keys(op.inputSchema)).toEqual(['repoRoot', 'ref', 'path']);
    expect((op.inputSchema.path as z.ZodTypeAny).description).toContain('outsideProjectFiles');
    // `podsumowanie` + `zachowanie`: merge-base to tip; no lock; refuses before reading the content; no budget, no truncation.
    expect(op.summary).toContain('between the merge-base and the shadow\'s tip');
    expect(op.summary).toContain('takes no lock');
    expect(op.summary).toContain('refuses before reading the content, never with an empty result');
    expect(op.summary).toContain('no budget, no truncation');
    const statuses: Record<string, number> = {
      SHADOW_NOT_FOUND: 404,
      SHADOW_FILE_NOT_FOUND: 404,
      GIT_UNAVAILABLE: 400,
      VALIDATION: 400,
    };
    expect([...op.errorCodes].sort()).toEqual(Object.keys(statuses).sort());
    expect(new Set(op.errorCodes).size).toBe(op.errorCodes.length);
    for (const [code, status] of Object.entries(statuses)) expect(httpStatusForCode(code), code).toBe(status);
  });
});

/**
 * 2.1.47 — the M17 shadow acceptance (record `accept-shadow`): one row, rendered
 * only by its REST route `POST /api/shadow-accept`. Its behaviour (guard order,
 * rollback, the variant of `createRelease`) is tested against a real repository
 * and DB next to the route (`src/server/routes/shadow-accept.test.ts`).
 */
describe('the 2.1.47 accept_shadow row', () => {
  it('[entity:accept-shadow] accept_shadow: workspace (2.1.121), direct, write, internal/cli/mcp n/a with the record\'s reason, rest direct (POST /api/shadow-accept), effects file+db+ui-notify, not idempotent, content n/a, the record\'s 20 codes once each (2.1.121: ACCEPT_PROJECT_NOT_READY, ACCEPT_NO_RELEASE_PROJECT, ACCEPT_OUTSIDE_PROJECTS) with their REST statuses, rules destructive-declared + operation-only-write (excluded) + error-code-once + echo-free, no renderings, input repoRoot + ref + name + description + both preview SHAs, and (2.1.91) the push of the merge commit outside the sequence — reported in gitPush, its failure not a failure of the operation', () => {
    registerCoreOperations();
    const op = CATALOG.require('accept_shadow');
    const reason = 'w tej iteracji wyłącznie interfejs; kanał agenta i wiersz poleceń odłożone (przegląd otwarty)';
    expect(op.scope).toBe('workspace');
    expect(op.mediation).toBe('direct');
    expect(operationClassOf(op)).toBe('write');
    expect(op.channels).toEqual({ internal: na(reason), cli: na(reason), mcp: na(reason), rest: direct() });
    expect([...op.sideEffects].sort()).toEqual(['db', 'file', 'ui-notify']);
    expect(op.idempotent).toBe(false);
    expect(op.contentInput).toBe('n/a');
    expect(op.renderings).toBeUndefined();
    expect(Object.keys(op.inputSchema)).toEqual(['repoRoot', 'ref', 'name', 'description', 'expectedTipSha', 'expectedHeadSha']);
    // 2.1.91 (`zachowanie`): the push after the acceptance stands outside the
    // sequence — reported in gitPush, its failure not a failure of the operation.
    expect(op.summary).toContain('push follows outside the sequence');
    expect(op.summary).toContain('gitPush');
    expect(op.summary).toContain('a failed push does not fail the acceptance');
    // 2.1.121 (`zachowanie`, M56 `aae2vgem`, `n8q4uesw`): releases in every project, no plan exemptions.
    expect(op.summary).toContain('new releases in every project whose release content it changes');
    expect(op.summary).toContain('plan and patch files of other projects included');
    expect(op.summary).toContain('the merge commit brings them in');
    expect(op.rules).toEqual([
      { id: 'destructive-declared' },
      { id: 'operation-only-write', exclusion: 'pliki zmienia scalenie gita, nie zapis operacji; capture i reindeks domyka sekwencja in-band' },
      { id: 'error-code-once' },
      { id: 'reachable-error-code' },
      { id: 'error-navigation' },
      { id: 'echo-free' },
    ]);
    const statuses: Record<string, number> = {
      VALIDATION: 400,
      RELEASE_NAME_CONFLICT: 409,
      RELEASE_NAME_RESERVED: 400,
      RELEASE_DESCRIPTION_REQUIRED: 400,
      RELEASE_DESCRIPTION_TOO_LONG: 400,
      GIT_UNAVAILABLE: 400,
      SHADOW_NOT_FOUND: 404,
      ACCEPT_SUPERSEDED: 409,
      ACCEPT_NO_BRANCH: 409,
      ACCEPT_BUSY: 409,
      ACCEPT_PROJECT_NOT_READY: 409,
      ACCEPT_NO_RELEASE_PROJECT: 409,
      ACCEPT_STALE: 409,
      ACCEPT_DIRTY: 409,
      ACCEPT_OUTSIDE_PROJECTS: 409,
      ACCEPT_RELEASES_IN_SHADOW: 409,
      ACCEPT_CONFLICTS: 409,
      ACCEPT_FAILED: 500,
      ACCEPT_ABORT_FAILED: 500,
    };
    expect([...op.errorCodes].sort()).toEqual(Object.keys(statuses).sort());
    expect(new Set(op.errorCodes).size).toBe(op.errorCodes.length);
    for (const [code, status] of Object.entries(statuses)) expect(httpStatusForCode(code), code).toBe(status);
  });
});

/**
 * 2.1.101 — the M21 brief flag (record `mark-brief-implemented`): the MCP channel
 * no longer carries it. Its rest rendering is held in
 * `src/server/routes/artifacts.test.ts`, its cli rendering in
 * `src/core/agent/mark-brief-implemented.test.ts`, and the absence of a
 * `brief-tools` tool on both mounts in `src/server/mcp/brief-tools.test.ts`.
 */
describe('the 2.1.101 mark_brief_implemented row', () => {
  it('[entity:mark-brief-implemented] mark_brief_implemented: project, direct, brief class, internal direct (2.1.121: internalTools implementation-tools-mark-brief-implemented) and mcp n/a with the record\'s reason, cli direct (cliCommands: c4s mark-brief-implemented), rest direct (restEndpoints: PATCH frontmatter), no mcpTools rendering, no via, effects file+ui-notify (2.1.102: no db), idempotent, content n/a, input `path` (required) + `implemented`, codes BRIEF_NOT_FOUND, IMMUTABLE_FIELD, BRIEF_INVALID_FRONTMATTER once each, rules echo-free + error-code-once + explicit-addressing + operation-only-write, no tag decyzja-czlowieka', () => {
    registerCoreOperations();
    const op = CATALOG.require('mark_brief_implemented');
    expect(op.scope).toBe('project');
    expect(op.mediation).toBe('direct');
    expect(operationClassOf(op)).toBe('brief');
    expect(op.channels).toEqual({
      // 2.1.121: rendered by the run role's `implementation-tools` tool.
      internal: direct(),
      cli: direct(),
      mcp: na(
        'projekt z briefami nie ma powierzchni zewnętrznej MCP: ta wymaga stron, których projekt codebase nie ma; znacznik ustawia węzeł przebiegu, implementer przez `c4s mark-brief-implemented` albo użytkownik w UI',
      ),
      rest: direct(),
    });
    // No `*Via`: every cell is direct or n/a.
    for (const channel of ['internal', 'cli', 'mcp', 'rest'] as const) expect(op.channels[channel].kind).not.toBe('via');
    // `internalTools: [implementation-tools-mark-brief-implemented]`, `mcpTools: []`.
    expect(op.renderings).toEqual({ internal: ['implementation-tools.mark_brief_implemented'] });
    // `cliCommands: [mark-brief-implemented]` — the c4s contribution renders this operation.
    expect(markBriefImplementedCommand).toMatchObject({ name: 'mark-brief-implemented', operation: 'mark_brief_implemented' });
    // 2.1.102 — `efekty: [plik, ui-notify]`: the flag flip adds no version row, so no `db`.
    expect([...op.sideEffects].sort()).toEqual(['file', 'ui-notify']);
    expect(op.sideEffects).not.toContain('db');
    expect(op.idempotent).toBe(true);
    expect(op.contentInput).toBe('n/a');
    expect(Object.keys(op.inputSchema).sort()).toEqual(['implemented', 'path']);
    expect((op.inputSchema.path as z.ZodTypeAny).isOptional()).toBe(false);
    expect(op.errorCodes).toEqual(['BRIEF_NOT_FOUND', 'IMMUTABLE_FIELD', 'BRIEF_INVALID_FRONTMATTER']);
    expect(new Set(op.errorCodes).size).toBe(op.errorCodes.length);
    expect(op.rules).toEqual([
      { id: 'echo-free' },
      { id: 'error-code-once' },
      { id: 'reachable-error-code' },
      { id: 'error-navigation' },
      { id: 'explicit-addressing' },
      { id: 'operation-only-write' },
    ]);
    expect(op.tags).toBeUndefined();
    expect(Object.hasOwn(HUMAN_DECISION_OPERATIONS, 'mark_brief_implemented')).toBe(false);
  });
});

/**
 * 2.1.97 — the M56 shadow rejection (record `reject-shadow`): one row, rendered
 * only by its REST route `POST /api/shadow-reject`. Its behaviour (guard order,
 * the mapping of the ref-deletion primitive's result) is tested against real
 * repositories next to the route (`src/server/routes/shadow-reject.test.ts`).
 */
describe('the 2.1.97 reject_shadow row', () => {
  it('[entity:reject-shadow] reject_shadow: workspace (2.1.121), direct, write, internal/cli/mcp n/a with the record\'s reason, rest direct (POST /api/shadow-reject), effects file+ui-notify, not idempotent, content n/a, the record\'s 8 codes once each with their REST statuses, rules destructive-declared + error-code-once + echo-free, no renderings, input ref + expectedTipSha + expectedRejectSet, tag decyzja-czlowieka; the lock refuses, no release, agent turns and the Runs registry not consulted', () => {
    registerCoreOperations();
    const op = CATALOG.require('reject_shadow');
    const reason = 'w tej iteracji wyłącznie interfejs; kanał agenta i wiersz poleceń odłożone (przegląd otwarty)';
    expect(op.scope).toBe('workspace');
    expect(op.mediation).toBe('direct');
    expect(operationClassOf(op)).toBe('write');
    expect(op.channels).toEqual({ internal: na(reason), cli: na(reason), mcp: na(reason), rest: direct() });
    expect([...op.sideEffects].sort()).toEqual(['file', 'ui-notify']);
    expect(op.idempotent).toBe(false);
    expect(op.contentInput).toBe('n/a');
    expect(op.renderings).toBeUndefined();
    expect(Object.keys(op.inputSchema)).toEqual(['repoRoot', 'ref', 'expectedTipSha', 'expectedRejectSet']);
    expect(op.rules).toEqual([{ id: 'destructive-declared' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free' }]);
    expect(op.tags).toEqual([HUMAN_DECISION_TAG]);
    expect(HUMAN_DECISION_OPERATIONS.reject_shadow).toBe('irreversible');
    // `zachowanie`: the lock refuses, no release mutex, agent turns and the Runs registry are not consulted.
    expect(op.summary).toContain('A taken repository lock is a refusal, not a wait');
    expect(op.summary).toContain('No release is created');
    expect(op.summary).toContain('an agent turn is no refusal');
    expect(op.summary).toContain('the Runs registry is not consulted');
    const statuses: Record<string, number> = {
      VALIDATION: 400,
      GIT_UNAVAILABLE: 400,
      SHADOW_NOT_FOUND: 404,
      REJECT_BUSY: 409,
      REJECT_NO_BRANCH: 409,
      REJECT_SUPERSEDED: 409,
      REJECT_STALE: 409,
      REJECT_FAILED: 500,
    };
    expect([...op.errorCodes].sort()).toEqual(Object.keys(statuses).sort());
    expect(new Set(op.errorCodes).size).toBe(op.errorCodes.length);
    for (const [code, status] of Object.entries(statuses)) expect(httpStatusForCode(code), code).toBe(status);
  });
});

/**
 * 2.1.64 (M43 `l3admit0`, `hueys3ol`; M44 `3f5ej79s`; M55 `7bo43wak`) — the
 * catalog recognises a Run on a runner host as the third form of an agent turn
 * ordered as an operation, and the registry mounts its server only in `chat`.
 */
describe('Run on a runner host — the third form of a turn (2.1.64)', () => {
  registerCoreOperations();

  it('[section:l3admit0] the catalog has the three turn forms as rows: run_turn (child, class `transagent`), ask (peer, class `peer`) and run_remote (Run on a runner host, class `runs`), with cancel_run (class `runs`) and its companion read get_run (`remote-runs:read`)', () => {
    // 2.2.8 (brief §4.2): the rows carry cells; `get_run` is the companion read of `run_remote`.
    const run_turn = CATALOG.require('run_turn');
    expect([run_turn.przedmiot, run_turn.dzialanie]).toEqual(['threads', 'dispatch']);
    expect(operationClassOf(run_turn)).toBe('transagent');
    const ask = CATALOG.require('ask');
    expect([ask.przedmiot, ask.dzialanie]).toEqual(['consultations', 'dispatch']);
    expect(operationClassOf(ask)).toBe('peer');
    const CELLS = {
      run_remote: ['remote-runs', 'dispatch', null],
      get_run: ['remote-runs', 'read', 'run_remote'],
      cancel_run: ['remote-runs', 'dispatch', null],
    } as const;
    for (const name of ['run_remote', 'get_run', 'cancel_run'] as const) {
      const row = CATALOG.require(name);
      expect([row.przedmiot, row.dzialanie, row.towarzyszy], name).toEqual([...CELLS[name]]);
      expect(operationClassOf(row), name).toBe(name === 'get_run' ? 'read' : 'runs');
      // A Run reads the workspace composition (scope `workspace`); its write scope is the Run's project (2.1.106, M43 `l3admit0`).
      expect(row.scope).toBe('workspace');
      // Ordered from inside a turn: the internal channel, rendered on run-tools.
      expect(row.channels.internal.kind).toBe('direct');
      expect(row.renderings?.internal).toEqual([`run-tools.${name}`]);
    }
  });

  it('[section:hueys3ol] git under a Run does not take the order out of the catalog: run_remote stays a row while git as such has no row', () => {
    // run_remote may commit and push the plan file before the Run starts, and is still in the catalog.
    expect(CATALOG.get('run_remote')).toBeDefined();
    expect(CATALOG.require('run_remote').mediation).toBe('agent-mediated');
    // Git as synchronisation and environment state stays outside the catalog: no
    // operation names a commit, a push or a git primitive. 2.1.89 (M43 `l3admit0`):
    // the history of the code root is code-root CONTENT, so its one read named
    // after a commit — `get_code_commit`, class `read`, no effect — is a row.
    const names = CATALOG.list().map((op) => op.name);
    const gitNamed = names.filter((n) => /(^|_)(git|commit|push|publish_file)(_|$)/.test(n));
    expect(gitNamed).toEqual(['get_code_commit']);
    expect(operationClassOf(CATALOG.require('get_code_commit'))).toBe('read');
    expect(CATALOG.require('get_code_commit').sideEffects).toEqual(['none']);
  });

  it('[section:3f5ej79s] run-tools is a declared registry column: chat only — patch, ask and brief never, whatever classes they admit', () => {
    expect(PROFILES.chat.runTools).toBe(true);
    for (const p of ['patch', 'pages_reader', 'codebase_chat'] as const) {
      expect(PROFILES[p].runTools).toBe(false);
    }
    // 2.2.8 (M12 `ecawzsbr`): the `mcp` channel renders no run operation, so no
    // external connection mounts `run-tools`; and `remote-runs:dispatch` is in
    // no row's `self` of the table.
    for (const p of ['chat', 'patch', 'pages_reader', 'codebase_chat'] as const) {
      expect(mcpServerSetForProfile(p).runTools).toBe(false);
    }
    expect(profileAdmits('patch', CATALOG.require('run_remote'))).toBe(false);
    // The profile gate lets the three tools through in `chat` (classes `runs` and, for get_run, `read`), so the mount alone decides.
    for (const name of ['run_remote', 'get_run', 'cancel_run']) {
      expect(toolAdmittedByProfile('chat', name)).toBe(true);
    }
  });

  it('[entity:list-runs] list_runs (2.1.124): workspace, direct, rest direct (GET /api/workspace/runs) and internal/cli/mcp n/a with the record\'s reasons, effect none, idempotent, the codes INVALID_ARGS and (2.1.193) RUN_RECORD_PENDING, rules error-code-once and echo-free excluded as non-mutating', () => {
    const op = CATALOG.require('list_runs');
    expect(op.scope).toBe('workspace');
    expect(op.mediation).toBe('direct');
    expect(op.channels.rest.kind).toBe('direct');
    expect(op.channels.internal).toEqual(na('agent czyta Remote Run po runId, który zlecił; listy agentowi faza 1 nie daje'));
    expect(op.channels.cli).toEqual(na('lista ma konsumenta tylko w ekranie aplikacji'));
    expect(op.channels.mcp).toEqual(na('lista ma konsumenta tylko w ekranie aplikacji'));
    expect(op.renderings?.internal ?? []).toEqual([]);
    expect(op.sideEffects).toEqual(['none']);
    expect(op.idempotent).toBe(true);
    expect([...op.errorCodes]).toEqual(['INVALID_ARGS', 'RUN_RECORD_PENDING']);
    expect(op.rules).toEqual([{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }]);
    expect(Object.keys(op.inputSchema).sort()).toEqual(['before', 'limit', 'runId']);
  });

  it('[entity:get-run] [entity:cancel-run] [entity:run-remote] 2.1.124: get_run\'s rest reason points at list_runs; 2.1.193: cancel_run\'s cli reason is an open extension, its mcp reason the external consumer; run_remote has the cli channel', () => {
    expect(CATALOG.require('get_run').channels.rest).toEqual(
      na('stan dla UI podaje `list_runs`, także dla jednego Remote Runu (filtr `runId`), więc osobna trasa nie miałaby konsumenta'),
    );
    expect(CATALOG.require('cancel_run').channels.cli).toEqual(
      na('anulowanie z terminala nie ma jeszcze komendy: operator anuluje Remote Run z ekranów Remote Runów, a komenda jest otwartym rozszerzeniem, nie wykluczeniem'),
    );
    expect(CATALOG.require('cancel_run').channels.mcp).toEqual(
      na('konsument zewnętrzny nie zleca pracy na cudzej maszynie, więc nie ma własnych Remote Runów do anulowania'),
    );
    expect(CATALOG.require('cancel_run').channels.rest.kind).toBe('direct');
    expect(CATALOG.require('run_remote').channels.cli.kind).toBe('direct');
  });
});

/**
 * 2.1.114 (M43 `l3admit0`, M66 `vk0kul02`) — a workflow run is the fourth form
 * of an agent turn ordered as an operation: its start and its stop are catalog
 * rows of class `runs`, shared by every workflow.
 */
describe('workflow run — the fourth form of a turn (2.1.114)', () => {
  registerCoreOperations();
  const kinds = (name: string) => {
    const c = CATALOG.require(name).channels;
    return [c.internal.kind, c.cli.kind, c.mcp.kind, c.rest.kind].map((k) => ({ direct: 'D', via: 'V', na: 'N' })[k]).join('/');
  };

  it('[section:l3admit0] [entity:run-workflow] run_workflow: project, agent-mediated, class runs, cli and rest direct, internal and mcp n/a with the record\'s reasons, effects file·db·ui-notify, not idempotent, the record\'s nine codes', () => {
    const op = CATALOG.require('run_workflow');
    expect(operationClassOf(op)).toBe('runs');
    expect(op.scope).toBe('project');
    expect(op.mediation).toBe('agent-mediated');
    // 2.1.193 (M66 `vk0kul02`): `internal` direct — `dispatch-tools.run_workflow`.
    expect(op.channels.internal).toEqual(direct());
    expect(op.renderings).toEqual({ internal: ['dispatch-tools.run_workflow'] });
    expect([...op.sideEffects].sort()).toEqual(['db', 'file', 'ui-notify']);
    expect(op.contentInput).toBe('n/a');
    expect(op.idempotent).toBe(false);
    expect([...op.errorCodes].sort()).toEqual(
      [
        'ANSWER_NOT_EXPECTED',
        'ANSWER_REQUIRED',
        'WORKFLOW_DIR_IGNORED',
        'WORKFLOW_DONE',
        'WORKFLOW_HEAD_MOVED',
        'WORKFLOW_NOT_FOUND',
        'WORKFLOW_RUNNING',
        'WORKFLOW_RUN_DEFERRED',
        'WORKFLOW_RUN_NOT_FOUND',
        'WORKFLOW_NOT_RELEASED',
        'RELEASE_CONTENT_UNAVAILABLE',
        'WORKFLOW_DESCRIPTION_INVALID',
        'WORKFLOW_SETTING_INVALID',
        'WORKFLOW_RUN_UNSUPPORTED',
        'WORKFLOW_INPUT_NOT_FOUND',
        'WORKFLOW_RUN_NOT_DISPATCHED',
      ].sort(),
    );
    // 2.2.18 (M44 `sf7rtxwi`): no plan-mode refusal — the plan-mode modifier takes the tool off the
    // turn; the record cites no `plan-mode-delegation`.
    expect(op.errorCodes).not.toContain('PLAN_MODE_DELEGATION_DENIED');
    expect(op.errorCodes.at(-1)).toBe('WORKFLOW_RUN_NOT_DISPATCHED');
    // 2.2.43 (M66 `vk0kul02`, brief §1.14): `WORKFLOW_RUN_DEFERRED` is declared right after `WORKFLOW_RUNNING`.
    expect(op.errorCodes[op.errorCodes.indexOf('WORKFLOW_RUNNING') + 1]).toBe('WORKFLOW_RUN_DEFERRED');
    expect(op.rules).toEqual([{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free' }, { id: 'explicit-addressing' }, { id: 'project-addressing' }]);
  });

  it('[section:j9aeyfam] PLAN_MODE_DELEGATION_DENIED is a catalog code with no HTTP mapping of its own', () => {
    expect(PLAN_MODE_DELEGATION_DENIED).toBe('PLAN_MODE_DELEGATION_DENIED');
    expect(STATUS_FOR_CODE).not.toHaveProperty('PLAN_MODE_DELEGATION_DENIED');
    expect(httpStatusForCode(PLAN_MODE_DELEGATION_DENIED)).toBe(400);
  });

  it('[section:l3admit0] [entity:stop-workflow] stop_workflow: project, direct, class runs, cli and rest direct, internal direct (dispatch-tools.stop_workflow), mcp n/a, effect db, idempotent, codes WORKFLOW_RUN_NOT_FOUND and WORKFLOW_RUN_NOT_DISPATCHED', () => {
    const op = CATALOG.require('stop_workflow');
    expect(operationClassOf(op)).toBe('runs');
    expect(op.scope).toBe('project');
    expect(op.mediation).toBe('direct');
    expect(op.channels.internal).toEqual(direct());
    expect(op.channels.mcp).toEqual(
      na('konsument zewnętrzny nie zatrzymuje przebiegu workflow; robi to człowiek z wątku workflow albo z terminala'),
    );
    expect(op.sideEffects).toEqual(['db']);
    expect(op.idempotent).toBe(true);
    expect(op.errorCodes).toEqual(['WORKFLOW_RUN_NOT_FOUND', 'WORKFLOW_RUN_NOT_DISPATCHED']);
    expect(op.renderings).toEqual({ internal: ['dispatch-tools.stop_workflow'] });
  });
});

/**
 * 2.1.67 — the catalog of human decisions (M43 `rp99fpc1`, L3 `g8adono9`): a
 * record whose triggering is itself a human's decision carries the tag
 * `decyzja-czlowieka` next to its one owner tag; a record that does not meet
 * the criterion does not.
 */

/**
 * 2.2.18 (L3 `g8adono9`, M43 `p3th8bt4`) — the audit counts the OWNER tag, not
 * the module tag: exactly one, `mNN` for a host record, `srv-{server}` for a
 * plugin type page's record.
 */
describe('the owner tag of a spec-operation record (L3 g8adono9)', () => {
  it('a record tagged m43 and srv-x is refused: more than one owner tag', () => {
    expect(ownerTagProblem(['m43', 'srv-x'])).toMatch(/^więcej niż jeden tag właściciela/);
  });

  it('a record with the one tag srv-spreadsheet-tools is accepted', () => {
    expect(ownerTagProblem(['srv-spreadsheet-tools'])).toBeNull();
  });

  it('a host record with one mNN tag is accepted; decyzja-czlowieka does not count', () => {
    expect(ownerTagProblem(['m43'])).toBeNull();
    expect(ownerTagProblem(['m09', HUMAN_DECISION_TAG])).toBeNull();
  });

  it('two module tags are refused, and a record without an owner tag is refused', () => {
    expect(ownerTagProblem(['m43', 'm44'])).toMatch(/^więcej niż jeden tag właściciela/);
    expect(ownerTagProblem([HUMAN_DECISION_TAG])).toMatch(/^brak tagu właściciela/);
  });
});
describe('the human-decision tag (M43 rp99fpc1)', () => {
  const TAGGED: Record<string, string> = {
    'accept-shadow': 'accept_shadow',
    'delete-thread': 'delete_thread',
    'reject-shadow': 'reject_shadow',
    'release-create': 'release_create',
    'release-restore': 'release_restore',
    'release-update': 'release_update',
  };

  for (const [slug, name] of Object.entries(TAGGED)) {
    it(`${slug}: the row ${name} carries the tag decyzja-czlowieka and keeps its record's mediation and channels`, () => {
      const op = CATALOG.require(name);
      expect(op.tags).toEqual([HUMAN_DECISION_TAG]);
      const record = SPEC_OPERATION_RECORDS.find((r) => r.slug === slug)!;
      expect(record).toBeDefined();
      expect(op.mediation).toBe(record.mediacja);
      expect(op.channels.rest.kind).toBe(record.rest === 'direct' ? 'direct' : record.rest === 'via' ? 'via' : 'na');
    });
  }

  // 2.1.101 (M43 `rp99fpc1`): the second premise narrowed to a shadow accept — marking a plan applied
  // or a brief implemented left the catalog; the retired criterion that mark_plan_applied carries the tag is inverted below.
  it('[ac:ac-rekord-mark-plan-applied-nie-nosi-tag] the mark_plan_applied record does not carry the tag decyzja-czlowieka', () => {
    registerCoreOperations();
    const op = CATALOG.require('mark_plan_applied');
    expect(op.tags ?? []).not.toContain(HUMAN_DECISION_TAG);
    expect(op.tags).toBeUndefined();
    expect(Object.hasOwn(HUMAN_DECISION_OPERATIONS, 'mark_plan_applied')).toBe(false);
    expect(CATALOG.listTagged(HUMAN_DECISION_TAG).map((o) => o.name)).not.toContain('mark_plan_applied');
  });

  it('[ac:ac-rekord-mark-brief-implemented-nie-nos] the mark_brief_implemented record does not carry the tag decyzja-czlowieka', () => {
    registerCoreOperations();
    const op = CATALOG.require('mark_brief_implemented');
    expect(op.tags ?? []).not.toContain(HUMAN_DECISION_TAG);
    expect(op.tags).toBeUndefined();
    expect(Object.hasOwn(HUMAN_DECISION_OPERATIONS, 'mark_brief_implemented')).toBe(false);
    expect(CATALOG.listTagged(HUMAN_DECISION_TAG).map((o) => o.name)).not.toContain('mark_brief_implemented');
  });

  it('[ac:ac-rekord-release-create-nosi-tag-decyzj] the release_create record carries the tag decyzja-czlowieka', () => {
    expect(CATALOG.require('release_create').tags).toContain('decyzja-czlowieka');
    expect(CATALOG.listTagged(HUMAN_DECISION_TAG).map((op) => op.name)).toContain('release_create');
  });

  it('[ac:ac-kazdy-rekord-spec-operation-z-tagiem] every record tagged decyzja-czlowieka meets one premise of the human-decision criterion', () => {
    const tagged = CATALOG.listTagged(HUMAN_DECISION_TAG);
    expect(tagged.map((op) => op.name).sort()).toEqual(Object.values(TAGGED).sort());
    const names = new Set(CATALOG.list().map((op) => op.name));
    for (const op of tagged) {
      const premise = HUMAN_DECISION_OPERATIONS[op.name];
      expect(premise, op.name).toBeDefined();
      // Every premise is about an act that changes state: none of them is a read.
      expect(operationClassOf(op), op.name).not.toBe('read');
      expect(op.sideEffects, op.name).not.toContain('none');
      switch (premise) {
        case 'freezes-or-replaces-shared-state':
          // A release or a release restore: it freezes or replaces what others see.
          expect(op.name, op.name).toMatch(/^release_(create|update|restore)$/);
          expect(op.sideEffects, op.name).toContain('db');
          break;
        case 'marks-others-work':
          // Accepts a shadow (2.1.74: no longer a patch; 2.1.101: no longer a plan or a brief).
          expect(op.name, op.name).toBe('accept_shadow');
          break;
        case 'irreversible': {
          // No catalog operation undoes it: it is declared destructive and nothing restores what it removed.
          expect(op.rules?.map((r) => r.id), op.name).toContain('destructive-declared');
          const noun = op.name.replace(/^delete_/, '');
          for (const undo of [`restore_${noun}`, `undelete_${noun}`, `restore_${noun}_version`]) {
            expect(names.has(undo), `${op.name}: ${undo}`).toBe(false);
          }
          break;
        }
        default:
          throw new Error(`${op.name}: unknown premise ${String(premise)}`);
      }
    }
    // Outside the catalog by its text: deleting a page or an entity (they come back through versions and releases).
    for (const name of ['delete_page', 'delete_entities']) {
      expect(CATALOG.require(name).tags ?? [], name).not.toContain(HUMAN_DECISION_TAG);
    }
  });

  it('[entity:mark-patch-applied] the row mark_patch_applied carries no tag decyzja-czlowieka (2.1.74, M23 m23pctx1) and keeps its record\'s fields: rest direct (restEndpoints: PATCH frontmatter, no restVia), effects file+ui-notify without db (2.1.102)', () => {
    registerCoreOperations();
    const op = CATALOG.require('mark_patch_applied');
    // Out of the human-decision catalog: the flag declares the patch thread's own work, not someone else's.
    expect(op.tags ?? []).not.toContain(HUMAN_DECISION_TAG);
    expect(op.tags).toBeUndefined();
    expect(Object.hasOwn(HUMAN_DECISION_OPERATIONS, 'mark_patch_applied')).toBe(false);
    expect(CATALOG.listTagged(HUMAN_DECISION_TAG).map((o) => o.name)).not.toContain('mark_patch_applied');
    // The record's other fields stand: project scope, direct, internal-only agentic rendering, idempotent, three codes.
    expect(op.scope).toBe('project');
    expect(op.mediation).toBe('direct');
    expect(op.channels.internal.kind).toBe('direct');
    expect(op.channels.cli).toEqual(na('jedyny realny wołający kończy wdrożenie patcha w wątku, nie w terminalu'));
    expect(op.channels.mcp).toEqual(na('deklarację wdrożenia składa wątek, który patch stosuje; kanał `mcp` nie ma wątku zakotwiczonego w patchu'));
    expect(op.idempotent).toBe(true);
    // 2.1.102 — `rest: direct` on the generic frontmatter route; the former `via` is gone.
    expect(op.channels.rest).toEqual(direct());
    for (const channel of ['internal', 'cli', 'mcp', 'rest'] as const) expect(op.channels[channel].kind).not.toBe('via');
    // 2.1.102 — `efekty: [plik, ui-notify]`: frontmatter only, no version row, so no `db`.
    expect(op.sideEffects).toEqual(['file', 'ui-notify']);
    // 2.2.47 — + PATCH_TRANSITION_DENIED and INVALID_FIELD_VALUE.
    expect(op.errorCodes).toEqual(['PATCH_NOT_FOUND', 'INVALID_ARGUMENT', 'PATCH_INVALID_FRONTMATTER', 'PATCH_TRANSITION_DENIED', 'INVALID_FIELD_VALUE']);
    expect(op.rules?.map((r) => r.id)).toEqual(['echo-free', 'error-code-once', 'reachable-error-code', 'error-navigation', 'explicit-addressing', 'operation-only-write']);
    expect(op.renderings?.internal).toEqual(['patch-tools.mark_patch_applied']);
  });

  it('[ac:ac-rekord-mark-patch-rejected-nie-nosi-t] [entity:mark-patch-rejected] the row mark_patch_rejected (2.2.47) carries no tag decyzja-czlowieka and keeps its record\'s fields: project, direct, internal direct rendered by patch-tools.mark_patch_rejected, rest direct, cli/mcp n/a with the record\'s reasons, file+ui-notify, idempotent, five codes', () => {
    registerCoreOperations();
    const op = CATALOG.require('mark_patch_rejected');
    expect(op.tags ?? []).not.toContain(HUMAN_DECISION_TAG);
    expect(op.tags).toBeUndefined();
    expect(Object.hasOwn(HUMAN_DECISION_OPERATIONS, 'mark_patch_rejected')).toBe(false);
    expect(CATALOG.listTagged(HUMAN_DECISION_TAG).map((o) => o.name)).not.toContain('mark_patch_rejected');
    expect(op.scope).toBe('project');
    expect(op.mediation).toBe('direct');
    expect(op.channels.internal).toEqual(direct());
    expect(op.channels.rest).toEqual(direct());
    expect(op.channels.cli).toEqual(na('jedyny realny wołający stwierdza sprzeczność patcha w wątku, nie w terminalu'));
    expect(op.channels.mcp).toEqual(na('odrzucenie składa wątek, który patch ocenia; kanał `mcp` nie ma wątku zakotwiczonego w patchu'));
    expect(op.idempotent).toBe(true);
    expect(op.sideEffects).toEqual(['file', 'ui-notify']);
    expect(op.errorCodes).toEqual(['PATCH_NOT_FOUND', 'INVALID_ARGUMENT', 'PATCH_INVALID_FRONTMATTER', 'PATCH_TRANSITION_DENIED', 'INVALID_FIELD_VALUE']);
    expect(op.rules?.map((r) => r.id)).toEqual(['echo-free', 'error-code-once', 'reachable-error-code', 'error-navigation', 'explicit-addressing', 'operation-only-write']);
    expect(op.renderings?.internal).toEqual(['patch-tools.mark_patch_rejected']);
    expect(Object.keys(op.inputSchema).sort()).toEqual(['path', 'reason']);
  });

  it('is an axis apart from mediation: a tagged row may be direct with an agentic channel, and the tag takes no tool away', () => {
    const create = CATALOG.require('release_create');
    expect(create.mediation).toBe('direct');
    expect(create.channels.mcp.kind).toBe('direct');
    expect(toolAdmittedByProfile('chat', 'release_create')).toBe(true);
  });

  it('register() refuses a tag outside the closed vocabulary and a repeated tag', () => {
    const cat = new OperationCatalog();
    expect(() => cat.register(decl({ name: 'get_a', tags: ['m43' as never] }))).toThrow(/unknown tag 'm43'/);
    expect(() => cat.register(decl({ name: 'get_b', tags: [HUMAN_DECISION_TAG, HUMAN_DECISION_TAG] }))).toThrow(/tag twice/);
    expect(cat.register(decl({ name: 'get_c', tags: [HUMAN_DECISION_TAG] })).tags).toEqual([HUMAN_DECISION_TAG]);
  });
});

/**
 * 2.1.89 (M62 `m62l3ops`) — the eight code-root reads. Each row answers for its
 * `spec-operation` record: name, summary (the record's `podsumowanie`), scope,
 * mediation, the class `read`, the four channels (the `n/a` reasons verbatim),
 * effect `none`, idempotent, content input absent, the record's codes, its
 * `reguly` and its one `internal` rendering on `code-tools`. Behaviour: the
 * `code-tools` tests (`src/server/mcp/code-tools.test.ts`).
 */
describe('2.1.89 — M62 code-root operations', () => {
  registerCoreOperations();
  const HARNESS = 'zewnętrzny harness ma własny dostęp plikowy do kodu';
  const UI_FILE_ONLY = 'UI w wersji pierwszej pokazuje samą treść pliku';
  const ROWS: Array<{ slug: string; nazwa: string; podsumowanie: string; rest: ChannelCell; kodyBledow: string[]; params: string[] }> = [
    {
      slug: 'list-code-tree',
      nazwa: 'list_code_tree',
      podsumowanie: 'Wydaje jeden poziom katalogu korzenia kodu — pliki i podkatalogi bez ścieżek wykluczonych.',
      rest: { kind: 'na', reason: 'drzewo w UI daje fasada korzenia, a nie renderowanie tej operacji' },
      kodyBledow: ['ROOT_NOT_FOUND', 'CODE_PATH_NOT_FOUND', 'CODE_PATH_EXCLUDED', 'INVALID_ARGUMENT'],
      params: ['rootId', 'path', 'limit', 'offset'],
    },
    {
      slug: 'get-code-file',
      nazwa: 'get_code_file',
      podsumowanie: 'Wydaje okno linii jednego pliku tekstowego korzenia kodu, z drzewa roboczego albo z refa.',
      rest: { kind: 'direct' },
      kodyBledow: ['ROOT_NOT_FOUND', 'CODE_PATH_NOT_FOUND', 'CODE_PATH_EXCLUDED', 'CODE_FILE_BINARY', 'GIT_REF_NOT_FOUND', 'GIT_UNAVAILABLE', 'INVALID_ARGUMENT'],
      params: ['rootId', 'path', 'ref', 'startLine', 'endLine'],
    },
    {
      slug: 'search-code',
      nazwa: 'search_code',
      podsumowanie: 'Przeszukuje pliki tekstowe korzenia kodu wyrażeniem regularnym, linia po linii.',
      rest: { kind: 'na', reason: UI_FILE_ONLY },
      kodyBledow: ['ROOT_NOT_FOUND', 'CODE_PATH_NOT_FOUND', 'CODE_PATH_EXCLUDED', 'SEARCH_BUDGET_EXCEEDED', 'INVALID_ARGUMENT'],
      params: ['pattern', 'rootId', 'pathPrefix', 'limit', 'offset'],
    },
    {
      slug: 'list-code-refs',
      nazwa: 'list_code_refs',
      podsumowanie: 'Wydaje refy repozytorium projektu: gałęzie lokalne i zdalne, tagi i HEAD.',
      rest: { kind: 'na', reason: UI_FILE_ONLY },
      kodyBledow: ['GIT_UNAVAILABLE'],
      params: [],
    },
    {
      slug: 'list-code-commits',
      nazwa: 'list_code_commits',
      podsumowanie: 'Wydaje commity repozytorium projektu z zakresu refów, opcjonalnie dotykające jednej ścieżki.',
      rest: { kind: 'na', reason: UI_FILE_ONLY },
      kodyBledow: ['ROOT_NOT_FOUND', 'GIT_REF_NOT_FOUND', 'GIT_UNAVAILABLE', 'CODE_PATH_EXCLUDED', 'INVALID_ARGUMENT'],
      params: ['range', 'rootId', 'path', 'limit'],
    },
    {
      slug: 'get-code-commit',
      nazwa: 'get_code_commit',
      podsumowanie: 'Wydaje jeden commit repozytorium projektu: wiadomość, rodziców, zmienione pliki i diff.',
      rest: { kind: 'na', reason: UI_FILE_ONLY },
      kodyBledow: ['GIT_REF_NOT_FOUND', 'GIT_UNAVAILABLE', 'INVALID_ARGUMENT'],
      params: ['sha'],
    },
    {
      slug: 'get-code-diff',
      nazwa: 'get_code_diff',
      podsumowanie: 'Wydaje diff tekstowy między dwoma refami albo między refem a drzewem roboczym korzeni kodu, opcjonalnie dla jednej ścieżki.',
      rest: { kind: 'na', reason: UI_FILE_ONLY },
      kodyBledow: ['ROOT_NOT_FOUND', 'GIT_REF_NOT_FOUND', 'GIT_UNAVAILABLE', 'CODE_PATH_EXCLUDED', 'INVALID_ARGUMENT'],
      params: ['from', 'to', 'rootId', 'path'],
    },
    {
      slug: 'get-code-blame',
      nazwa: 'get_code_blame',
      podsumowanie: 'Wydaje dla zakresu linii pliku korzenia kodu commit, który ostatni zmienił każdą linię.',
      rest: { kind: 'na', reason: UI_FILE_ONLY },
      kodyBledow: ['ROOT_NOT_FOUND', 'CODE_PATH_NOT_FOUND', 'CODE_PATH_EXCLUDED', 'CODE_FILE_BINARY', 'GIT_REF_NOT_FOUND', 'GIT_UNAVAILABLE', 'INVALID_ARGUMENT'],
      params: ['rootId', 'path', 'ref', 'startLine', 'endLine'],
    },
  ];

  for (const r of ROWS) {
    it(`[entity:${r.slug}] ${r.nazwa}: class read, project scope, direct mediation, internal direct on code-tools, cli/mcp n/a (${HARNESS}), rest ${r.rest.kind}, effect none, idempotent, the record's codes and rules`, () => {
      const op = expectOperationMatchesRecord(
        {
          nazwa: r.nazwa,
          channels: { internal: { kind: 'direct' }, cli: { kind: 'na', reason: HARNESS }, mcp: { kind: 'na', reason: HARNESS }, rest: r.rest },
          efekty: ['none'],
          idempotencja: true,
          opisTresci: undefined,
          kodyBledow: r.kodyBledow,
          narzedzia: { internal: [`code-tools-${r.slug}`] },
        },
        CATALOGUE_TOOL_RECORDS,
      );
      expect(op.summary).toBe(r.podsumowanie);
      expect(operationClassOf(op)).toBe('read');
      expect(op.renderings).toEqual({ internal: [`code-tools.${r.nazwa}`] });
      expect(op.rules).toEqual([{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }]);
      expect(op.contributedBy ?? 'host').toBe('host');
      expect(Object.keys(op.inputSchema).sort()).toEqual([...r.params].sort());
    });
  }

  it('[entity:get-code-diff] 2.2.38: get_code_diff addresses `from` + an optional `to` (omitted = the working tree of the code roots); the row\'s summary is the record\'s `podsumowanie`, and the record\'s `zachowanie` keeps index and HEAD, untracked files as `A`, root and `.gitignore` exclusions, the empty list and GIT_UNAVAILABLE without `to`', () => {
    const op = CATALOG.require('get_code_diff');
    const record = SPEC_OPERATION_RECORDS.find((r) => r.slug === 'get-code-diff')!;
    const optional = (key: string) => (op.inputSchema[key] as unknown as { isOptional(): boolean }).isOptional();
    expect(optional('from')).toBe(false);
    expect(optional('to')).toBe(true);
    expect(op.summary).toBe(record.podsumowanie);
    expect(record.zachowanie).toContain('bez zmiany indeksu i bez przełączania gałęzi');
    expect(record.zachowanie).toContain('plik nieśledzony wchodzi jako dodany (`A`)');
    expect(record.zachowanie).toContain('także do wzorców `.gitignore` w jego katalogu');
    expect(record.zachowanie).toContain('Drzewo robocze bez zmian daje pustą listę plików.');
    expect(record.zachowanie).toContain('`GIT_UNAVAILABLE` także przy pominiętym `to`');
  });
});

/**
 * 2.1.93 (M64 `ygpbjnpf`) — the one read of Code Spec Projects. The row answers
 * for its `spec-operation` record field by field: name, summary (the record's
 * `podsumowanie`), project scope, direct mediation, class `read`, the three
 * agentic/CLI cells `n/a` with the record's `powody` verbatim and `rest` direct,
 * effect `none`, idempotent, no content input, no error code (`n/d`), its
 * `reguly`, no rendering (`narzedzia: []`). Behaviour: the route test
 * (`src/server/routes/code-spec-projects.test.ts`).
 */
describe('2.1.93 — M64 list_code_spec_projects', () => {
  registerCoreOperations();
  // 2.1.121: the settings card and the brief window.
  const UI_ONLY = 'zasila wyłącznie kartę ustawień i okno briefu projektu kodu';

  it('[entity:list-code-spec-projects] list_code_spec_projects: class read, project scope, direct mediation, internal/cli/mcp n/a (the record\'s reasons), rest direct, effect none, idempotent, no error code, the record\'s rules', () => {
    const op = expectOperationMatchesRecord(
      {
        nazwa: 'list_code_spec_projects',
        channels: {
          internal: { kind: 'na', reason: UI_ONLY },
          cli: { kind: 'na', reason: UI_ONLY },
          mcp: { kind: 'na', reason: UI_ONLY },
          rest: { kind: 'direct' },
        },
        efekty: ['none'],
        idempotencja: true,
        opisTresci: undefined,
        kodyBledow: [],
        narzedzia: {},
      },
      {}, // `narzedzia: []` — no mcp-tool record to resolve
    );
    expect(op.summary).toBe(
      "Zwraca projekty specyfikacji bieżącego projektu kodu i kandydatów z workspace'u, dla karty ustawień i okna briefu.",
    );
    expect(op.scope).toBe('project');
    expect(op.mediation).toBe('direct');
    expect(operationClassOf(op)).toBe('read');
    expect(op.renderings).toBeUndefined();
    expect(op.rules).toEqual([{ id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'echo-free', exclusion: 'nie mutuje' }]);
    expect(op.contributedBy ?? 'host').toBe('host');
    expect(Object.keys(op.inputSchema)).toEqual([]);
    expect(op.tags).toBeUndefined();
  });
});

/**
 * 2.1.95 (M64 `ygpbjnpf`) — the reads of the code project's agent over its
 * declared spec projects (three; 2.1.118 adds `spec_project_release_show`;
 * 2.1.121: `get_spec_project_scope`, also `rest` direct, replaces the two
 * brief reads). Each row answers for its `spec-operation` record field
 * by field: name, summary (`podsumowanie`), project scope, direct mediation,
 * class `read`, `internal` direct on `code-tools` (the record's `internalTools`),
 * `cli` / `mcp` / `rest` `n/a` with the record's `powody`, effect none,
 * idempotent, no content input, the record's `kodyBledow` and `reguly`, and the
 * input schema of its mcp-tool record. Behaviour:
 * `src/server/code-spec-projects/spec-project-reads.test.ts`.
 */
describe('2.1.95 — M64 the agent reads of the declared spec projects', () => {
  registerCoreOperations();
  const records = (slug: string) => SPEC_OPERATION_RECORDS.find((r) => r.slug === slug)!;
  const ROWS = [
    // 2.1.121 — the scope read.
    {
      slug: 'get-spec-project-scope',
      summary: "Zwraca release'y i korzenie stron zadeklarowanego projektu specyfikacji, z których wołający buduje okno briefu.",
      params: ['specProject', 'from', 'to', 'limit', 'offset'],
      rules: [{ id: 'echo-free', exclusion: 'nie mutuje' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }],
    },
    {
      slug: 'spec-project-release-diff',
      summary: 'Delta wydań zadeklarowanego projektu specyfikacji.',
      params: [
        'specProject',
        'fromReleaseName',
        'toReleaseName',
        'include',
        'entityTypes',
        'slugs',
        'summaryOnly',
        'roots',
        'paths',
        'limit',
        'offset',
        'sectionOffset',
        'sectionLimit',
        'entityView',
      ],
      rules: [{ id: 'echo-free', exclusion: 'nie mutuje' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }],
    },
    // 2.1.118 — the fourth agent read.
    {
      slug: 'spec-project-release-show',
      summary: 'Stan stron i encji zadeklarowanego projektu specyfikacji w jednym wydaniu.',
      params: ['specProject', 'releaseName', 'include', 'entityTypes', 'slugs', 'paths', 'projection', 'limit', 'offset'],
      rules: [{ id: 'echo-free', exclusion: 'nie mutuje' }, { id: 'error-code-once' }, { id: 'reachable-error-code' }, { id: 'error-navigation' }, { id: 'explicit-addressing' }],
    },
  ];

  for (const r of ROWS) {
    it(`[entity:${r.slug}] ${records(r.slug).nazwa}: class read, project scope, direct mediation, internal direct on code-tools, cli/mcp n/a (the record's reasons), rest as the record, effect none, idempotent, the record's codes and rules`, () => {
      const record = records(r.slug);
      const op = expectOperationMatchesRecord(
        {
          nazwa: record.nazwa,
          channels: {
            internal: { kind: 'direct' },
            cli: { kind: 'na', reason: record.powody.cli! },
            mcp: { kind: 'na', reason: record.powody.mcp! },
            rest: record.rest === 'direct' ? { kind: 'direct' } : { kind: 'na', reason: record.powody.rest! },
          },
          efekty: ['none'],
          idempotencja: true,
          opisTresci: undefined,
          kodyBledow: record.kodyBledow,
          narzedzia: { internal: [`code-tools-${r.slug}`] },
        },
        CATALOGUE_TOOL_RECORDS as Parameters<typeof expectOperationMatchesRecord>[1],
      );
      expect(op.summary).toBe(r.summary);
      expect(op.scope).toBe('project');
      expect(op.mediation).toBe('direct');
      expect(operationClassOf(op)).toBe('read');
      expect(op.renderings).toEqual({ internal: [`code-tools.${record.nazwa}`] });
      expect(op.rules).toEqual(r.rules);
      expect(op.contributedBy ?? 'host').toBe('host');
      expect(Object.keys(op.inputSchema).sort()).toEqual([...r.params].sort());
      expect(op.tags).toBeUndefined();
    });
  }
});

/**
 * 2.2.43 (M22 `m22mcp00`, M43 `zau5ksd1`) — M22 contributes no catalog
 * operation: the local save is gone, and the ZIP and `c4s install-skills` hand
 * the FileSet to a consumer writing a foreign code repo. The operations writing
 * the `skills` root of the project are `update_skill_file` and `fork_writing_style`.
 */
describe('2.2.43 — M22 contributes no catalog operation', () => {
  registerCoreOperations();

  it('[section:m22mcp00] [section:zau5ksd1] no save_external_skills_locally, install_skills or get_external_skills_bundle row; the skills-root writers are update_skill_file and fork_writing_style', () => {
    expect(CATALOG.has('save_external_skills_locally')).toBe(false);
    expect(CATALOG.has('install_skills')).toBe(false);
    expect(CATALOG.has('get_external_skills_bundle')).toBe(false);
    expect(SPEC_OPERATION_RECORDS.some((r) => r.slug === 'save-external-skills-locally')).toBe(false);
    const skillsWriters = SPEC_OPERATION_RECORDS.filter((r) => r.przedmiot === 'skills' && r.dzialanie === 'write')
      .map((r) => r.slug)
      .sort();
    expect(skillsWriters).toEqual(['fork-writing-style', 'update-skill-file']);
  });
});

/**
 * 2.1.125 — the writing release rows: `release_create` and `release_update`
 * declare RELEASE_SLUG_CONFLICT; `release_update` takes no `assignUnreleased`
 * and no longer declares RELEASE_WORKFLOW_RUNNING (it never commits).
 */
describe('the 2.1.125 release writer rows', () => {
  it('[entity:release-create] [entity:release-update] release_create and release_update codes and inputs as their records state them; release_update never sweeps unreleased work', () => {
    const create = CATALOG.require('release_create');
    expect(create.errorCodes).toContain('RELEASE_SLUG_CONFLICT');
    expect(create.errorCodes).toContain('RELEASE_WORKFLOW_RUNNING');

    const update = CATALOG.require('release_update');
    expect(update.summary).toBe('Rename or re-describe the LATEST release. Older releases are frozen.');
    expect(Object.keys(update.inputSchema).sort()).toEqual(['description', 'name', 'releaseName']);
    expect(update.errorCodes).toContain('RELEASE_SLUG_CONFLICT');
    expect(update.errorCodes).not.toContain('RELEASE_WORKFLOW_RUNNING');
  });
});

/**
 * 2.1.118 — the `release_diff` row of M17 as its `spec-operation` record
 * declares it: the row's fields one by one, and the record's new `zachowanie`
 * (the filters narrow what is read and each file is read, parsed and migrated
 * once per side; a refused entity comes back marked `rejected`, not skipped).
 */
describe('the 2.1.118 release_diff row', () => {
  it('[entity:release-diff] release_diff: project, direct, channels internal/cli/mcp/rest direct, no effects, idempotent, no content input, the record\'s eleven codes, rendered by release-tools · release_diff on internal and mcp, addressed by the from / to pair; the summary states the read narrowed by the filters, one read per side and the `rejected` row', () => {
    const D = { kind: 'direct' } as const;
    const op = expectOperationMatchesRecord(
      {
        nazwa: 'release_diff',
        zasieg: 'project',
        mediacja: 'direct',
        channels: { internal: D, cli: D, mcp: D, rest: D },
        efekty: ['none'],
        idempotencja: true,
        opisTresci: 'n/a',
        kodyBledow: [
          'VALIDATION',
          'RELEASE_NOT_FOUND',
          'INVALID_INCLUDE_FILTER',
          'INVALID_ENTITY_TYPES_FILTER',
          'CONFLICTING_FILTERS',
          'INVALID_PAGINATION',
          'INVALID_DIFF_RANGE',
          'INVALID_PATHS_FILTER',
          'INVALID_ROOTS_FILTER',
          'INVALID_SLUGS_FILTER',
          'RELEASE_CONTENT_UNAVAILABLE',
        ],
        narzedzia: { internal: ['release-tools-release-diff'], mcp: ['release-tools-release-diff'] },
      },
      RELEASE_TOOL_RECORDS,
    );
    expect(operationClassOf(op)).toBe('read');
    // `adresowanie`: the from / to pair.
    expect(Object.keys(op.inputSchema)).toEqual(expect.arrayContaining(['fromReleaseName', 'toReleaseName']));
    // `zachowanie` 2.1.118.
    expect(op.summary).toContain('The filters narrow what is read, not only the answer');
    expect(op.summary).toContain('read, parsed and migrated at most once per side of the window');
    expect(op.summary).toContain('`rejected: { fromVersion, toVersion, reason }` — never skipped');
    // 2.1.125: `current` is the working tree since the latest release, committed or not.
    expect(op.summary).toContain('between a release and the working tree (committed and uncommitted work since the latest release)');
    expect((op.inputSchema.slugs as z.ZodTypeAny).description).toContain('narrows what is read, not only the response');
    // A side whose release marker is in no ref's history: 409.
    expect(httpStatusForCode('RELEASE_CONTENT_UNAVAILABLE')).toBe(409);
  });
});

/**
 * 2.1.118 — the `release_show` row of M17 as its `spec-operation` record
 * declares it: the row's fields one by one, the record's two new codes
 * (`INVALID_PATHS_FILTER`, `INVALID_SLUGS_FILTER`) next to
 * `RELEASE_CONTENT_UNAVAILABLE`, and the new `zachowanie` (the filters `paths`
 * and `slugs` as in `release_diff`, the presence projection, `rejected` on
 * every entity row, a cache keyed by the resolved SHA).
 */
describe('the 2.1.118 release_show row', () => {
  it('[entity:release-show] release_show: project, direct, channels internal/cli/mcp/rest direct, no effects, idempotent, no content input, the record\'s nine codes, rendered by release-tools · release_show on internal and mcp, addressed by releaseName; the input takes paths, slugs and projection, and the summary states the filters, the presence projection, the `rejected` row and the SHA-keyed cache', () => {
    const D = { kind: 'direct' } as const;
    const op = expectOperationMatchesRecord(
      {
        nazwa: 'release_show',
        zasieg: 'project',
        mediacja: 'direct',
        channels: { internal: D, cli: D, mcp: D, rest: D },
        efekty: ['none'],
        idempotencja: true,
        opisTresci: 'n/a',
        kodyBledow: [
          'VALIDATION',
          'RELEASE_NOT_FOUND',
          'INVALID_INCLUDE_FILTER',
          'INVALID_ENTITY_TYPES_FILTER',
          'CONFLICTING_FILTERS',
          'INVALID_PAGINATION',
          'RELEASE_CONTENT_UNAVAILABLE',
          'INVALID_PATHS_FILTER',
          'INVALID_SLUGS_FILTER',
        ],
        narzedzia: { internal: ['release-tools-release-show'], mcp: ['release-tools-release-show'] },
      },
      RELEASE_TOOL_RECORDS,
    );
    expect(operationClassOf(op)).toBe('read');
    // `adresowanie`: `releaseName`.
    expect(Object.keys(op.inputSchema).sort()).toEqual(
      ['entityTypes', 'include', 'limit', 'offset', 'paths', 'projection', 'releaseName', 'slugs'],
    );
    const projection = op.inputSchema.projection as unknown as z.ZodTypeAny;
    expect(projection.safeParse('presence').success).toBe(true);
    expect(projection.safeParse('content').success).toBe(false);
    expect(projection.isOptional()).toBe(true);
    // `zachowanie` 2.1.118.
    expect(op.summary).toContain('`paths` and `slugs` follow the same rules as in `release_diff`');
    expect(op.summary).toContain('the filters narrow what is read, not only the answer');
    expect(op.summary).toContain('comes back `exists: false`');
    expect(op.summary).toContain('marked `rejected: { fromVersion, toVersion, reason }`, in either projection');
    // The state is the tree of the release's commit-marker; the cache is keyed by its SHA.
    expect(op.summary).toContain('a cache, if any, is keyed by the marker\'s SHA');
    expect((op.inputSchema.slugs as z.ZodTypeAny).description).toContain('narrows what is read, not only the response');
    expect(httpStatusForCode('INVALID_PATHS_FILTER')).toBe(400);
    expect(httpStatusForCode('INVALID_SLUGS_FILTER')).toBe(400);
    expect(httpStatusForCode('RELEASE_CONTENT_UNAVAILABLE')).toBe(409);
  });
});
