import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import matter from 'gray-matter';
import type { PluginSkillContribution, WritingStyleContribution } from '../../shared/plugin-host/manifest.js';
import { HOST_API_CONTEXT_TYPES } from '../../shared/plugin-host/manifest.js';
import type { ChatContextType } from '../../shared/entities.js';
import type { SkillSource } from '../../shared/writing-styles.js';
import { readConfig } from '../config.js';
import { CONTEXT_TYPE_REGISTRY, CONTEXT_TYPE_ROWS } from './context-types/registry.js';
import type { ContextTypeBindingSkill } from './context-types/row.js';

export type SkillScope = 'writing-style' | 'contextual';

/**
 * 2.1.9 (M37 `zscui1qz`) — the VALUE a source stamps on every entry it delivers
 * and on every read answer. It is not the identity of a registration: the two
 * `.claude/skills` roots are two registrations (`user-project`, `user-global`)
 * sharing the one value `user`.
 *
 * `project-rooted` and `project-exposed` are declared by M52, not by this module —
 * the registry only names them. Both are registered per project context by M52
 * (`project-rooted-skills.ts`, `project-exposed-skills.ts`).
 */
export type { SkillSource } from '../../shared/writing-styles.js';

/**
 * A rung of the precedence chain (M37 `aw9kcadc`). The chain is the REGISTRY's
 * order, one per `scope`; a source's declaration cites its rung per admitted
 * scope and never repeats the order.
 */
export type SkillRung = 'host' | 'project-rooted' | 'user-project' | 'project-exposed' | 'user-global' | 'plugin';

/** Highest rank first. A rung absent from a scope's chain cannot rank there. */
export const SKILL_PRECEDENCE: Readonly<Record<SkillScope, readonly SkillRung[]>> = {
  'writing-style': ['project-rooted', 'user-project', 'project-exposed', 'user-global', 'plugin'],
  /**
   * 2.1.103 (M37 `zscui1qz`): `host` admits `contextual` only. ASSUMPTION:host-skill-rank —
   * the specification gives the `host` registration no rung; it stands first, because a
   * host package is "not editable by the project" (M37 `fgehgc8h`): no project or plugin
   * package may shadow the instructions of a host process under the same slug.
   */
  contextual: ['host', 'plugin', 'project-rooted', 'project-exposed'],
};

/** How a source refreshes its metadata (declaration field `skan`). */
export type SkillScanCadence = 'on-demand' | 'push' | 'live';

/**
 * Why a slug the registry can name resolves to nothing (M37 `vsa4f54s`).
 *
 * - `outside-registry` — "styl spoza rejestru": stated by the registry itself, for
 *   any slug no source delivers and no source reports.
 * - `envelope-not-loaded` — "wkład koperty niezaładowany": reported by the `plugin`
 *   source for the slugs of a package that did not load (skipped by the M33 gate
 *   after its manifest was read) or of a single entry rejected by the loader's
 *   contribution check. The detail (which package, what value) stays in the
 *   loader's warning and in `detail`.
 * - `provider-unreachable` — "dostawca podpięcia nieosiągalny": reported by the
 *   `project-exposed` source (M52) for a connection (`access` entry with
 *   `skills:read`) whose target is no provider. Unlike the other reasons it
 *   does not stop the start (M01 `7yzu5k8u`).
 * - `project-not-connected` — "projekt niepołączony" (2.2.8): reported by the
 *   `project-exposed` source for the slug of a project exposed in the workspace
 *   toward which `skills:read` does not pass the access evaluation;
 *   `load_skill_file` refuses it with `ACCESS_DENIED`, not `SKILL_NOT_FOUND`.
 */
export type SkillUnresolvedReason = 'outside-registry' | 'envelope-not-loaded' | 'provider-unreachable' | 'project-not-connected';

/** A slug a source knows but does not deliver — always with a reason. */
export interface UnresolvedSkillSlug {
  slug: string;
  reason: Exclude<SkillUnresolvedReason, 'outside-registry'>;
  /** Human detail for messages, e.g. `package "x" was skipped: host API …`. */
  detail?: string;
  /** 2.2.8: the project id the slug belongs to (`project-not-connected`, `provider-unreachable`). */
  target?: string;
}

/** What `unresolvedReason(slug)` answers for a slug no source delivers. */
export interface SkillUnresolved {
  slug: string;
  reason: SkillUnresolvedReason;
  detail?: string;
  target?: string;
}

export interface SkillMetadata {
  slug: string;
  title: string;
  description: string;
  /**
   * 2.1.127 (M37 `2k3yrou1`) — optional version of the package-format contract
   * (header + anatomy), not of the content. Absent = compatible with every app
   * version. The disk-reading sources (`user`, `project-rooted`) skip an entry
   * whose value exceeds {@link SUPPORTED_SKILL_COMPAT_VERSION}; the `plugin`
   * source does not check it.
   */
  compatVersion?: number;
  language: 'en' | 'pl';
  scope: SkillScope;
  /** The `source` value of the registration the entry came from. */
  source: SkillSource;
  /**
   * Reach of a `scope: 'contextual'` entry in context types. Omitted is never
   * the empty set (2.1.88, M37 `fs6xai8n`): in the envelope it is the whole
   * `ContextType` set of the declared Host API version — the `plugin` source
   * stores that set, so it never leaves the field `undefined` — and in a project
   * skill it is every value of the project registry, judged against the current
   * registry (`undefined` here: it matches whatever value a turn of the project
   * has). A value the project registry lacks yields no row there. Its carrier
   * depends on the source: the envelope declaration (`plugin`),
   * the package frontmatter (`project-rooted`) or the exposure fields
   * (`project-exposed`). The `.claude/skills` roots never deliver it — they do not
   * admit `contextual` at all. Meaningless for a writing style.
   *
   * Typed as the value strings, not `ChatContextType`: a plugin's declared set
   * (Host API 2.3) carries `code_reader`, which `ChatContextType` does not name
   * yet — consumers compare with `includes`, never switch over the union.
   */
  contextTypes?: string[];
  /** Absolute package dir; `''` for an in-memory (pushed) entry. */
  path: string;
  /**
   * 2.1.9 (M37 `ixkjxpua`) — the provider's project id, set ONLY by the
   * `project-exposed` source; it becomes the listing row's `project`. Never a path.
   */
  project?: string;
}

/**
 * A filesystem root scanned by the `user` source. `registration` names which of
 * the two registrations it is — project (`<cwd>/.claude/skills`) or global
 * (`~/.claude/skills`); {@link SkillRegistry.load} defaults the first root to
 * `user-project` and the rest to `user-global`.
 *
 * `source` stays the LITERAL `'user'`: a root on disk is never a plugin push.
 */
export interface SkillRoot {
  dir: string;
  source: 'user';
  registration?: 'user-project' | 'user-global';
}

