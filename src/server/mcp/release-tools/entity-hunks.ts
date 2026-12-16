/**
 * 2.1.193 (M17 `t7d0uj8j`) — the line projection of an entity with
 * `op: 'update'`: its changed lines as `hunks` `{ path, content }`, instead of
 * both full states.
 *
 * The rules, in the order the section states them:
 *
 *   1. The lines come from the type's deterministic snapshot (the captured
 *      `SnapshotData`), serialized as JSON with a 2-space indent: stable key
 *      order, every scalar on ONE line (a long text field is one line with its
 *      whole value — `JSON.stringify` escapes its newlines). Word differences
 *      inside a line are out of scope.
 *   2. The `systemManaged` fields (`createdAt`, `updatedAt`) are left out by
 *      THIS projection — the `full` view still carries them.
 *   3. `content` follows the section projection (`projectLineDiffToInlineTags`,
 *      handed in by the caller): base = the after state, `<before_change>` /
 *      `<after_change>` tags, adjacent lines of one operation in one tag,
 *      literal tags in values escaped as XML entities.
 *   4. Context = 3 lines before and after each change; hunks whose contexts
 *      touch are merged into one.
 *   5. `path` locates, it does not list: the nearest field around the FIRST
 *      change of the hunk, in the snapshot's value-path dialect
 *      (`cells[12][4]`, `fields[3].type`). A removed line is located in the
 *      before state; a closing line (`}`, `]`) carries the path of the
 *      container it closes.
 *   6. An entity whose serialization without the `systemManaged` fields is the
 *      same on both sides is not in the delta at all — `sameEntitySerialization`
 *      is that test, used in every view.
 */

import { diffLines } from 'diff';
import type { LineDiffLite } from '../../../shared/entities.js';
import { stripSystemFields } from '../../serialization/system-fields.js';
import type { MCPEntityHunk } from './types.js';

/** Lines of context around each change (rule 4). */
export const HUNK_CONTEXT_LINES = 3;

/** One line of the serialization, with the value path it belongs to. */
interface SerializedLine {
  text: string;
  path: string;
}

const IDENTIFIER_KEY = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function keyPath(parent: string, key: string): string {
  if (IDENTIFIER_KEY.test(key)) return parent === '' ? key : `${parent}.${key}`;
  return `${parent}[${JSON.stringify(key)}]`;
}

function scalarText(value: unknown): string {
  if (typeof value === 'bigint') return value.toString();
  return JSON.stringify(value) ?? 'null';
}

/**
 * The deterministic serialization of one snapshot, line by line — the same
 * text `JSON.stringify(canonical, null, 2)` gives, with object keys sorted,
 * each line paired with its value path.
 */
export function serializeEntityLines(value: unknown): SerializedLine[] {
  const lines: SerializedLine[] = [];
  const walk = (v: unknown, path: string, indent: number, prefix: string, suffix: string): void => {
    const pad = ' '.repeat(indent);
    if (Array.isArray(v)) {
      if (v.length === 0) {
        lines.push({ text: `${pad}${prefix}[]${suffix}`, path });
        return;
      }
      lines.push({ text: `${pad}${prefix}[`, path });
      v.forEach((item, i) => {
        const element = item === undefined || typeof item === 'function' ? null : item;
        walk(element, `${path}[${i}]`, indent + 2, '', i < v.length - 1 ? ',' : '');
      });
      lines.push({ text: `${pad}]${suffix}`, path });
      return;
    }
    if (v !== null && typeof v === 'object') {
      const record = v as Record<string, unknown>;
      const keys = Object.keys(record)
        .filter((k) => record[k] !== undefined && typeof record[k] !== 'function')
        .sort();
      if (keys.length === 0) {
        lines.push({ text: `${pad}${prefix}{}${suffix}`, path });
        return;
      }
      lines.push({ text: `${pad}${prefix}{`, path });
      keys.forEach((k, i) => {
        walk(record[k], keyPath(path, k), indent + 2, `${JSON.stringify(k)}: `, i < keys.length - 1 ? ',' : '');
      });
      lines.push({ text: `${pad}}${suffix}`, path });
      return;
    }
    lines.push({ text: `${pad}${prefix}${scalarText(v)}${suffix}`, path });
  };
  walk(value, '', 0, '', '');
  return lines;
}

