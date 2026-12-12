import fs from 'node:fs';
import path from 'node:path';

/**
 * 2.1.9 (M11 `m11askrul`) — the `answer` of an `ask` turn, on the PEER's side.
 *
 * Two guarantees of the consultation hold here, in the one place every
 * transport (`c4s ask`, `c4s agent --ct ask`, MCP `c4s-tools.ask`) goes through
 * — `POST /api/threads/:id/ask` — rather than in each caller:
 *
 *  1. A turn that LEFT a plan (created one, or changed one) names that plan in
 *     its `answer`, by its path RELATIVE TO THE PEER PROJECT. The interaction
 *     rules ask the agent to do so; when its last message does not, the path is
 *     appended as a closing line, so the caller always learns where the plan is.
 *  2. The `answer` never carries the peer project's directory (M31 #16: a peer
 *     is addressed by its registry `id`, never by its path). Every occurrence of
 *     the project directory is rewritten relative to the project — an absolute
 *     path inside the project becomes a project-relative one, the bare
 *     directory becomes `.`.
 *
 * 2.1.17 (M05 `za3t91al`): both are a guarantee of the operation, not only a
 * rule of the turn — the endpoint closes the `answer` whether or not the agent
 * kept the rule, in the specified order: (1) the plan line, then (2) the
 * project directory scrubbed. "Left a plan" = a plan created or changed during
 * the turn (content hash before vs after); "the project directory" is the
 * peer's `cwd`, under its given and its real spelling. Absolute paths OUTSIDE
 * the project pass through untouched — including a path that merely contains
 * the project directory's spelling in its middle, or a sibling such as
 * `<dir>-old`. Only the HTTP answer is processed; the persisted `chat_message`
 * keeps what the agent wrote.
 *
 * Pure apart from one `realpathSync` (a symlinked project dir is scrubbed under
 * both spellings).
 */

/** Plans as they stood before the turn: path (relative to the `plans` root) → content hash. */
export type PlanSnapshot = Map<string, string>;

/** The two `PlanService` reads this needs — kept narrow so a test can hand a stub. */
export interface AskPlanSource {
  readonly rootDir: string;
  listPlans(): Array<{ path: string; hash: string }>;
}

export function snapshotPlans(plans: AskPlanSource | undefined): PlanSnapshot {
  const out: PlanSnapshot = new Map();
  if (!plans) return out;
  try {
    for (const p of plans.listPlans()) out.set(p.path, p.hash);
  } catch {
    // A plans root that cannot be listed leaves nothing to report — the answer
    // still gets its directory scrubbed.
  }
  return out;
}

/** Briefs as they stood before the turn: path (relative to the `briefs` root) → content hash. */
export type BriefSnapshot = Map<string, string>;

/** The one `BriefService` read this needs — kept narrow so a test can hand a stub. */
export interface AskBriefSource {
  readonly rootDir: string;
  listBriefs(): Array<{ path: string; hash: string }>;
}

/**
 * 2.1.151 (M05 `zv1u4j7y`) — the briefs listing before/after the turn, by
 * content hash, the same way plans are snapshotted. A project without a briefs
 * root (or one that cannot be listed) yields an empty snapshot, so it brings no
 * `Brief:` line.
 */
export function snapshotBriefs(briefs: AskBriefSource | undefined): BriefSnapshot {
  const out: BriefSnapshot = new Map();
  if (!briefs || typeof briefs.listBriefs !== 'function') return out;
  try {
    for (const b of briefs.listBriefs()) out.set(b.path, b.hash);
  } catch {
    // A briefs root that cannot be listed leaves nothing to report.
  }
  return out;
}

/** Artifacts (plans or briefs) created or changed between two snapshots, relative to their root. */
export function artifactsLeftByTurn(before: Map<string, string>, after: Map<string, string>): string[] {
  const left: string[] = [];
  for (const [p, hash] of after) {
    if (before.get(p) !== hash) left.push(p);
  }
  return left.sort();
}

/** Plans created or changed between the two snapshots, as paths relative to the `plans` root. */
export const plansLeftByTurn: (before: PlanSnapshot, after: PlanSnapshot) => string[] = artifactsLeftByTurn;

/** An artifact path (relative to its root — `plans` or `briefs`) as a path relative to the project, POSIX separators. */
export function projectRelativeArtifactPath(projectDir: string, rootDir: string, artifactPath: string): string {
  return path.relative(projectDir, path.join(rootDir, artifactPath)).split(path.sep).join('/');
}