/**
 * One file of a skill package, as the registry holds it in memory.
 *
 * 0.2.36 split what used to be a bare `Record<path, string>` into a record with
 * METRICS, because the package is no longer delivered wholesale — it is served
 * one named file at a time by `load_skill_file`, and the model has to be able to
 * see what a subfile COSTS before it pays for it. `bytes`/`lines` are exactly
 * the manifest that operation emits.
 *
 * A non-text file SURVIVES the scan with `isText: false` instead of being
 * dropped: "it is in the package, and this channel will not serve it" is what
 * the `NOT_TEXT` refusal needs to be predictable. Its `content` stays empty.
 */
export interface SkillPackageFile {
  /** POSIX-relative to the package dir — the `file` argument of `load_skill_file`. */
  path: string;
  bytes: number;
  /** 0 for a non-text file. */
  lines: number;
  isText: boolean;
  /** '' for a non-text file. */
  content: string;
}

/**
 * The resolved winner of a slug (contract `kontrakt-skillregistry-skillmetadata-resolvedskill`).
 *
 * `files` is the WHOLE package except `SKILL.md` and is a structure internal to
 * the registry: it never leaves the process in one piece — `load_skill_file`
 * emits either the manifest (metrics only) or one named subfile.
 */
export interface ResolvedSkill {
  metadata: SkillMetadata;
  /** `SKILL.md` in the form the entry's source reads it (`user`/`plugin`: body without frontmatter). */
  content: string;
  files: Record<string, SkillPackageFile>;
  /**
   * The disk hash of `SKILL.md` — present iff the source's file read returns one
   * (`project-rooted`); the registry carries it unchanged and never computes it
   * (2.1.23 contract). An invalid package does not go through `ResolvedSkill`.
   */
  hash?: string;
}

/** What one scan of a source yields: admitted-or-not entries, plus packages it could not parse. */
export interface SkillSourceScan {
  entries: SkillMetadata[];
  /** Packages found but malformed/unsupported — slug + human reason (diagnostics only). */
  skipped: Array<{ slug: string; reason: string }>;
}

/** The answer of a source's "odczyt pliku" operation. */
export interface SkillFileRead {
  content: string;
  files: Record<string, SkillPackageFile>;
  hash?: string;
}

/**
 * 2.1.9 (M37 `7pj9yx9k`, M52 `q6jr8zoj`) — an INVALID package a source still
 * serves: found by the source, outside the registry (validity gates only the
 * entry), readable under a slug no source resolves. Whatever of the header could
 * be read travels along; `content` is absent when the package has no `SKILL.md`.
 */
export interface InvalidSkillRead {
  slug: string;
  /** The `source` value of the registration that serves it. */
  source: SkillSource;
  /** Why the package is not a registry entry (the header's broken field, a missing `SKILL.md`, …). */
  invalidReason: string;
  title?: string;
  description?: string;
  scope?: SkillScope;
  content?: string;
  files: Record<string, SkillPackageFile>;
  hash?: string;
}

/**
 * M37 `zscui1qz` — the contract every skill source registers under. The registry
 * knows no carrier; it knows only this declaration and these operations.
 */
export interface SkillSourceRegistration {
  /** Identity of the registration (two registrations may share one `source` value). */
  readonly name: string;
  /** Stamped on `SkillMetadata.source` of every entry and on every read answer. */
  readonly source: SkillSource;
  /** Admission rule: an entry whose `scope` is not listed is ignored with a warning. */
  readonly scopes: readonly SkillScope[];
  /** The rung this source occupies in the chain of each admitted scope. */
  readonly rank: Readonly<Partial<Record<SkillScope, SkillRung>>>;
  /** Declaration only — the owner of the source writes; the registry writes nothing. */
  readonly writable: boolean;
  /** Metadata refresh cadence. */
  readonly scan: SkillScanCadence;
  /** Optional manifest limit: over it `files` is cut and the answer carries `truncated` + hint. No declaration, no limit. */
  readonly manifestLimit?: number;
  /** Current entries of the source. */
  list(): SkillSourceScan;
  /**
   * "Odczyt pliku" — the content in the form a thread may write back, plus an
   * optional `hash`. A source that reads live through something asynchronous
   * (`project-exposed`: the provider's context) returns a promise; such an entry
   * is read with {@link SkillRegistry.resolveLive}.
   */
  read(metadata: SkillMetadata): SkillFileRead | Promise<SkillFileRead>;
  /** Slugs the source knows but does not deliver, each with its reason. */
  unresolved(): UnresolvedSkillSlug[];
  /**
   * Optional — an invalid package of this source under `slug`, served by the
   * registry only when no source resolves the slug (M37 `7pj9yx9k`). A source
   * that serves no invalid packages omits it.
   */
  readInvalid?(slug: string): InvalidSkillRead | undefined;
  /**
   * Optional — a cheap fingerprint of the source's on-disk state (names, mtimes,
   * sizes; never content). A source that declares it is re-scanned on the first
   * query after the fingerprint changes, whatever the coalescing window says: a
   * write through the source's owner (or by hand) is visible to the very next
   * read. A source without it is coalesced by the window alone.
   */
  changeStamp?(): string;
}

/**
 * What the prompt is allowed to know about a skill: its name, what it is for, and
 * where the winning entry came from (M37 `ixkjxpua`). The BODY is fetched on
 * demand through `load_skill_file`.
 */
export interface SkillListingEntry {
  slug: string;
  description: string;
  /** The `source` value of the entry that won the `contextual` chain. */
  origin: SkillSource;
  /**
   * The provider's registry `id` — ONLY when `origin` is `project-exposed` (the
   * address of `ask({ project })`, M31 #13), taken from the winner's
   * `SkillMetadata.project` set by the `project-exposed` source (M52). Never a
   * path (M31 #16).
   */
  project?: string;
}

/**
 * The highest `compatVersion` this app reads (M37 `2k3yrou1`); a header carrying
 * a higher one is skipped (forward compat), a header without one is never checked.
 */
export const SUPPORTED_SKILL_COMPAT_VERSION = 1;

/**
 * The skip reason for a header whose `compatVersion` exceeds what this app
 * supports, or `null` when the entry is admissible (absent field included).
 * Shared by every source that reads a `SKILL.md` header from disk.
 */
export function compatVersionSkipReason(metadata: Pick<SkillMetadata, 'compatVersion'>): string | null {
  if (metadata.compatVersion === undefined) return null;
  if (metadata.compatVersion <= SUPPORTED_SKILL_COMPAT_VERSION) return null;
  return `compatVersion ${metadata.compatVersion} > supported ${SUPPORTED_SKILL_COMPAT_VERSION}`;
}
// 0.1.87: FS roots re-scan on demand so a style dropped into `.claude/skills` while the
// server runs is visible from the next query — no restart. A short window coalesces the
// burst of registry calls one query makes (PATCH validate, GET list, agent-turn
// has()+resolve()) into a single disk scan. Plugin skills stay pushed in memory — their
// cadence is the loader's, not the scan's.
const DEFAULT_USER_RESCAN_TTL_MS = 500;

/** Options for {@link SkillRegistry.load}. */
export interface SkillRegistryOptions {
  /**
   * Coalescing window for the on-demand re-scan, in ms. `0` disables coalescing
   * (every read re-scans) — used by tests to assert pickup deterministically.
   */
  rescanTtlMs?: number;
}

