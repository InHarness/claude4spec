import {
  setInactiveConfigPaths,
  setProjectTypeAccessFacts,
  setProjectTypeCapabilities,
  setRegisteredConfigPaths,
} from '../config.js';
import { hostProjectTypeRegistry, typeItemsOf } from '../project-types/registry.js';
import { projectCapabilitySet } from '../project-types/capabilities.js';
import { contextTypesFor } from '../services/chat-context.js';
import { fieldPath } from './field-registry.js';
import { STATIC_FIELD_REGISTRY } from './registry.js';

/**
 * 2.1.77 (M26 `hozcm4w5`, L17 `Wymaga możliwości`) — installs, into the
 * `config.json` reader/writer, the rule "a key whose required capability the
 * project's type lacks does not exist for the project": the normalizer of
 * `readConfig` skips it and `writeConfig` keeps it in the file untouched. The
 * type is settled first (its entry in the project-type registry gives the
 * capability set), then the keys — the layer's field tables, filtered by their
 * `requires`. A type the registry does not know makes no key inactive: the
 * activation refuses such a project anyway (`PROJECT_TYPE_UNKNOWN`).
 *
 * 2.1.158 (M26 `hozcm4w5`): also installs the paths of every registry row, so
 * that loading a file with a key no row covers logs a warning (the key stays
 * in the file untouched).
 *
 * Called at process start, right after the project-type registry is built.
 */
export function installInactiveConfigKeys(): void {
  setRegisteredConfigPaths(STATIC_FIELD_REGISTRY.list().map((d) => fieldPath(d)));
  // 2.1.169 (M01 `m01rootsval` pts 5, 8, 10, 11): the `roots[]` rules bound to
  // the capabilities of the project's type — an unknown type leaves them unknown.
  setProjectTypeCapabilities((projectType) => {
    const entry = hostProjectTypeRegistry().get(projectType);
    return entry ? projectCapabilitySet(typeItemsOf(entry)) : undefined;
  });
  // 2.2.8 (M77 `m5rt1n64`): the `access` rules applied on load — the type's
  // modes toward others and its context-type registry (from its Capability Model).
  setProjectTypeAccessFacts((projectType) => {
    const types = hostProjectTypeRegistry();
    const entry = types.get(projectType);
    if (!entry) return undefined;
    return { others: entry.capabilities.others, contextTypes: contextTypesFor(types.readingOf(entry).capabilities) };
  });
  const cache = new Map<string, readonly (readonly string[])[]>();
  setInactiveConfigPaths((projectType) => {
    const hit = cache.get(projectType);
    if (hit) return hit;
    const entry = hostProjectTypeRegistry().get(projectType);
    const paths = entry
      ? STATIC_FIELD_REGISTRY.inactiveKeys(projectCapabilitySet(typeItemsOf(entry))).map((key) =>
          fieldPath(STATIC_FIELD_REGISTRY.get(key)!),
        )
      : [];
    cache.set(projectType, paths);
    return paths;
  });
}
