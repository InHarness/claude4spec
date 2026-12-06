/**
 * 2.1.103 — M65 (Brief Implementation): the ONE validator of a plan draft
 * (M65 `u8q0d4zj` "Jeden walidator planu"), so the portion threshold and the
 * shape of the waves have one definition. 2.1.115: the planner checks its
 * draft with the engine's `validate_result` and hands it over with its
 * `submit_result`; the module's own `validate_plan` is removed (read from the
 * release delta 2.1.114 → 2.1.115).
 *
 * What it checks, all at once (every problem is reported, none stops the walk):
 *
 *  - the schema: waves with `id`, `title`, `units`; units with `id`, `title`,
 *    `goal`, `dependsOn`, `read`, `portions` (`id`, `scope`);
 *  - unique ids of waves, of units and of the portions of a unit;
 *  - `dependsOn` acyclic and pointing only backward in wave order;
 *  - 2.1.121: every entry of `read` naming a declared specification project
 *    and one of its existing releases, and the pages, sections and entities it
 *    names existing in that release (through a {@link PlanReadResolver}: a
 *    presence read, an entity refused by the payload upgrade counting as
 *    absent; no current state of a specification is read);
 *  - at least one portion per unit;
 *  - the reading of a portion within the `packetKB` threshold ({@link PACKET_KB}),
 *    counted in the bytes of section content the presence read reports.
 *
 * 2.1.115 (M65 `yh3s05bw`): the validator is the `Walidator planu` of the
 * workflow `brief-implementation` (`./workflow.ts`). It is split in two: the
 * synchronous {@link checkPlanDraftShape} (the planner's `Schemat wyniku`) and
 * the asynchronous {@link checkPlanReads} (the reads of the brief's project),
 * which the engine runs over the planner's result in the same turn.
 */
import type { ImplementationRead } from '../../shared/implementations.js';

/**
 * `packetKB` — the packet constant (M65 `mn0svltc`, `bfkmw9v8`): the largest
 * reading of one portion, in KB (1 KB = 1024 bytes of the content the presence read reports).
 * ASSUMPTION:implementation-packet-kb — the specification names the constant
 * but not its value; 64 KB is the value used here.
 */
export const PACKET_KB = 64;

/**
 * 2.1.115 (M65 `yh3s05bw`) — `Walidator planu` of the workflow
 * `brief-implementation`, one sentence per rule, as the declaration lists them.
 */
export const PLAN_VALIDATOR_RULES: readonly string[] = [
  'wynik planera pasuje do jego schematu wyniku',
  'plan ma co najmniej jedną falę',
  'identyfikatory fal, unitów i porcji są unikalne',
  'zależności `dependsOn` nie tworzą cyklu',
  'unit zależy wyłącznie od unitów wcześniejszych w kolejności fal',
  'każde wskazanie `read` nazywa zadeklarowany projekt specyfikacji i jego istniejący release, a strona, sekcja i encja istnieje w tym release\'ie',
  'encja z `read` odmówiona przez upgrade payloadu jest problemem tak samo jak nieistniejąca',
  'każdy unit ma co najmniej jedną porcję',
  'lektura każdej porcji, liczona w bajtach treści sekcji z odczytu obecności, mieści się w progu `packetKB`, stałej paczki',
];

/** One problem of a draft: where in the draft (`waves[0].units[1].portions`) and what. */
export interface PlanProblem {
  path: string;
  message: string;
}

/** A unit's portion as the planner drafts it — without the status the loop adds. */
export interface PlanDraftPortion {
  id: string;
  scope: string;
}

export interface PlanDraftUnit {
  id: string;
  title: string;
  goal: string;
  dependsOn: string[];
  read: ImplementationRead[];
  portions: PlanDraftPortion[];
}

export interface PlanDraftWave {
  id: string;
  title: string;
  units: PlanDraftUnit[];
}

/**
 * 2.1.118 — an entity of `read` that exists in the brief's state but whose
 * payload the upgrade chain refused (the presence row's `rejected`), with the
 * chain's reason. The validator treats it as not existing.
 */