/** One admitted entry, with the registration it came from and its arrival order. */
interface HeldEntry {
  meta: SkillMetadata;
  reg: SkillSourceRegistration;
  order: number;
}

/** Position of an entry in its scope's chain; Infinity when the source cites no rung there. */
function rankIndex(entry: HeldEntry): number {
  const rung = entry.reg.rank[entry.meta.scope];
  if (rung === undefined) return Number.POSITIVE_INFINITY;
  const i = SKILL_PRECEDENCE[entry.meta.scope].indexOf(rung);
  return i < 0 ? Number.POSITIVE_INFINITY : i;
}

/**
 * The winner among the admitted entries of ONE slug (M37 `aw9kcadc`):
 *   1. a collision across scopes goes to the `contextual` entry;
 *   2. within a scope, the higher rung of that scope's chain wins;
 *   3. a tie on one rung (plugin ↔ plugin) is first-wins by arrival order.
 */
function pickWinner(group: HeldEntry[]): HeldEntry {
  const contextual = group.filter((e) => e.meta.scope === 'contextual');
  const pool = contextual.length > 0 ? contextual : group;
  return [...pool].sort((a, b) => rankIndex(a) - rankIndex(b) || a.order - b.order)[0]!;
}

export class SkillRegistry {
  // Registered sources, in registration order.
  private sources: SkillSourceRegistration[] = [];
  // Every admitted entry of every source — NOT deduplicated (`list()`).
  private entries: HeldEntry[] = [];
  // The winner per slug, by the precedence chain.
  private winners = new Map<string, HeldEntry>();
  // Slugs a source found but could not admit/parse, with a human reason — for
  // `unselectableReason()`. Only for slugs that ended up without a winner.
  private skips = new Map<string, string>();
  // Slugs reported "known, unresolved" by a source, for slugs without a winner.
  private unresolvedBySlug = new Map<string, UnresolvedSkillSlug>();
  // Warnings already emitted — the scan repeats per query, a warning does not.
  private warned = new Set<string>();

  /** The registry's own `plugin` registration (push at `registerPlugin`, M33). */
  private readonly plugin = new PluginSkillSource();

  private rescanTtlMs = DEFAULT_USER_RESCAN_TTL_MS;
  // Epoch (ms) of the last rebuild; `0` forces a rebuild on next read.
  private lastScanAt = 0;
  // The `changeStamp()` of each stamping source, taken right before the last rebuild.
  private lastStamps = new Map<string, string>();

  /**
   * Build a registry with the registry's own sources: one `user` registration per
   * root (project `user-project`, global `user-global` — both admit
   * `writing-style` only, not writable, scanned on demand, read without frontmatter
   * and without `hash`, no manifest limit) and the `plugin` registration (both
   * scopes, not writable, push, read from memory).
   *
   * A missing or unreadable root is treated as empty (no throw); a malformed
   * `SKILL.md` is skipped with a warning; an entry whose `scope` its source does not
   * admit is ignored with a warning.
   */
  static load(roots: SkillRoot[], opts: SkillRegistryOptions = {}): SkillRegistry {
    const registry = new SkillRegistry();
    if (opts.rescanTtlMs !== undefined) registry.rescanTtlMs = opts.rescanTtlMs;
    roots.forEach((root, i) => {
      const rung = root.registration ?? (i === 0 ? 'user-project' : 'user-global');
      // Registration name = identity; a third root (tests only) gets a suffixed name on the global rung.
      const name = root.registration ?? (i < 2 ? rung : `${rung}#${i}`);
      registry.registerSource(new UserRootSkillSource(root.dir, name, rung));
    });
    registry.registerSource(registry.plugin);
    registry.rebuild();
    registry.lastScanAt = Date.now();
    return registry;
  }

  /**
   * Register a source (M37 `zscui1qz`). Other modules (M52: `project-rooted`,
   * `project-exposed`) register theirs here; the registry only names them.
   */
  registerSource(source: SkillSourceRegistration): void {
    if (this.sources.some((s) => s.name === source.name)) {
      throw new Error(`SkillRegistry: a source named "${source.name}" is already registered`);
    }
    for (const scope of source.scopes) {
      const rung = source.rank[scope];
      if (rung === undefined || !SKILL_PRECEDENCE[scope].includes(rung)) {
        throw new Error(
          `SkillRegistry: source "${source.name}" admits scope "${scope}" but cites no rung of its chain`,
        );
      }
    }
    this.sources.push(source);
    this.lastScanAt = 0;
  }

  /**
   * 2.1.121 (M37 `zscui1qz`, `fgehgc8h`) — push host packages into the one `host`
   * registration: the first call registers it, a later one (another module that
   * brings a host package) adds to it, and the next query sees the addition.
   */
  registerHostPackages(packages: readonly HostSkillPackage[]): HostSkillSource {
    const existing = this.sources.find((s) => s.name === 'host');
    if (existing instanceof HostSkillSource) {
      existing.add(packages);
      this.lastScanAt = 0;
      return existing;
    }
    if (existing) throw new Error('SkillRegistry: a source named "host" is registered and is not the host package source');
    const source = new HostSkillSource(packages);
    this.registerSource(source);
    return source;
  }

  /** Drop a registration; its entries leave the registry from the next query. */
  unregisterSource(name: string): void {
    this.sources = this.sources.filter((s) => s.name !== name);
    this.lastScanAt = 0;
  }

  private warnOnce(message: string): void {
    if (this.warned.has(message)) return;
    this.warned.add(message);
    console.warn(message);
  }

  private ensureFresh(): void {
    const now = Date.now();
    // 2.1.9 (M52 "scan on demand"): the window coalesces a burst of reads, but it
    // never hides a change a stamping source reports — a read right after a write
    // through the `skills` root sees the write.
    if (now - this.lastScanAt < this.rescanTtlMs && !this.stampsChanged()) return;
    this.rebuild();
    this.lastScanAt = now;
  }

  private takeStamps(): Map<string, string> {
    const out = new Map<string, string>();
    for (const reg of this.sources) {
      if (reg.changeStamp) out.set(reg.name, reg.changeStamp());
    }
    return out;
  }

  private stampsChanged(): boolean {
    for (const reg of this.sources) {
      if (!reg.changeStamp) continue;
      if (this.lastStamps.get(reg.name) !== reg.changeStamp()) return true;
    }
    return false;
  }

