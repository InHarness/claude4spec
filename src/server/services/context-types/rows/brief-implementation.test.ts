import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TOOL_GROUPS } from '@inharness-ai/agent-adapters';
import {
  CONTEXT_TYPE_REGISTRY,
  CONTEXT_TYPE_ROWS,
  projectContextTypeRows,
  rowBuiltinGroups,
  rowBuiltinGroupsPosture,
  rowOperationClasses,
  validateContextTypeRegistry,
} from '../registry.js';
import { contextTypeShellRowsFor, KNOWN_CONTEXT_TYPES } from '../../chat-context.js';
import { turnServerNames } from '../../turn-mcp-servers.js';
import { HOST_PROJECT_TYPE_ENTRIES } from '../../../project-types/entries.js';
import { MODULE_REQUIREMENTS } from '../../../project-types/module-requirements.js';
import { implementationBuilderScope, type AgentExecutionScope } from '../../agent-execution-scope.js';
import { IMPLEMENTATION_ROLES } from '../../../../shared/implementations.js';
import { BRIEF_IMPLEMENTATION_COMPOSITION } from '../../system-prompt/compositions/brief-implementation.js';
import { BRIEF_IMPLEMENTATION_ROW } from './brief-implementation.js';
import { effectiveToolClass, gateServers } from '../../../operations/profile-gate.js';
import { buildImplementationToolsServer, IMPLEMENTATION_TOOLS_BY_ROLE } from '../../../mcp/implementation-tools.js';

/**
 * 2.1.103 — unit `role-context`: the `brief_implementation` row (M65 `pj3hrslu`)
 * and its places in the registry (M44 `k3gkrn09`, `3f5ej79s`), the role
 * postures (M65 `iwlvtnj7`) and the placement on the grid (M65 `hjyxv7m3`).
 */
describe('the brief_implementation row (M65 pj3hrslu)', () => {
  it('[section:pj3hrslu] the row: M65 its sole owner; inherits code-write; entry —; + implementation-tools + code-tools; overlay; posture unavailable; read; no subagent; background tasks off; own composition; Wątek implementation_pin', () => {
    const row = CONTEXT_TYPE_REGISTRY.brief_implementation;
    expect(row).toBe(BRIEF_IMPLEMENTATION_ROW);
    expect(row.owner).toBe('M65');
    // `Wymaga możliwości` empty: the row inherits the module's requirement.
    expect(row.requiresCapabilities).toEqual([]);
    expect(row.moduleRequires).toEqual(MODULE_REQUIREMENTS.M65);
    expect(row.moduleRequires).toEqual(['code-write']);
    // `Wejście: —` — founded only by the loop.
    expect(row.entry).toEqual([]);
    // Row positions, not the pool.
    expect(row.servers).toEqual(['implementation-tools', 'code-tools']);
    expect(row.uiChrome).toBe('overlay');
    expect(row.posture.kind).toBe('unavailable');
    expect([...rowOperationClasses(row)]).toEqual(['read']);
    expect(row.subagent).toBeNull();
    expect(row.backgroundTasks).toBe('disabled');
    expect(row.promptComposition).toEqual({ own: BRIEF_IMPLEMENTATION_COMPOSITION });
    expect(row.threadArtifact).toBe('implementation_pin');
  });

  it('[section:pj3hrslu] [section:hjyxv7m3] the value exists only with code-write, and the implementation-tools mount only with code-write', () => {
    expect(projectContextTypeRows(new Set(['code-root'])).map((r) => r.value)).not.toContain('brief_implementation');
    expect(projectContextTypeRows(new Set(['code-root', 'code-write'])).map((r) => r.value)).toContain('brief_implementation');
    const row = BRIEF_IMPLEMENTATION_ROW;
    expect([...turnServerNames(row, { parentThreadId: null, capabilities: new Set(['code-root', 'code-write']) })]).toEqual(
      expect.arrayContaining(['skill-tools', 'workspace-tools', 'implementation-tools', 'code-tools']),
    );
    expect(turnServerNames(row, { parentThreadId: null, capabilities: new Set(['code-root']) }).has('implementation-tools')).toBe(false);
  });

  it('[section:pj3hrslu] the profile gate (`Klasy operacji: read`) keeps every implementation-tools tool of every role: the server owns no catalog operation', () => {
    // `get_brief` shares its name with M21's catalog row (class `brief`); it is not that row's tool.
    expect(effectiveToolClass('get_brief', { server: 'brief-tools' })).toBe('brief');
    expect(effectiveToolClass('get_brief', { server: 'implementation-tools' })).toBeUndefined();
    for (const role of IMPLEMENTATION_ROLES) {
      const server = buildImplementationToolsServer({
        threadId: 't1',
        pin: { implementationPath: '.claude4spec/implementations/a.json', role, ...(role === 'planner' ? {} : { unitId: 'u1' }) },
        codeRoot: '/w',
        projectId: 'p1',
        sources: { readBrief: async () => ({ body: '' }), planReads: () => ({}) as never },
      });
      const [gated] = gateServers(rowOperationClasses(BRIEF_IMPLEMENTATION_ROW), [{ name: 'implementation-tools', server }]);
      expect(gated?.server.tools?.map((t) => t.name), role).toEqual([...IMPLEMENTATION_TOOLS_BY_ROLE[role]]);
    }
  });

  it('[section:iwlvtnj7] [section:pj3hrslu] the built-in groups by the pin\'s role: all for planner, verifier, reviewer; none for the builder', () => {
    const row = BRIEF_IMPLEMENTATION_ROW;
    expect(rowBuiltinGroupsPosture(row, { pinRole: 'builder' })).toBe('none');
    expect(rowBuiltinGroups(row, { pinRole: 'builder' })).toEqual([]);
    for (const role of ['planner', 'verifier', 'reviewer'] as const) {
      expect(rowBuiltinGroupsPosture(row, { pinRole: role }), role).toBe('all');
      expect(new Set(rowBuiltinGroups(row, { pinRole: role })), role).toEqual(new Set(TOOL_GROUPS));
    }
    // Read without a pin, the row withholds every group.
    expect(new Set(rowBuiltinGroups(row))).toEqual(new Set(TOOL_GROUPS));
  });

  it('[section:k3gkrn09] the code map has the entry, and it is the only one whose built-in groups branch on the pin\'s role', () => {
    expect(KNOWN_CONTEXT_TYPES).toContain('brief_implementation');
    const branching = CONTEXT_TYPE_ROWS.filter((r) => typeof r.builtinGroups === 'object' && 'byPinRole' in r.builtinGroups);
    expect(branching.map((r) => r.value)).toEqual(['brief_implementation']);
    // Every other row answers the same groups whatever the pin.
    for (const r of CONTEXT_TYPE_ROWS.filter((x) => x !== BRIEF_IMPLEMENTATION_ROW)) {
      for (const role of IMPLEMENTATION_ROLES) expect(rowBuiltinGroups(r, { pinRole: role }), r.value).toEqual(rowBuiltinGroups(r));
    }
  });

  it('[section:3f5ej79s] the index has the value; the start-up invariants hold for every host type; the shell reads its Wątek column', () => {
    expect(CONTEXT_TYPE_ROWS.map((r) => r.value)).toContain('brief_implementation');
    expect(() => validateContextTypeRegistry(HOST_PROJECT_TYPE_ENTRIES)).not.toThrow();
    const shell = contextTypeShellRowsFor(new Set(['code-root', 'code-write'])).find((r) => r.value === 'brief_implementation');
    expect(shell).toEqual({ value: 'brief_implementation', thread: { column: 'implementation_pin', artifactKind: 'implementation' }, shell: 'overlay' });
  });
});