export interface PlanReadRejected {
  rejected: string;
}

/**
 * What the validator reads of the declared specification projects, always in
 * a named release (2.1.121, M65 `yh3s05bw`). `release` answers `null` when the
 * project is declared and ready and the release exists, otherwise the problem
 * in one sentence. A page is addressed by its full key `<rootId>/<path>`;
 * `null` = no such page. An entity read answers the slugs that exist, each
 * with the size of its record, or {@link PlanReadRejected} for one the payload
 * upgrade refused. Sizes are the bytes of content the presence read reports
 * (a section's own body, an entity's file).
 */
export interface PlanReadResolver {
  release(specProject: string, release: string): Promise<string | null>;
  page(at: PlanReadAt, key: string): Promise<{ sections: Array<{ anchor?: string; size: number }> } | null>;
  entities(at: PlanReadAt, type: string, slugs: readonly string[]): Promise<Map<string, number | PlanReadRejected>>;
}

/** The release a read entry names: a declared specification project and one of its releases. */
export interface PlanReadAt {
  specProject: string;
  release: string;
}

const WAVE_KEYS = ['id', 'title', 'units'];
const UNIT_KEYS = ['id', 'title', 'goal', 'dependsOn', 'read', 'portions'];
const PORTION_KEYS = ['id', 'scope'];

/** An anchor as the draft may write it — `#abc` or `abc`. */
function bareAnchor(s: string): string {
  return s.startsWith('#') ? s.slice(1) : s;
}

/** The draft path of a typed unit (`waves[0].units[1]`), so problems name the draft's own indexes. */
const UNIT_DRAFT_PATHS = new WeakMap<PlanDraftUnit, string>();

/**
 * 2.1.115 (M65 `yh3s05bw`) — the part of the plan validator that needs no
 * read: the schema of the planner's result, unique ids of waves, units and the
 * portions of a unit, `dependsOn` known, acyclic and pointing only backward in
 * wave order, and at least one portion per unit. Synchronous, so the planner
 * role's `Schemat wyniku` check of the engine can run it. `waves` is present
 * whenever the draft is typed enough to check its reads (it is the draft's
 * typed form even when `problems` is not empty).
 */
export function checkPlanDraftShape(draft: unknown): { problems: PlanProblem[]; waves?: PlanDraftWave[] } {
  const problems: PlanProblem[] = [];
  const add = (path: string, message: string) => problems.push({ path, message });

  if (!Array.isArray(draft)) {
    add('waves', 'expected an array of waves');
    return { problems };
  }
  // ASSUMPTION:implementation-plan-nonempty — a plan with no wave, or a wave
  // with no unit, is refused: nothing in it could ever be built.
  if (draft.length === 0) add('waves', 'a plan needs at least one wave');

  const waves: PlanDraftWave[] = [];
  /** unit id → the index of its wave and its draft path, for the dependency checks. */
  const unitAt = new Map<string, { wave: number; path: string }>();
  const waveIds = new Set<string>();

  draft.forEach((rawWave, wi) => {
    const wp = `waves[${wi}]`;
    const w = asObject(rawWave, wp, add);
    if (!w) return;
    unknownKeys(w, WAVE_KEYS, wp, add);
    const id = nonEmptyString(w.id, `${wp}.id`, add);
    const title = string(w.title, `${wp}.title`, add);
    if (id !== null) {
      if (waveIds.has(id)) add(`${wp}.id`, `duplicate wave id '${id}'`);
      waveIds.add(id);
    }
    const units: PlanDraftUnit[] = [];
    if (!Array.isArray(w.units)) {
      add(`${wp}.units`, 'expected an array of units');
    } else {
      if (w.units.length === 0) add(`${wp}.units`, 'a wave needs at least one unit');
      w.units.forEach((rawUnit, ui) => {
        const u = unitOf(rawUnit, `${wp}.units[${ui}]`, add);
        if (!u) return;
        if (unitAt.has(u.id)) add(`${wp}.units[${ui}].id`, `duplicate unit id '${u.id}'`);
        else unitAt.set(u.id, { wave: wi, path: `${wp}.units[${ui}]` });
        UNIT_DRAFT_PATHS.set(u, `${wp}.units[${ui}]`);
        units.push(u);
      });
    }
    waves.push({ id: id ?? '', title: title ?? '', units });
  });

  // dependsOn: known, backward in wave order, acyclic.
  waves.forEach((w, wi) => {
    w.units.forEach((u) => {
      const at = unitAt.get(u.id);
      if (!at || at.wave !== wi) return; // a duplicate — already reported
      u.dependsOn.forEach((dep, di) => {
        const dp = `${at.path}.dependsOn[${di}]`;
        const target = unitAt.get(dep);
        if (dep === u.id) add(dp, `unit '${u.id}' depends on itself`);
        else if (!target) add(dp, `unknown unit '${dep}'`);
        else if (target.wave >= wi) {
          add(dp, `unit '${u.id}' depends on '${dep}', which is not in an earlier wave — dependencies point only backward in wave order`);
        }
      });
    });
  });
  for (const cycle of dependencyCycles(waves)) {
    const at = unitAt.get(cycle[0]!);
    add(`${at?.path ?? 'waves'}.dependsOn`, `dependency cycle: ${[...cycle, cycle[0]].join(' → ')}`);
  }
  return { problems, waves };
}