  /**
   * Recompute every view from the sources: admission by each declaration, then one
   * winner per slug by the chain of its scope. A lower entry losing to a higher one
   * is logged with a warning; so is a writing style losing a cross-scope collision.
   */
  private rebuild(): void {
    // Taken BEFORE the scan: a write landing during it changes the stamp again,
    // so the next read re-scans rather than keeping a half-seen state.
    this.lastStamps = this.takeStamps();
    const entries: HeldEntry[] = [];
    const skips = new Map<string, string>();
    const reported = new Map<string, UnresolvedSkillSlug>();
    let order = 0;

    for (const reg of this.sources) {
      const scan = reg.list();
      for (const s of scan.skipped) {
        this.warnOnce(`[skill] ${s.slug} (${reg.name}): ${s.reason}, skipping`);
        if (!skips.has(s.slug)) skips.set(s.slug, s.reason);
      }
      for (const meta of scan.entries) {
        if (!reg.scopes.includes(meta.scope)) {
          const reason = `scope "${meta.scope}" is not admitted by source "${reg.name}" (its declaration admits: ${reg.scopes.join(', ')})`;
          this.warnOnce(`[skill] ${meta.slug}: ${reason}, ignored`);
          if (!skips.has(meta.slug)) skips.set(meta.slug, reason);
          continue;
        }
        entries.push({ meta: { ...meta, source: reg.source }, reg, order: order++ });
      }
      for (const u of reg.unresolved()) if (!reported.has(u.slug)) reported.set(u.slug, u);
    }

    const bySlug = new Map<string, HeldEntry[]>();
    for (const e of entries) {
      const group = bySlug.get(e.meta.slug);
      if (group) group.push(e);
      else bySlug.set(e.meta.slug, [e]);
    }
    const winners = new Map<string, HeldEntry>();
    for (const [slug, group] of bySlug) {
      const winner = pickWinner(group);
      winners.set(slug, winner);
      for (const loser of group) {
        if (loser === winner) continue;
        const why =
          loser.meta.scope !== winner.meta.scope
            ? `a "${winner.meta.scope}" entry wins a collision across scopes`
            : rankIndex(loser) === rankIndex(winner)
              ? `same rung "${winner.reg.rank[winner.meta.scope]}", first registered wins`
              : `"${winner.reg.name}" ranks higher in the "${winner.meta.scope}" chain`;
        this.warnOnce(
          `[skill] ${slug}: ${loser.meta.scope} entry of source "${loser.reg.name}" skipped — ${why} (winner: "${winner.reg.name}")`,
        );
      }
    }
    for (const slug of winners.keys()) {
      skips.delete(slug);
      reported.delete(slug);
    }

    this.entries = entries;
    this.winners = winners;
    this.skips = skips;
    this.unresolvedBySlug = reported;
  }

  /**
   * M15/M37: push a plugin-contributed skill of either scope into the `plugin`
   * source. First push wins per slug — a later push for the same slug is ignored
   * here, and the CALLER (the loader) warns, because only it knows which two
   * plugins collided. Loading is the caller's trust decision — untrusted
   * project-local plugins are never pushed here.
   */
  addPluginSkill(
    c: PluginSkillContribution,
    /**
     * 2.1.88 — the `ContextType` set of the Host API version the contributing
     * package declared, carried explicitly from loader admission by
     * `fanPluginSkills` (`ScopedPluginSkill`); the scope of an entry that omits
     * `contextTypes`. Only a push with no package behind it (a direct push, the
     * `addPluginStyle` sugar) omits it and is held to the running version's set.
     */
    declaredContextTypes: readonly string[] = HOST_API_CONTEXT_TYPES,
    /**
     * 2.2.26 (M13 `m13plset`, M15 `fviol01i`) — whether the contributing plugin is
     * ACTIVE in this project. A writing style of a plugin that is only in the
     * OFFER (pool − the plugin blacklist, rejected by the type's activation filter)
     * is held for the selectable catalogue (`listSelectable`) but is no turn's
     * style: `SkillResolver.resolveWritingStyle` skips it. Default `true` — a push
     * with no project host behind it.
     */
    active = true,
  ): void {
    if (this.plugin.push(c, declaredContextTypes, active)) this.lastScanAt = 0;
  }

  /** M15 sugar: a `WritingStyleContribution` is a `PluginSkillContribution` with `scope: 'writing-style'`. */
  addPluginStyle(c: WritingStyleContribution): void {
    this.addPluginSkill({ ...c, scope: 'writing-style' });
  }

  /**
   * M33 → M37: a slug of an envelope that did not load — a package skipped by the
   * loader's gate after its manifest was read, or a single entry the loader's
   * contribution check rejected. The `plugin` source reports it "known, unresolved"
   * with the reason `envelope-not-loaded`, unless some source delivers the slug.
   */
  addUnloadedPluginSkill(slug: string, detail?: string): void {
    if (this.plugin.noteUnloaded(slug, detail)) this.lastScanAt = 0;
  }

  /** True when this slug was pushed by a plugin (used by the loader's collision warning). */
  hasPluginSkill(slug: string): boolean {
    return this.plugin.has(slug);
  }

  /**
   * 2.2.26 (M13 `m13plset`, M15 `fviol01i`) — true when the slug's precedence
   * winner is a plugin entry whose plugin is NOT active in this project (held
   * from the offer for the catalogue only). Such a style is selectable, but it
   * is the style of no turn until the project's active set holds its plugin.
   */
  isInactivePluginEntry(slug: string): boolean {
    this.ensureFresh();
    const winner = this.winners.get(slug);
    return winner !== undefined && winner.reg === this.plugin && this.plugin.isInactive(slug);
  }

  /**
   * Every admitted entry of every source — NOT deduplicated: one slug present in two
   * sources appears twice, differing in `source`. A consumer filtering this must
   * reduce to unique slugs before `resolve()`.
   */
  list(): SkillMetadata[] {
    this.ensureFresh();
    return this.entries.map((e) => e.meta);
  }

  /**
   * Only `scope === 'writing-style'`, deduplicated per slug by precedence: the slugs
   * whose winner is a writing style. A slug lost to a `contextual` entry across
   * scopes is not selectable. Sole source for the M15 surfaces and M01 validation.
   */
  listSelectable(): SkillMetadata[] {
    this.ensureFresh();
    return Array.from(this.winners.values())
      .filter((w) => w.meta.scope === 'writing-style')
      .sort((a, b) => a.order - b.order)
      .map((w) => w.meta);
  }

  has(slug: string): boolean {
    this.ensureFresh();
    return this.winners.has(slug);
  }

  isSelectable(slug: string): boolean {
    this.ensureFresh();
    return this.winners.get(slug)?.meta.scope === 'writing-style';
  }

  /**
   * M37 `vsa4f54s` — `null` when a source delivers the slug; otherwise the reason it
   * is unresolved: the reason a source reported, or `outside-registry`.
   */
  unresolvedReason(slug: string): SkillUnresolved | null {
    this.ensureFresh();
    if (this.winners.has(slug)) return null;
    const reported = this.unresolvedBySlug.get(slug);
    if (reported) {
      return {
        slug,
        reason: reported.reason,
        ...(reported.detail ? { detail: reported.detail } : {}),
        ...(reported.target ? { target: reported.target } : {}),
      };
    }
    return { slug, reason: 'outside-registry' };
  }