describe('the builder\'s path scope (M65 8042q158, m65-requires-m05)', () => {
  const root = path.resolve('/w/shop-backend');
  const resolved: AgentExecutionScope = {
    allowedPaths: [],
    // The `sources` root (`agentDirectFs: nie`) puts the base on the deny-list; plus a user entry and an artifact dir.
    disallowedPaths: [root, path.join(root, 'secrets'), path.join(root, '.claude4spec', 'plans')],
    artifactDenyDirs: [root, path.join(root, '.claude4spec', 'plans')],
    userAllowedPaths: [],
    userDisallowedPaths: ['secrets'],
    pageRootDirs: [],
    claudeSandbox: { enabled: true, filesystem: { denyRead: [], denyWrite: [], allowWrite: [] } },
  };

  it('[section:8042q158] the code root is the scope, .claude4spec/ the ban; the other deny entries stay', () => {
    const scope = implementationBuilderScope(resolved, root, root);
    expect(scope.allowedPaths).toEqual([root]);
    expect(scope.disallowedPaths).not.toContain(root);
    expect(scope.disallowedPaths).toEqual(expect.arrayContaining([path.join(root, 'secrets'), path.join(root, '.claude4spec')]));
    expect(scope.artifactDenyDirs).toContain(path.join(root, '.claude4spec'));
    expect(scope.claudeSandbox.filesystem.allowWrite).toEqual([root]);
    expect(scope.claudeSandbox.filesystem.denyWrite).toContain(path.join(root, '.claude4spec'));
    expect(scope.claudeSandbox.filesystem.denyRead).not.toContain(root);
    expect(scope.disallowedPaths).toContain(path.join(root, '.claude4spec', 'plans'));
  });

  it('[section:8042q158] only the system sources entry is lifted: a user deny entry covering the project base survives in the builder\'s scope', () => {
    // The user put the project base itself (`.`) and a parent directory in `agent.disallowedPaths`;
    // `.` resolves to the same path as the `sources` root's system entry.
    const parent = path.dirname(root);
    const withUserBase: AgentExecutionScope = {
      ...resolved,
      disallowedPaths: [root, parent, path.join(root, 'secrets'), path.join(root, '.claude4spec', 'plans')],
      userDisallowedPaths: ['.', '..', 'secrets'],
    };
    const scope = implementationBuilderScope(withUserBase, root, root);
    expect(scope.disallowedPaths).toEqual(expect.arrayContaining([root, parent, path.join(root, 'secrets'), path.join(root, '.claude4spec')]));
    expect(scope.claudeSandbox.filesystem.denyRead).toEqual(expect.arrayContaining([root, parent]));
    expect(scope.claudeSandbox.filesystem.denyWrite).toEqual(expect.arrayContaining([root, parent]));
    expect(scope.userDisallowedPaths).toEqual(['.', '..', 'secrets']);
    // An ancestor deny entry the user did NOT write (a system one) is still lifted.
    const systemOnly = implementationBuilderScope({ ...resolved, disallowedPaths: [...resolved.disallowedPaths, parent], artifactDenyDirs: [...resolved.artifactDenyDirs, parent] }, root, root);
    expect(systemOnly.disallowedPaths).not.toContain(root);
    expect(systemOnly.disallowedPaths).not.toContain(parent);
  });
});