function projectedLines(snapshot: unknown): SerializedLine[] {
  return serializeEntityLines(stripSystemFields(snapshot));
}

function textOf(lines: readonly SerializedLine[]): string {
  return lines.map((l) => l.text).join('\n') + '\n';
}

/** Rule 6: the two states are the same once the `systemManaged` fields are left out. */
export function sameEntitySerialization(before: unknown, after: unknown): boolean {
  return textOf(projectedLines(before)) === textOf(projectedLines(after));
}

interface DiffLine {
  op: 'keep' | 'added' | 'removed';
  content: string;
  path: string;
}

/**
 * The hunks of one `update`. An empty list means the two states serialize the
 * same (rule 6) — the caller leaves the entity out of the delta.
 */
export function entityHunks(
  before: unknown,
  after: unknown,
  render: (diff: LineDiffLite) => string,
): MCPEntityHunk[] {
  const a = projectedLines(before);
  const b = projectedLines(after);
  const aText = textOf(a);
  const bText = textOf(b);
  if (aText === bText) return [];

  const lines: DiffLine[] = [];
  let ai = 0;
  let bi = 0;
  for (const part of diffLines(aText, bText)) {
    const op: DiffLine['op'] = part.added ? 'added' : part.removed ? 'removed' : 'keep';
    const partLines = part.value.split('\n');
    if (partLines.length > 0 && partLines[partLines.length - 1] === '') partLines.pop();
    for (const content of partLines) {
      const source = op === 'added' ? b[bi] : a[ai];
      lines.push({ op, content, path: source?.path ?? '' });
      if (op !== 'added') ai++;
      if (op !== 'removed') bi++;
    }
  }

  const changed: number[] = [];
  lines.forEach((l, i) => {
    if (l.op !== 'keep') changed.push(i);
  });
  if (changed.length === 0) return [];

  // Rule 4: two changes share a hunk when their contexts touch — at most
  // 2 × context unchanged lines between them.
  const groups: Array<{ first: number; last: number }> = [];
  for (const i of changed) {
    const open = groups[groups.length - 1];
    if (open && i - open.last - 1 <= HUNK_CONTEXT_LINES * 2) open.last = i;
    else groups.push({ first: i, last: i });
  }

  return groups.map(({ first, last }) => {
    const from = Math.max(0, first - HUNK_CONTEXT_LINES);
    const to = Math.min(lines.length - 1, last + HUNK_CONTEXT_LINES);
    const slice = lines.slice(from, to + 1).map(({ op, content }) => ({ op, content }));
    return { path: lines[first]!.path, content: render({ lines: slice }) };
  });
}

/** Serialized length of a string's JSON body, without the quotes. */
function jsonTextLength(text: string): number {
  return JSON.stringify(text).length - 2;
}

const CHANGE_TAGS = ['before_change', 'after_change'] as const;

/**
 * Close a change tag the cut left open. Tags never nest and literal tags in
 * values are escaped, so at most one is open, and the last opening tag after
 * the last closing one is it.
 */
function closeOpenTags(text: string): string {
  let out = text;
  for (const tag of CHANGE_TAGS) {
    if (out.lastIndexOf(`<${tag}>`) > out.lastIndexOf(`</${tag}>`)) out += `</${tag}>`;
  }
  return out;
}

/**
 * A single hunk bigger than the room left, cut at a LINE boundary with its
 * change tags closed. At least one line stays: the hunk is the floor of the
 * ladder for its entity, and an empty one would answer nothing.
 */
export function cutHunkAtLine(hunk: MCPEntityHunk, maxChars: number): MCPEntityHunk {
  const kept: string[] = [];
  let length = 0;
  // Room for the closing tag the cut may have to add.
  const allowance = maxChars - '</before_change>'.length;
  for (const line of hunk.content.split('\n')) {
    const cost = jsonTextLength(line) + (kept.length > 0 ? 2 : 0);
    if (kept.length > 0 && length + cost > allowance) break;
    kept.push(line);
    length += cost;
  }
  return { path: hunk.path, content: closeOpenTags(kept.join('\n')) };
}