  /**
   * Explain why `slug` can't be selected as the writing style, for boot/PATCH
   * validation messages. Returns a fragment meant to follow `writingStyle "<slug>" `.
   */
  unselectableReason(slug: string): string {
    this.ensureFresh();
    const unresolved = this.unresolvedReason(slug);
    if (unresolved?.reason === 'envelope-not-loaded') {
      return `is contributed by a plugin package that did not load${unresolved.detail ? ` (${unresolved.detail})` : ''} — fix or reinstall the package, or pick another style`;
    }
    if (unresolved?.reason === 'provider-unreachable') {
      return `comes from an attached skill project whose provider is unreachable${unresolved.detail ? ` (${unresolved.detail})` : ''} — it is treated as absent until the provider resolves again`;
    }
    if (unresolved?.reason === 'project-not-connected') {
      const available = this.listSelectable().map((s) => s.slug).join(', ') || '(none)';
      return `is the skill of project ${unresolved.target ?? '(unknown)'}, which this project is not connected to — connect it on the #skills card of this project's settings. Available: ${available}`;
    }
    const skip = this.skips.get(slug);
    if (skip !== undefined) return `was found on disk but skipped: ${skip}`;
    const available = this.listSelectable().map((s) => s.slug).join(', ') || '(none)';
    return `not a selectable writing-style skill. Available: ${available}`;
  }

  /**
   * The manifest limit declared by the source of the slug's winner, or `undefined`
   * when that source declares none (M37 `zscui1qz`, `7pj9yx9k`). Read by
   * `load_skill_file` to cut `files`; the registry itself cuts nothing.
   */
  manifestLimitOf(slug: string): number | undefined {
    this.ensureFresh();
    return this.winners.get(slug)?.reg.manifestLimit;
  }

  /**
   * M37 `7pj9yx9k` — the invalid package lying under `slug`, served ONLY when no
   * source resolves the slug (a resolvable slug serves the chain's winner, never a
   * shadowed invalid file). The first registered source that has one answers.
   */
  resolveInvalid(slug: string): InvalidSkillRead | undefined {
    this.ensureFresh();
    if (this.winners.has(slug)) return undefined;
    for (const reg of this.sources) {
      const invalid = reg.readInvalid?.(slug);
      if (invalid) return { ...invalid, source: reg.source };
    }
    return undefined;
  }

  /** The metadata of the slug's precedence winner (no read), or `undefined` when no source resolves it. */
  winnerOf(slug: string): SkillMetadata | undefined {
    this.ensureFresh();
    return this.winners.get(slug)?.meta;
  }

  /**
   * Lazy read of the precedence WINNER through its source's file read. Throws if
   * `!has(slug)`, and for a winner whose source reads asynchronously — that one is
   * read with {@link resolveLive}.
   */
  resolve(slug: string): ResolvedSkill {
    this.ensureFresh();
    const winner = this.winners.get(slug);
    if (!winner) throw new Error(`SkillRegistry.resolve: unknown slug "${slug}"`);
    const read = winner.reg.read(winner.meta);
    if (read instanceof Promise) {
      // Swallow the rejection of the promise nobody awaits; the caller is told to use resolveLive.
      read.catch(() => {});
      throw new Error(`SkillRegistry.resolve: "${slug}" is read live by source "${winner.reg.name}" — use resolveLive()`);
    }
    return toResolved(winner.meta, read);
  }

  /**
   * The same read for every source, synchronous or not — what the channels of
   * `load_skill_file` call. A `project-exposed` winner is read in its provider's
   * context at this moment: the content is live, the listing is not.
   */
  async resolveLive(slug: string): Promise<ResolvedSkill> {
    this.ensureFresh();
    const winner = this.winners.get(slug);
    if (!winner) throw new Error(`SkillRegistry.resolve: unknown slug "${slug}"`);
    return toResolved(winner.meta, await winner.reg.read(winner.meta));
  }
}

function toResolved(metadata: SkillMetadata, read: SkillFileRead): ResolvedSkill {
  return {
    metadata,
    content: read.content,
    files: read.files,
    ...(read.hash !== undefined ? { hash: read.hash } : {}),
  };
}

/**
 * The `user` source, one registration per `.claude/skills` root: admits
 * `writing-style` only, not writable, scanned on demand, read = body without
 * frontmatter, no `hash`, no manifest limit.
 */
class UserRootSkillSource implements SkillSourceRegistration {
  readonly source = 'user' as const;
  readonly scopes = ['writing-style'] as const;
  readonly rank: Readonly<Partial<Record<SkillScope, SkillRung>>>;
  readonly writable = false;
  readonly scan = 'on-demand' as const;

  constructor(
    private readonly dir: string,
    readonly name: string,
    rung: 'user-project' | 'user-global',
  ) {
    this.rank = { 'writing-style': rung };
  }

  list(): SkillSourceScan {
    return scanRoot(this.dir);
  }

  read(metadata: SkillMetadata): SkillFileRead {
    const raw = fs.readFileSync(path.join(metadata.path, 'SKILL.md'), 'utf8');
    const { content } = matter(raw);
    return { content: content.trimStart(), files: loadSkillFiles(metadata.path) };
  }

  unresolved(): UnresolvedSkillSlug[] {
    return [];
  }
}

/**
 * The `plugin` source: both scopes, not writable, push at `registerPlugin` (M33),
 * read from memory (body without frontmatter, no `hash`, no manifest limit).
 * Reports `envelope-not-loaded` for the slugs of envelopes that did not load.
 */
class PluginSkillSource implements SkillSourceRegistration {
  readonly name = 'plugin';
  readonly source = 'plugin' as const;
  readonly scopes = ['writing-style', 'contextual'] as const;
  readonly rank = { 'writing-style': 'plugin', contextual: 'plugin' } as const;
  readonly writable = false;
  readonly scan = 'push' as const;

  private meta = new Map<string, SkillMetadata>();
  private bodies = new Map<string, SkillFileRead>();
  private unloaded = new Map<string, UnresolvedSkillSlug>();
  // 2.2.26: slugs whose contributing plugin is in the offer but not active.
  private inactive = new Set<string>();

  has(slug: string): boolean {
    return this.meta.has(slug);
  }

  isInactive(slug: string): boolean {
    return this.inactive.has(slug);
  }

  /**
   * First push wins; returns whether the push was taken.
   *
   * No `compatVersion` check here, deliberately (M37 `r23brl2y`): "compatVersion
   * above supported → skip" belongs to the sources reading a `SKILL.md` header from disk (`user`,
   * `project-rooted`). A contribution arrives with its package, whose compatibility
   * with the host the loader's `hostApiVersion` gate already decided.
   */
  push(c: PluginSkillContribution, declaredContextTypes: readonly string[], active = true): boolean {
    if (this.meta.has(c.slug)) return false;
    if (!active) this.inactive.add(c.slug);
    this.meta.set(c.slug, {
      slug: c.slug,
      title: c.title,
      description: c.description,
      ...(c.compatVersion !== undefined ? { compatVersion: c.compatVersion } : {}),
      language: c.language,
      scope: c.scope,
      source: 'plugin',
      // 2.1.88 (M13 `irsmg4jn`) — an omitted `contextTypes` is the context-type
      // set of the Host API version the package declared, frozen there; a value
      // of it the project has no turn for simply never matches in the resolver.
      // There is no "absent = every type" reading for this source.
      contextTypes: [...(c.contextTypes ?? declaredContextTypes)],
      path: '',
    });
    // A contributed file is text by construction: it is a string in a JS module.
    this.bodies.set(c.slug, { content: c.content.trimStart(), files: toPackageFiles(c.files ?? {}) });
    return true;
  }

