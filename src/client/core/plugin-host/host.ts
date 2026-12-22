/**
 * Client-side PluginHost — singleton holding registered FrontendModule
 * manifests + activation state seeded from GET /api/_meta/entities.
 *
 * Phase 0: applyActivation has no effect because legacy callers still iterate
 * the old entity registry directly. Phase 1 wires the diagnostic endpoint;
 * Phase 4+ migrates consumers to ask the host.
 */

import type { ClientPluginHost, FrontendModule } from './types.js';
import { checkSlotShapes } from './slot-rules.js';
import type { PluginPartition } from '../../../shared/plugin-host/types.js';

/**
 * Categorisation for broken chip rendering (M13 Phase 5):
 *   - 'active'           — host.getEntity(type) succeeded; entity may still be missing.
 *   - 'inactive-plugin'  — type registered but its plugin is not active in the project.
 *   - 'unknown-type'     — type never registered (typo, removed plugin, ...).
 */
export type ChipBrokenCategory = 'inactive-plugin' | 'unknown-type';

/**
 * M34/L11: validate a module's slot SHAPES at registration time — catches a
 * missing/mistyped slot (e.g. a plugin author's typo) before it fails deep
 * inside a render pass with a confusing stack.
 *
 * 0.2.16 — the rules themselves live in `slot-rules.ts`, shared with the
 * runtime plugin loader's softer door. What differs here is only the RESPONSE:
 * a module that reaches this function was imported by the host itself, so a
 * malformed one is a build error, not a third party's problem to be warned
 * about.
 */
function assertSlotShapes(module: FrontendModule): void {
  const problem = checkSlotShapes(module);
  if (problem) {
    throw new Error(`client plugin-host: module '${module.type}' — ${problem}`);
  }
}

/*
 * 2.1.20 — no smoke test here. Registration registers and mounts nothing; the
 * behavioural smoke test of the render slots runs in the browser at the
 * `mountFrontend` step (`runtime/validate-slots.ts`), where a chip that throws is
 * swapped for the host's `rejected-slot` broken chip and the module STAYS
 * mounted. A throwing smoke test here used to fail the plugin's own
 * `registerFrontendModule` call — and with it the whole module (routes, sidebar
 * tab, editor extensions) — for a defect confined to one slot.
 */

class ClientPluginHostImpl implements ClientPluginHost {
  private modules = new Map<string, FrontendModule>();
  private activeTypes: Set<string> | null = null; // null = all active
  private listeners = new Set<() => void>();
  private version = 0;

  registerFrontendModule(module: FrontendModule): void {
    if (!module.type) {
      throw new Error('client plugin-host: module.type is required');
    }
    assertSlotShapes(module);
    this.modules.set(module.type, module);
    this.notify();
  }

  applyActivation(state: PluginPartition | null): void {
    if (state == null) {
      this.activeTypes = null;
      this.notify();
      return;
    }
    // 2.2.26 (M13 `5brtfqmb`): the types active in the project — those an
    // active plugin contributed.
    this.activeTypes = new Set(state.types.active);
    this.notify();
  }

  onRegistryChanged(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * The registry's change counter, owned HERE rather than by the subscriber.
   *
   * A counter a listener increments only moves while something is subscribed,
   * and `useSyncExternalStore` reads the snapshot once during render and again
   * right after it subscribes, specifically to catch a change that landed in
   * between. With a listener-owned counter that second read cannot see the
   * registration that happened in the gap — which is the exact window the cold
   * load loses. Bumping in `notify()` makes the change visible whether or not
   * anyone was listening when it happened.
   */
  registryVersion(): number {
    return this.version;
  }

  /**
   * A listener that throws must not stop the others, and must not fail the
   * REGISTRATION that triggered it — a broken chip subscriber taking down the
   * plugin that registered would turn a rendering bug into a missing type.
   */
  private notify(): void {
    this.version += 1;
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (err) {
        console.error('client plugin-host: registry listener threw', err);
      }
    }
  }

  listAvailable(): FrontendModule[] {
    // 2.1.26 — no ordering field on the identity: listed by `type`. The ELEMENTS
    // order is the team's layout over the default `sidebarTab.order`
    // (`elements-menu.ts`).
    return Array.from(this.modules.values()).sort((a, b) => a.type.localeCompare(b.type));
  }

  listEntities(): FrontendModule[] {
    return this.listAvailable().filter((m) => this.isActive(m.type));
  }

  getEntity(type: string): FrontendModule | null {
    if (!this.isActive(type)) return null;
    return this.modules.get(type) ?? null;
  }

  getAvailable(type: string): FrontendModule | null {
    return this.modules.get(type) ?? null;
  }

  isActive(type: string): boolean {
    if (!this.modules.has(type)) return false;
    if (this.activeTypes == null) return true;
    return this.activeTypes.has(type);
  }
}

export const clientPluginHost: ClientPluginHost = new ClientPluginHostImpl();

/**
 * Free-function form of `clientPluginHost.registerFrontendModule`, re-exported
 * through `@c4s/plugin-runtime` so a runtime plugin can hand its frontend slots
 * to the host without reaching into the singleton directly.
 *
 * 2.1.20 — this call, made by the plugin's own entry when the host imports it
 * from the frontend manifest, is the ONLY way a plugin's frontend enters the
 * client registry. It registers the module and mounts nothing: the host's
 * `mountFrontend` step follows.
 */
export function registerFrontendModule(module: FrontendModule): void {
  clientPluginHost.registerFrontendModule(module);
}

/**
 * Categorise a chip's broken state. Returns null when the type is active
 * (caller should render normal chip and treat missing entity row as
 * 'broken-reference' separately).
 */
export function categoriseBrokenChip(type: string): ChipBrokenCategory | null {
  if (clientPluginHost.getEntity(type)) return null;
  if (clientPluginHost.getAvailable(type)) return 'inactive-plugin';
  return 'unknown-type';
}