/**
 * 2.1.115 (M65 `yh3s05bw`) — the part of the plan validator that reads the
 * specification: every entry of a unit's `read` names a declared specification
 * project and one of its existing releases (2.1.121), every page, section and
 * entity it names exists in that release, and the reading of every portion
 * fits the `packetKB` threshold. A refusal of the resolver itself propagates.
 */
export async function checkPlanReads(waves: readonly PlanDraftWave[], resolver: PlanReadResolver): Promise<PlanProblem[]> {
  const problems: PlanProblem[] = [];
  const add = (path: string, message: string) => problems.push({ path, message });
  const seen = new Set<string>();
  // One release check per pair (project, release), however many entries name it.
  const releases = new Map<string, Promise<string | null>>();
  const releaseProblem = (at: PlanReadAt) => {
    const key = `${at.specProject}\u0000${at.release}`;
    let p = releases.get(key);
    if (!p) {
      p = resolver.release(at.specProject, at.release);
      releases.set(key, p);
    }
    return p;
  };
  for (let wi = 0; wi < waves.length; wi++) {
    const w = waves[wi]!;
    for (let ui = 0; ui < w.units.length; ui++) {
      const u = w.units[ui]!;
      // A duplicate unit id is already a problem of the shape; its reads are checked once.
      if (seen.has(u.id)) continue;
      seen.add(u.id);
      const at = { path: UNIT_DRAFT_PATHS.get(u) ?? `waves[${wi}].units[${ui}]` };
      let size = 0;
      for (let ri = 0; ri < u.read.length; ri++) {
        const r = u.read[ri]!;
        const rp = `${at.path}.read[${ri}]`;
        const problem = await releaseProblem(r);
        if (problem !== null) {
          add(`${rp}.release`, problem);
          continue;
        }
        size += await checkRead(r, rp, resolver, add);
      }
      if (u.portions.length > 0) {
        // ASSUMPTION:implementation-portion-reading — a portion carries only a
        // free-text `scope`, so its reading is the unit's `read` shared evenly
        // among the unit's portions.
        const perPortion = size / u.portions.length;
        if (perPortion > PACKET_KB * 1024) {
          add(
            `${at.path}.portions`,
            `the reading of a portion is ${Math.ceil(perPortion / 1024)} KB, over the packetKB threshold of ${PACKET_KB} KB — split the unit into more portions or narrow its read`,
          );
        }
      }
    }
  }
  return problems;
}