  noteUnloaded(slug: string, detail?: string): boolean {
    if (this.unloaded.has(slug)) return false;
    this.unloaded.set(slug, { slug, reason: 'envelope-not-loaded', ...(detail ? { detail } : {}) });
    return true;
  }

  list(): SkillSourceScan {
    return { entries: Array.from(this.meta.values()), skipped: [] };
  }

  read(metadata: SkillMetadata): SkillFileRead {
    const body = this.bodies.get(metadata.slug);
    if (!body) throw new Error(`SkillRegistry.resolve: plugin skill "${metadata.slug}" has no body`);
    return body;
  }

  unresolved(): UnresolvedSkillSlug[] {
    return Array.from(this.unloaded.values()).filter((u) => !this.meta.has(u.slug));
  }
}

/** One package of the host's own (M37 `fgehgc8h`, carrier "Paczka hosta"): literals in the host's code. */
export interface HostSkillPackage {
  slug: string;
  title: string;
  description: string;
  /** Optional package-format contract version (M37 `2k3yrou1`); absent = compatible always. */
  compatVersion?: number;
  language: 'en' | 'pl';
  /** `contextTypes` from the declaration in code. */
  contextTypes: readonly string[];
  /** `SKILL.md` body, without frontmatter. */
  content: string;
  /** Subfiles, POSIX-relative to the package (e.g. `modes/builder.md`). */
  files: Readonly<Record<string, string>>;
}

/**
 * 2.1.103 (M37 `zscui1qz`, `fgehgc8h`, `ddj327uy`) — the `host` registration
 * (`source: "host"`), brought — together with its entries — by the modules of
 * the processes the skills serve (2.1.122: M21 for `brief-authoring`; M65 no
 * longer declares it and has no host package): admits `contextual` only, not
 * writable, scan push at process start (the packages are handed to the
 * constructor and never change), file read from memory — body without
 * frontmatter, no `hash`, no manifest limit. `contextTypes` comes from the
 * declaration in code, never from a frontmatter.
 */
export class HostSkillSource implements SkillSourceRegistration {
  readonly name = 'host';
  readonly source = 'host' as const;
  readonly scopes = ['contextual'] as const;
  readonly rank = { contextual: 'host' } as const;
  readonly writable = false;
  readonly scan = 'push' as const;

  private readonly meta: SkillMetadata[];
  private readonly bodies = new Map<string, SkillFileRead>();

  constructor(packages: readonly HostSkillPackage[]) {
    this.meta = [];
    this.add(packages);
  }

  /**
   * 2.1.121 (M37 `fgehgc8h`) — one `host` registration serves every module that
   * brings a host package (today M21 `brief-authoring`):
   * a later module adds its packages here instead of registering a second
   * source of the same name. A slug already held is refused.
   */
  add(packages: readonly HostSkillPackage[]): void {
    for (const p of packages) {
      if (this.bodies.has(p.slug)) throw new Error(`HostSkillSource: host package "${p.slug}" is already registered`);
      this.meta.push({
        slug: p.slug,
        title: p.title,
        description: p.description,
        ...(p.compatVersion !== undefined ? { compatVersion: p.compatVersion } : {}),
        language: p.language,
        scope: 'contextual' as const,
        source: 'host' as const,
        contextTypes: [...p.contextTypes],
        path: '',
      });
      this.bodies.set(p.slug, { content: p.content.trimStart(), files: toPackageFiles({ ...p.files }) });
    }
  }

  list(): SkillSourceScan {
    return { entries: this.meta.map((m) => ({ ...m, contextTypes: [...(m.contextTypes ?? [])] })), skipped: [] };
  }

  read(metadata: SkillMetadata): SkillFileRead {
    const body = this.bodies.get(metadata.slug);
    if (!body) throw new Error(`SkillRegistry.resolve: host skill "${metadata.slug}" has no body`);
    return body;
  }

  unresolved(): UnresolvedSkillSlug[] {
    return [];
  }
}

/**
 * 2.1.121 (M37 `m37attach`) — which source of the `Wiążący skill` column the
 * turn's binding skill came from: `writing-style` = the project's active writing
 * style (`styl pisania projektu`), `host-skill` = an entry of the host package
 * (`skill hosta <slug>`). It only says which module contributes the block's
 * scope sentence; the block itself is one for every source.
 */
export type BindingSkillSource = 'writing-style' | 'host-skill';

/** The turn's binding skill: slug and title only — the decision to use it is already made. */
export interface BindingSkill {
  slug: string;
  title: string;
  source: BindingSkillSource;
}

/**
 * What `resolveForContext` hands a turn: the listing that becomes
 * `<available_skills>`, and the at-most-one binding skill that becomes
 * `<binding_skill>`. Separate fields: "what may I open" versus "what is
 * BINDING here". The binding skill is never a row of the listing of the same turn.
 */
export interface ContextSkills {
  listing: SkillListingEntry[];
  /** 2.1.121: the source is chosen by the row's `Wiążący skill` column (M44 `3f5ej79s`). */
  bindingSkill: BindingSkill | null;
}

/** Where the resolver reads a value's `Wiążący skill` declaration. Default: the code map of the context-type registry. */
export type BindingSkillDeclOf = (contextType: ChatContextType) => ContextTypeBindingSkill | undefined;

const registryBindingSkillDecl: BindingSkillDeclOf = (contextType) =>
  (CONTEXT_TYPE_REGISTRY as Partial<Record<string, { bindingSkill?: ContextTypeBindingSkill }>>)[contextType]?.bindingSkill;

export class SkillResolver {
  /** The values of the project's context-type registry, in registry order. */
  readonly contextTypes: readonly ChatContextType[];

  constructor(
    private readonly registry: SkillRegistry,
    private readonly cwd: string,
    /**
     * 2.1.88 (M37 `d015saim`) — the project registry (`contextTypesFor(capabilities)`):
     * the only legal values of `list_skills(contextType)`. Absent (rigs) = every row
     * of the code map.
     */
    contextTypes?: readonly ChatContextType[],
    /**
     * 2.1.121 (M37 `m37attach`) — the `Wiążący skill` declaration of a value.
     * Absent = the row of the code map; rigs pass their own to exercise a source
     * no row declares yet.
     */
    private readonly bindingSkillDeclOf: BindingSkillDeclOf = registryBindingSkillDecl,
  ) {
    this.contextTypes = contextTypes ? [...contextTypes] : CONTEXT_TYPE_ROWS.map((row) => row.value);
  }

