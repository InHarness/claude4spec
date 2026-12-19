import { FieldRegistry } from './field-registry.js';
import { PROJECT_SETTINGS_FIELDS, ROOTS_OVERLAP_RULE } from '../workspace/project-settings-fields.js';
import { WRITING_STYLE_SETTINGS_FIELDS } from '../services/writing-style-settings-fields.js';
import { SPEC_SKILLS_SETTINGS_FIELDS } from '../services/spec-skills-settings-fields.js';
import { AGENT_SETTINGS_FIELDS } from '../services/agent-settings-fields.js';
import { GIT_SETTINGS_FIELDS } from '../services/git-settings-fields.js';
import { CONSISTENCY_SETTINGS_FIELDS } from '../discovery/ops/consistency-settings-fields.js';
import { entitySettingsFields } from '../core/plugin-host/entity-settings-fields.js';
import { PROJECT_TYPE_SETTINGS_FIELDS } from '../project-types/project-type-settings-fields.js';
import { CODE_SPEC_PROJECTS_SETTINGS_FIELDS } from '../code-spec-projects/code-spec-projects-settings-fields.js';
import { IMPLEMENTATION_SETTINGS_FIELDS } from './implementation-checks-field.js';
import { PROJECT_COMMANDS_SETTINGS_FIELDS } from '../project-commands/project-commands-settings-fields.js';
import { ACCESS_SETTINGS_FIELDS } from './access-settings-field.js';

export interface BuildFieldRegistryInput {
  /** Entity types the host knows, for the `entities` unknown-slug warning. */
  knownEntityTypes?: () => string[];
}

/**
 * 0.2.113 — `config.json` as the SUM of what the modules declare. 2.1.21 (M26
 * `vm9rajvn`): the sum of the layer's field tables ONLY — plugins contribute no
 * fields and have no reserved `plugins.<package>` namespace. Built per request
 * (M26 `alfjoj17`): nothing outlives the call.
 */
export function buildFieldRegistry(input: BuildFieldRegistryInput = {}): FieldRegistry {
  return new FieldRegistry()
    .register(
      ...PROJECT_SETTINGS_FIELDS,
      ...PROJECT_TYPE_SETTINGS_FIELDS,
      ...WRITING_STYLE_SETTINGS_FIELDS,
      ...SPEC_SKILLS_SETTINGS_FIELDS,
      ...AGENT_SETTINGS_FIELDS,
      ...GIT_SETTINGS_FIELDS,
      // 2.1.142 (M24): no `remoteApiUrl` — the remote address is the production
      // constant, overridden only by the `--remote-url` start flag.
      ...CONSISTENCY_SETTINGS_FIELDS,
      ...entitySettingsFields(input.knownEntityTypes),
      ...CODE_SPEC_PROJECTS_SETTINGS_FIELDS,
      ...IMPLEMENTATION_SETTINGS_FIELDS,
      // 2.1.129 (M63 `kxc054ww`, M65 `t7fw7nwq`): no `planExecution.*` nor
      // `implementation.gates|review|maxRounds` — a workflow's settings are not the project's.
      // 2.1.117 (M68 `v38b9gxj`): `commands`, the project's command registry.
      ...PROJECT_COMMANDS_SETTINGS_FIELDS,
      // 2.2.8 (M77 `m5rt1n64`): `access`, the project's access relation.
      ...ACCESS_SETTINGS_FIELDS,
    )
    // 2.1.131 (M28 `fxcropku`): no `git.commitTarget` rule — the keys are retired.
    .registerCrossFieldRule(ROOTS_OVERLAP_RULE);
}

/** The registry without the known-entity-types probe — what the resume-config snapshot locks. */
export const STATIC_FIELD_REGISTRY = buildFieldRegistry();