async function checkRead(
  r: ImplementationRead,
  path: string,
  resolver: PlanReadResolver,
  add: (path: string, message: string) => void,
): Promise<number> {
  const at: PlanReadAt = { specProject: r.specProject, release: r.release };
  const where = `release '${r.release}' of '${r.specProject}'`;
  if (r.kind === 'page') {
    const page = await resolver.page(at, r.path);
    if (!page) {
      add(`${path}.path`, `page '${r.path}' does not exist in ${where}`);
      return 0;
    }
    if (r.sections.length === 0) return page.sections.reduce((n, s) => n + s.size, 0);
    let size = 0;
    r.sections.forEach((anchor, si) => {
      const hit = page.sections.find((s) => s.anchor === bareAnchor(anchor));
      if (!hit) add(`${path}.sections[${si}]`, `page '${r.path}' has no section '${anchor}'`);
      else size += hit.size;
    });
    return size;
  }
  const found = await resolver.entities(at, r.type, r.slugs);
  // ASSUMPTION:dev-0029 — an entity read counts towards the portion's budget
  // with its file's size from the presence read, beside the section bytes.
  let size = 0;
  r.slugs.forEach((slug, si) => {
    const s = found.get(slug);
    if (s === undefined) add(`${path}.slugs[${si}]`, `entity '${r.type}/${slug}' does not exist in ${where}`);
    else if (typeof s !== 'number') {
      // 2.1.118: a payload the upgrade chain refused is a problem just like an absent entity.
      add(`${path}.slugs[${si}]`, `entity '${r.type}/${slug}' is refused by the payload upgrade (${s.rejected}) — it counts as not existing in ${where}`);
    } else size += s;
  });
  return size;
}

/** Every elementary cycle of `dependsOn` among known units, each once, as a list of unit ids. */
function dependencyCycles(waves: PlanDraftWave[]): string[][] {
  const deps = new Map<string, string[]>();
  for (const w of waves) for (const u of w.units) if (!deps.has(u.id)) deps.set(u.id, u.dependsOn.filter((d) => d !== u.id));
  const cycles: string[][] = [];
  const seen = new Set<string>();
  const state = new Map<string, 'open' | 'done'>();
  const stack: string[] = [];
  const visit = (id: string) => {
    state.set(id, 'open');
    stack.push(id);
    for (const d of deps.get(id) ?? []) {
      if (!deps.has(d)) continue;
      if (state.get(d) === 'open') {
        const cycle = stack.slice(stack.indexOf(d));
        const key = [...cycle].sort().join('\u0000');
        if (!seen.has(key)) {
          seen.add(key);
          cycles.push(cycle);
        }
      } else if (!state.has(d)) visit(d);
    }
    stack.pop();
    state.set(id, 'done');
  };
  for (const id of deps.keys()) if (!state.has(id)) visit(id);
  return cycles;
}

function unitOf(raw: unknown, up: string, add: (path: string, message: string) => void): PlanDraftUnit | null {
  const u = asObject(raw, up, add);
  if (!u) return null;
  unknownKeys(u, UNIT_KEYS, up, add);
  const id = nonEmptyString(u.id, `${up}.id`, add);
  const title = nonEmptyString(u.title, `${up}.title`, add);
  const goal = nonEmptyString(u.goal, `${up}.goal`, add);
  const dependsOn = stringArray(u.dependsOn, `${up}.dependsOn`, add) ?? [];

  const read: ImplementationRead[] = [];
  if (!Array.isArray(u.read)) add(`${up}.read`, 'expected an array of reads');
  else u.read.forEach((x, i) => {
    const r = readOf(x, `${up}.read[${i}]`, add);
    if (r) read.push(r);
  });

  const portions: PlanDraftPortion[] = [];
  if (!Array.isArray(u.portions)) add(`${up}.portions`, 'expected an array of portions');
  else {
    if (u.portions.length === 0) add(`${up}.portions`, 'a unit needs at least one portion');
    const ids = new Set<string>();
    u.portions.forEach((x, i) => {
      const pp = `${up}.portions[${i}]`;
      const p = asObject(x, pp, add);
      if (!p) return;
      unknownKeys(p, PORTION_KEYS, pp, add);
      const pid = nonEmptyString(p.id, `${pp}.id`, add);
      const scope = nonEmptyString(p.scope, `${pp}.scope`, add);
      if (pid !== null) {
        // ASSUMPTION:implementation-portion-id-scope — a portion id is unique
        // within its unit: the pin addresses a portion together with its unit.
        if (ids.has(pid)) add(`${pp}.id`, `duplicate portion id '${pid}' in this unit`);
        ids.add(pid);
      }
      if (pid !== null && scope !== null) portions.push({ id: pid, scope });
    });
  }
  if (id === null || title === null || goal === null) return null;
  return { id, title, goal, dependsOn, read, portions };
}