  /**
   * The active writing style's METADATA, or `null`. Resolved per query —
   * `readConfig` reads `.claude4spec/config.json` from disk each call. `null` when
   * no style is active, or the slug is not a selectable style (start-up
   * validation stops a project on the latter; this is the defensive path).
   */
  resolveWritingStyle(slugOverride?: string | null): SkillMetadata | null {
    const slug = slugOverride !== undefined ? slugOverride : readConfig(this.cwd).writingStyle;
    if (slug === null) return null;
    if (!this.registry.has(slug)) {
      console.warn(`[skill] config.writingStyle="${slug}" not in registry, skipping`);
      return null;
    }
    const meta = this.registry.listSelectable().find((m) => m.slug === slug);
    if (!meta) {
      console.warn(`[skill] config.writingStyle="${slug}" resolves to a contextual skill, skipping`);
      return null;
    }
    // 2.2.26 (M13 `m13plset`, M15 `fviol01i`): the style in force comes only from
    // ACTIVE plugins — a style held from the offer is selectable, never a turn's.
    if (this.registry.isInactivePluginEntry(slug)) {
      console.warn(`[skill] writingStyle="${slug}" belongs to a plugin not active in this project, skipping`);
      return null;
    }
    return meta;
  }

  /**
   * M37 `m37attach`: per-context-type resolution, called once per agent turn.
   *
   *   1. Fan-out of `contextual` skills — the listing. From `list()` take the
   *      `scope: 'contextual'` entries (only sources admitting `contextual` can
   *      hold one), keep those whose `contextTypes` covers this type (a
   *      `plugin` entry always carries one — 2.1.88; omitted on another source =
   *      every type), reduce to unique slugs, and give each slug ONE row taken from
   *      the winner of the `contextual` chain — `origin` included.
   *   2. The turn's binding skill — the forced slot, outside the listing
   *      (2.1.121). The row's `Wiążący skill` column names the source:
   *      `writing-style` → the active style when `config.writingStyle` is set and
   *      the registry has it; `host-skill <slug>` → the host package's entry of
   *      that slug; anything else → `null`. The skill named here is removed from
   *      the listing of step 1.
   *
   * Metadata only: nothing here calls `registry.resolve()`; the body is served by
   * `load_skill_file` against the live registry. The filter narrows DISCOVERY,
   * not ACCESS.
   *
   * `opts.writingStyle` pins the style a THREAD settled on its first turn;
   * `undefined` = current config.
   */
  resolveForContext(contextType: ChatContextType, opts: { writingStyle?: string | null } = {}): ContextSkills {
    const bindingSkill = this.resolveBindingSkill(contextType, opts.writingStyle);
    return { listing: this.resolveListing(contextType, bindingSkill?.slug), bindingSkill };
  }

  /**
   * The same listing with NO context type: the whole registry — every
   * `contextual` entry, whatever its reach, because access is not gated by context.
   * No value, so no row and no binding skill.
   */
  resolveAll(): ContextSkills {
    return { listing: this.resolveListing(undefined, undefined), bindingSkill: null };
  }

  /**
   * 2.1.121 (M37 `m37attach`, `hobladq2`) — the turn's binding skill: the source
   * the value's `Wiążący skill` column names, when that source resolves; `null`
   * otherwise (`—`, no active style, a host entry the registry does not hold).
   */
  resolveBindingSkill(contextType: ChatContextType, writingStyle?: string | null): BindingSkill | null {
    const decl = this.bindingSkillDeclOf(contextType);
    if (!decl) return null;
    switch (decl.kind) {
      case 'writing-style': {
        const style = this.resolveWritingStyle(writingStyle);
        return style ? { slug: style.slug, title: style.title, source: 'writing-style' } : null;
      }
      case 'host-skill': {
        const entry = this.registry.list().find((m) => m.slug === decl.slug && m.source === 'host');
        if (!entry) {
          console.warn(`[skill] binding host skill "${decl.slug}" of context type "${contextType}" not in registry, skipping`);
          return null;
        }
        return { slug: entry.slug, title: entry.title, source: 'host-skill' };
      }
      default:
        return null;
    }
  }

  /** The fan-out listing; `bindingSlug` — the turn's binding skill — is left out of it. */
  private resolveListing(contextType: ChatContextType | undefined, bindingSlug: string | undefined): SkillListingEntry[] {
    const all = this.registry.list();
    const listing: SkillListingEntry[] = [];

    for (const meta of distinctBySlug(
      all.filter(
        (s) =>
          s.scope === 'contextual' &&
          (contextType === undefined || s.contextTypes === undefined || s.contextTypes.includes(contextType)),
      ),
    )) {
      if (meta.slug === bindingSlug) continue;
      const winner = winnerOf(all, meta.slug) ?? meta;
      listing.push({
        slug: winner.slug,
        description: winner.description,
        origin: winner.source,
        // M37 `ixkjxpua`: the provider's id, only beside origin `project-exposed`.
        ...(winner.source === 'project-exposed' && winner.project ? { project: winner.project } : {}),
      });
    }

    return dedupeBySlug(listing);
  }
}

/** The `contextual` chain winner among `list()` entries of one slug. */
function winnerOf(all: SkillMetadata[], slug: string): SkillMetadata | undefined {
  const candidates = all.filter((m) => m.slug === slug && m.scope === 'contextual');
  const chain = SKILL_PRECEDENCE.contextual;
  const at = (m: SkillMetadata): number => {
    const i = chain.indexOf(m.source as SkillRung);
    return i < 0 ? Number.POSITIVE_INFINITY : i;
  };
  // Stable sort: equal rungs keep `list()` order (first registered / first pushed wins).
  return [...candidates].sort((a, b) => at(a) - at(b))[0];
}

/** First entry per slug, order preserved. Applied to registry metadata before resolution. */
export function distinctBySlug(skills: SkillMetadata[]): SkillMetadata[] {
  const seen = new Set<string>();
  return skills.filter((s) => (seen.has(s.slug) ? false : (seen.add(s.slug), true)));
}

/** First entry per slug, order preserved — two rows addressing one document would ask the model to choose between a skill and itself. */
export function dedupeBySlug(skills: SkillListingEntry[]): SkillListingEntry[] {
  const seen = new Set<string>();
  return skills.filter((s) => (seen.has(s.slug) ? false : (seen.add(s.slug), true)));
}

/**
 * The two `user` roots, highest precedence first: project `<cwd>/.claude/skills`
 * (`user-project`) > global `~/.claude/skills` (`user-global`). They admit
 * `scope: 'writing-style'` and nothing else.
 */
export function findSkillsRoots(cwd: string): SkillRoot[] {
  return [
    { dir: path.join(cwd, '.claude', 'skills'), source: 'user', registration: 'user-project' },
    { dir: path.join(os.homedir(), '.claude', 'skills'), source: 'user', registration: 'user-global' },
  ];
}

/**
 * Scan one `.claude/skills` root. A missing or unreadable root is an empty root (no
 * throw); a malformed `SKILL.md`, a missing one or a `compatVersion` above the
 * supported one is reported in `skipped` (an absent `compatVersion` is not checked). Admission by `scope` is the REGISTRY's job, by the
 * source's declaration — not the scanner's.
 */
