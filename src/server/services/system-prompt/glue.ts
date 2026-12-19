import { isPinMountedServer } from '../pin-mounted-servers.js';
import type { McpInventoryEntry } from './types.js';

/*
 * M48 — the glue every block renders with. Attribute values are escaped, an
 * attribute with no value is not written at all (not as an empty string), and a
 * block with no body is a self-closing tag.
 */

export function escapeAttr(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

export function attrs(o: Record<string, string | number | undefined | null>): string {
  return Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}="${escapeAttr(String(v))}"`)
    .join(' ');
}

export function selfClose(name: string, attrsStr: string): string {
  return attrsStr ? `<${name} ${attrsStr}/>` : `<${name}/>`;
}

/** True when the turn mounted a server under this name — the gate for the blocks
 *  that only make sense beside it (today: `<workspace_projects>` beside `c4s-tools`). */
export function hasServer(inventory: readonly McpInventoryEntry[], name: string): boolean {
  return inventory.some((s) => s.name === name);
}

/**
 * 2.2.8 (brief §9; M55 `0mkhmlts`, M66 `k9z3melm`) — does the turn have the
 * cell `<przedmiot>:<dzialanie>`? Read from the turn's own mount: a tool of
 * `inventory` (the post-filter set the turn is given) whose cell, as the turn's
 * cell filter computed it (`toolCells`), is that cell. The prompt reads the
 * same assembled tool/cell set the turn mounts, so a block cannot announce a
 * cell the filter did not let through. The servers of the pin are mounted
 * outside the cells, so their tools prove no cell of the turn.
 */
export function turnHasCell(
  inventory: readonly McpInventoryEntry[],
  przedmiot: string,
  dzialanie: string,
): boolean {
  return inventory.some(
    (s) =>
      !isPinMountedServer(s.name) &&
      Object.values(s.toolCells ?? {}).some((c) => c.przedmiot === przedmiot && c.dzialanie === dzialanie),
  );
}

/** Blocks joined by one blank line; a block that did not render leaves no gap. */
export function joinBlocks(rendered: readonly (string | null)[]): string {
  return rendered.filter((s): s is string => s !== null && s !== '').join('\n\n');
}