/** A plan path (relative to the `plans` root) as a path relative to the project — alias of `projectRelativeArtifactPath`. */
export const projectRelativePlanPath = projectRelativeArtifactPath;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Every spelling of the project directory the answer could carry, longest first. */
function projectDirSpellings(projectDir: string): string[] {
  const spellings = new Set<string>();
  const add = (d: string) => {
    const trimmed = d.replace(/[\\/]+$/, '');
    if (trimmed.length > 1) {
      spellings.add(trimmed);
      spellings.add(trimmed.split(path.sep).join('/'));
    }
  };
  add(path.resolve(projectDir));
  try {
    add(fs.realpathSync(projectDir));
  } catch {
    // A directory that cannot be resolved has only its given spelling.
  }
  return [...spellings].sort((a, b) => b.length - a.length);
}

/**
 * Rewrites every occurrence of the project directory relative to the project:
 * `<dir>/x/y` → `x/y`, a bare `<dir>` → `.`.
 */
export function scrubProjectDir(answer: string, projectDir: string): string {
  let out = answer;
  for (const dir of projectDirSpellings(projectDir)) {
    // The directory must START a path: not preceded by a path character, so an
    // outside path that only contains this spelling (`/mnt/backup/<dir>/x`, or
    // `/private<dir>` when `<dir>` is the unresolved `/var/…` spelling) is not
    // rewritten.
    const d = `(?<![\\w.~\\-/\\\\])${escapeRegExp(dir)}`;
    // `<dir>/rest` → `rest` (a separator followed by more path).
    out = out.replace(new RegExp(`${d}[\\\\/]+(?=[^\\s\`'")\\]])`, 'g'), '');
    // What is left is the bare directory (optionally with a trailing separator)
    // — but not a longer sibling name such as `<dir>-old` or `<dir>.bak`; a
    // sentence-ending dot after it is punctuation, not part of a name.
    out = out.replace(new RegExp(`${d}[\\\\/]*(?![\\w-]|\\.\\w)`, 'g'), '.');
  }
  return out;
}

export interface FinalizeAskAnswerInput {
  answer: string;
  /** The peer project's directory (`AgentTurnDeps.cwd`). */
  projectDir: string;
  /** The `plans` root directory. Absent → no plan reporting (scrub only). */
  plansRootDir?: string;
  /** Plans the turn left, relative to the `plans` root (`plansLeftByTurn`). */
  plansLeft: string[];
  /** 2.1.151 — the `briefs` root directory. Absent → no brief reporting. */
  briefsRootDir?: string;
  /** Briefs the turn left, relative to the `briefs` root (`artifactsLeftByTurn`). */
  briefsLeft?: string[];
}

/**
 * Step 1 — the plan line: for every plan the turn left whose project-relative
 * path the answer does not contain, one closing line exactly ``Plan: `<path>` ``.
 * A plan the answer already names gets no second line.
 */
export function appendPlanLines(answer: string, projectDir: string, plansRootDir: string, plansLeft: string[]): string {
  return appendArtifactLines(answer, projectDir, plansRootDir, plansLeft, 'Plan');
}

/**
 * 2.1.151 (M05 `zv1u4j7y`) — the brief line: for every brief the turn created
 * or changed whose project-relative path (`.claude4spec/briefs/<slug>.md`) the
 * answer does not contain, one closing line exactly ``Brief: `<path>` ``.
 */
export function appendBriefLines(answer: string, projectDir: string, briefsRootDir: string, briefsLeft: string[]): string {
  return appendArtifactLines(answer, projectDir, briefsRootDir, briefsLeft, 'Brief');
}

function appendArtifactLines(
  answer: string,
  projectDir: string,
  rootDir: string,
  left: string[],
  label: 'Plan' | 'Brief',
): string {
  const missing = left
    .map((p) => projectRelativeArtifactPath(projectDir, rootDir, p))
    .filter((rel) => !answer.includes(rel));
  if (missing.length === 0) return answer;
  const lines = missing.map((rel) => `${label}: \`${rel}\``).join('\n');
  return answer.trim().length > 0 ? `${answer.replace(/\s+$/, '')}\n\n${lines}` : lines;
}

export function finalizeAskAnswer(input: FinalizeAskAnswerInput): string {
  // Step 1 (artifact lines: plans, then briefs), then step 2 — the order M05
  // `za3t91al` states.
  const withPlans = input.plansRootDir
    ? appendPlanLines(input.answer, input.projectDir, input.plansRootDir, input.plansLeft)
    : input.answer;
  const withBriefs =
    input.briefsRootDir && input.briefsLeft && input.briefsLeft.length > 0
      ? appendBriefLines(withPlans, input.projectDir, input.briefsRootDir, input.briefsLeft)
      : withPlans;
  return scrubProjectDir(withBriefs, input.projectDir);
}