function scanRoot(dir: string): SkillSourceScan {
  const out: SkillSourceScan = { entries: [], skipped: [] };
  let dirents: fs.Dirent[];
  try {
    if (!fs.existsSync(dir)) return out;
    dirents = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    console.warn(`[skill] root "${dir}" unreadable: ${(err as Error).message}, treating as empty`);
    return out;
  }
  for (const entry of dirents) {
    // A symlink whose target is a directory counts as a directory (a broken link is skipped).
    const isDir =
      entry.isDirectory() ||
      (entry.isSymbolicLink() &&
        (() => {
          try {
            return fs.statSync(path.join(dir, entry.name)).isDirectory();
          } catch {
            return false;
          }
        })());
    if (!isDir) continue;
    const slug = entry.name;
    const skillDir = path.join(dir, slug);
    const skillFile = path.join(skillDir, 'SKILL.md');
    if (!fs.existsSync(skillFile)) {
      out.skipped.push({ slug, reason: 'missing SKILL.md' });
      continue;
    }
    try {
      const raw = fs.readFileSync(skillFile, 'utf8');
      const { data } = matter(raw);
      const metadata = parseFrontmatter(slug, skillDir, 'user', data);
      const compatSkip = compatVersionSkipReason(metadata);
      if (compatSkip !== null) {
        out.skipped.push({ slug, reason: compatSkip });
        continue;
      }
      out.entries.push(metadata);
    } catch (err) {
      out.skipped.push({ slug, reason: (err as Error).message });
    }
  }
  return out;
}

/**
 * The skill-registry header contract (M37 `2k3yrou1`) checked on a parsed
 * frontmatter: throws with the broken field named. Shared by every source that
 * reads `SKILL.md` from disk. `contextTypes` is NOT read here — only a source
 * that admits `contextual` and takes its reach from the frontmatter reads it.
 */
export function parseSkillFrontmatter(
  slug: string,
  skillPath: string,
  source: SkillSource,
  data: Record<string, unknown>,
): SkillMetadata {
  return parseFrontmatter(slug, skillPath, source, data);
}

function parseFrontmatter(slug: string, skillPath: string, source: SkillSource, data: Record<string, unknown>): SkillMetadata {
  const title = data.title;
  const description = data.description;
  // 2.1.127 (M37 `2k3yrou1`) — `compatVersion` is optional; a stray `version`
  // from the former contract is an unknown key and is ignored like any other.
  const compatVersion = data.compatVersion;
  const language = data.language;
  const scopeRaw = data.scope ?? 'writing-style';
  if (typeof title !== 'string' || title.length === 0) throw new Error("frontmatter 'title' must be a non-empty string");
  if (typeof description !== 'string' || description.trim().length === 0) throw new Error("frontmatter 'description' must be a non-empty string");
  if (
    compatVersion !== undefined &&
    (typeof compatVersion !== 'number' || !Number.isInteger(compatVersion) || compatVersion < 1)
  ) {
    throw new Error("frontmatter 'compatVersion' must be a positive integer when present");
  }
  if (language !== 'en' && language !== 'pl') throw new Error("frontmatter 'language' must be 'en' or 'pl'");
  if (scopeRaw !== 'writing-style' && scopeRaw !== 'contextual') throw new Error("frontmatter 'scope' must be 'writing-style' or 'contextual'");
  // An unknown frontmatter key (e.g. the retired `injection`) is ignored: it must
  // not throw and must not cause the skill to be skipped.
  return {
    slug,
    title,
    description,
    ...(compatVersion !== undefined ? { compatVersion: compatVersion as number } : {}),
    language,
    scope: scopeRaw,
    source,
    path: skillPath,
  };
}

/**
 * Every file in the skill package except the root `SKILL.md` (whose body travels
 * as `content` and whose frontmatter is metadata).
 *
 * 0.2.19 dropped the `['templates','examples','workflows']` whitelist. It was a
 * closed set standing in for an open one: a style is free to keep its material
 * wherever it likes, and the host has no way to know which directory names it
 * chose. The whitelist meant a file the author put in `reference/` reached the
 * model as nothing at all — silently, with the skill still loading — which is
 * exactly the failure mode that matters now that `workflows/*.md` carries all
 * genre methodology.
 *
 * Open, but not unbounded: the walk skips dot-directories and `node_modules`,
 * and drops any file over `MAX_SKILL_FILE_BYTES`. Those are not skill material —
 * they are a checked-out `.git`, an installed dependency tree or a data file
 * parked next to the prose — and every one of them would otherwise be read and
 * inlined into the prompt on EVERY turn, since `resolve()` runs per turn.
 */
const MAX_SKILL_FILE_BYTES = 256 * 1024;
const SKIPPED_DIRS = new Set(['node_modules']);
export function loadSkillFiles(skillDir: string): Record<string, SkillPackageFile> {
  const out: Record<string, SkillPackageFile> = {};
  if (!fs.existsSync(skillDir)) return out;
  walkDir(skillDir, '', out);
  delete out['SKILL.md'];
  return out;
}

/** The in-memory record for one package file. Kept next to the loader so the plugin
 *  path (`addPluginSkill`) and the disk path cannot disagree about the shape. */
export function toPackageFiles(files: Record<string, string>): Record<string, SkillPackageFile> {
  const out: Record<string, SkillPackageFile> = {};
  for (const [rel, content] of Object.entries(files)) {
    out[rel] = {
      path: rel,
      bytes: Buffer.byteLength(content, 'utf8'),
      lines: countLines(content),
      isText: true,
      content,
    };
  }
  return out;
}

/** Lines as a reader counts them: a trailing newline does not open a further line. */
function countLines(content: string): number {
  if (content === '') return 0;
  const n = content.split('\n').length;
  return content.endsWith('\n') ? n - 1 : n;
}

function walkDir(absDir: string, relPrefix: string, out: Record<string, SkillPackageFile>): void {
  const entries = fs.readdirSync(absDir, { withFileTypes: true });
  for (const entry of entries) {
    const absChild = path.join(absDir, entry.name);
    const relChild = relPrefix === '' ? entry.name : `${relPrefix}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || SKIPPED_DIRS.has(entry.name)) continue;
      walkDir(absChild, relChild, out);
      continue;
    }
    if (!entry.isFile()) continue;
    if (fs.statSync(absChild).size > MAX_SKILL_FILE_BYTES) {
      console.warn(`[skill] ${relChild}: larger than ${MAX_SKILL_FILE_BYTES} bytes, skipping`);
      continue;
    }
    const buf = fs.readFileSync(absChild);
    /**
     * 0.2.36: a binary file is RECORDED, not dropped.
     *
     * It used to vanish with a console warn, which made "this skill has no
     * `diagram.png`" and "this channel will not serve you `diagram.png`" the same
     * observation from the model's side. Now it appears in the manifest with
     * `isText: false` and a `load_skill_file` against it refuses with `NOT_TEXT` —
     * a refusal the model could see coming. The content is never read into memory
     * for these: nothing serves it.
     */
    if (!isUtf8Text(buf)) {
      out[relChild] = { path: relChild, bytes: buf.byteLength, lines: 0, isText: false, content: '' };
      continue;
    }
    const content = buf.toString('utf8');
    out[relChild] = {
      path: relChild,
      bytes: buf.byteLength,
      lines: countLines(content),
      isText: true,
      content,
    };
  }
}

function isUtf8Text(buf: Buffer): boolean {
  // Reject NUL bytes (typical binary signature). Then attempt strict UTF-8 decode.
  for (const byte of buf) if (byte === 0) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return true;
  } catch {
    return false;
  }
}
