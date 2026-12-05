import type { EntityContribution } from '@c4s/plugin-runtime';
import {
  AC_LABEL,
  AC_LABEL_PLURAL,
  AC_PATH_PREFIX,
  AC_TYPE,
} from '../../identity.js';
import { acSerialization } from './serializer.js';
import { acSystemPrompt } from './system-prompt.js';
import { acData, acSlugPattern } from './schema.js';

/**
 * The `ac` contribution.
 *
 * The generated `/api/acs` router serves every CRUD verb from `data` below;
 * there is no `backend.routes`, and no CRUD service: `AcService` was deleted in
 * tier K and nothing it held was CRUD-shaped. Of what it did hold,
 * `classifyVerifies` became a free function and the `status = 'active'` default
 * became `systemPrompt.defaultPredicate`, which applies to every transport at
 * once rather than to one service's list method.
 *
 * 2.1.119 — no `backend` either. The LLM semantic audit (`AcAnalysisService`
 * on `backend.service`, the `ac-tools` MCP server with its one tool
 * `analyze_ac_against_entities` on `backend.mcpServer`) is retired: the type
 * has only the host-generated CRUD and no type-specific operations. Judging
 * criteria is the `ac-audit` subagent's, which this envelope also contributes —
 * which is precisely why the two ship as one unit.
 *
 * No `dependsOn`. `verifies[].slug` carries `ref: '$type'`, a POLYMORPHIC ref
 * whose target type is whatever the sibling `type` field says, so there is no
 * one type that must be registered first. That is the same reason this envelope
 * is not the `ui-view` + `design-system` case: a fixed single-target ref binds
 * its target into the same envelope, and a polymorphic one binds nothing —
 * applying that rule here would put every type in one package.
 */
// 2.1.20 (M13 z7l89jhf) — the type's frontend is NOT part of this contribution:
// the host rejects a `frontend` key here. `acFrontendModule` (./frontend/module.tsx) enters
// through the package's browser entry (`src/frontend.tsx`, `exports['./frontend']`)
// via `registerFrontendModule`.
export const acEntity: EntityContribution = {
  type: AC_TYPE,
  data: acData,
  slugPattern: acSlugPattern,
  // 1 — initial; 2 — `title` lifted out of `text` as a derived label; 3 — `text`
  // and `description` collapsed back INTO `title`, which is now the criterion.
  payloadVersion: 3,
  // Slug is slugified prose, so two entities that start alike are two entities —
  // suffix rather than refuse. `diagram` left this group in 0.2.22: a repeated
  // diagram TITLE is now a hard conflict, because two diagrams meant to be one
  // is a worse outcome than a refusal. An AC is different — two criteria opening
  // with the same clause are ordinary.
  slugCollision: 'suffix',

  label: AC_LABEL,
  labelPlural: AC_LABEL_PLURAL,
  pathPrefix: AC_PATH_PREFIX,
  ...acSerialization,
  systemPrompt: acSystemPrompt,
};
