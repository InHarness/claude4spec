import type { FieldDeclaration } from '../../settings/field-registry.js';
import { MODULE_REQUIREMENTS } from '../../project-types/module-requirements.js';

/**
 * 0.2.113 — the consistency rules' severities, declared by the consistency check.
 * Read per run (`per-operation`). NOT writable through the API and without a card:
 * a project turns a rule on by editing `config.json` by hand.
 */
const severity = (key: string): FieldDeclaration => ({
  key,
  owner: 'consistency',
  // 2.1.77 (M19 `6tdzzl38`): `Wymaga możliwości` = `entities`.
  // 2.1.89: plus M19's `Moduł wymaga` (`pages`, `l5ti1ui1`).
  requires: [...new Set(['entities', ...MODULE_REQUIREMENTS.M19!])],
  type: { enum: ['off', 'warn', 'error'] },
  default: 'off',
  effect: 'per-operation',
  resumeLock: false,
  apiWritable: false,
});

export const CONSISTENCY_SETTINGS_FIELDS: FieldDeclaration[] = [
  severity('consistency.requireAcCoverage'),
  severity('consistency.requireModuleAc'),
  severity('consistency.requireTagConsumer'),
];