function readOf(raw: unknown, rp: string, add: (path: string, message: string) => void): ImplementationRead | null {
  const r = asObject(raw, rp, add);
  if (!r) return null;
  // 2.1.121 (M65 `yh3s05bw`): every entry names a spec project and one of its releases.
  if (r.kind === 'page') {
    unknownKeys(r, ['kind', 'specProject', 'release', 'path', 'sections'], rp, add);
    const specProject = nonEmptyString(r.specProject, `${rp}.specProject`, add);
    const release = nonEmptyString(r.release, `${rp}.release`, add);
    const p = nonEmptyString(r.path, `${rp}.path`, add);
    const sections = stringArray(r.sections, `${rp}.sections`, add);
    return specProject !== null && release !== null && p !== null && sections !== null
      ? { kind: 'page', specProject, release, path: p, sections }
      : null;
  }
  if (r.kind === 'entity') {
    unknownKeys(r, ['kind', 'specProject', 'release', 'type', 'slugs'], rp, add);
    const specProject = nonEmptyString(r.specProject, `${rp}.specProject`, add);
    const release = nonEmptyString(r.release, `${rp}.release`, add);
    const type = nonEmptyString(r.type, `${rp}.type`, add);
    const slugs = stringArray(r.slugs, `${rp}.slugs`, add);
    if (slugs !== null && slugs.length === 0) add(`${rp}.slugs`, 'an entity read names at least one slug');
    return specProject !== null && release !== null && type !== null && slugs !== null && slugs.length > 0
      ? { kind: 'entity', specProject, release, type, slugs }
      : null;
  }
  add(`${rp}.kind`, `expected 'page' or 'entity', got ${JSON.stringify(r.kind)}`);
  return null;
}

// ── small checks, each reporting and returning null on a miss ──────────────────

export function asObject(
  v: unknown,
  p: string,
  add: (path: string, message: string) => void,
): Record<string, unknown> | null {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) {
    add(p, 'expected an object');
    return null;
  }
  return v as Record<string, unknown>;
}

export function unknownKeys(
  o: Record<string, unknown>,
  allowed: readonly string[],
  p: string,
  add: (path: string, message: string) => void,
): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) add(`${p}.${k}`, `unknown field '${k}'`);
}

function string(v: unknown, p: string, add: (path: string, message: string) => void): string | null {
  if (typeof v !== 'string') {
    add(p, 'expected a string');
    return null;
  }
  return v;
}

export function nonEmptyString(v: unknown, p: string, add: (path: string, message: string) => void): string | null {
  if (typeof v !== 'string' || v.trim() === '') {
    add(p, 'expected a non-empty string');
    return null;
  }
  return v;
}

function stringArray(v: unknown, p: string, add: (path: string, message: string) => void): string[] | null {
  if (!Array.isArray(v)) {
    add(p, 'expected an array of strings');
    return null;
  }
  let ok = true;
  v.forEach((x, i) => {
    if (typeof x !== 'string' || x === '') {
      add(`${p}[${i}]`, 'expected a non-empty string');
      ok = false;
    }
  });
  return ok ? (v as string[]) : null;
}
