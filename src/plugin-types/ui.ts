/**
 * `@inharness-ai/claude4spec/plugin-runtime/ui` — PUBLISHED Host UI Kit type
 * surface (M34 / L12), the sibling subpath of `./plugin-runtime`.
 *
 * Mirrors the host UI-kit barrel (`src/client/host-ui-kit/index.ts`): the four
 * `stable` Core components whose prop contracts are part of the versioned
 * `hostApiVersion` surface, plus the `experimental` components (reachable, but
 * OUTSIDE the version guarantee — their props may change without a major).
 *
 * Components are declared as `ComponentType<Props>` rather than re-exported from
 * the live client modules: the real components drag the whole internal kit tree
 * into emit, which would leak internal types (AC2). Prop shapes are the real
 * contracts. `lucide-react` (0.1.121) is a declared, externalized M33 peer (same
 * mechanism as React/Tiptap), so icon props are typed as the real `LucideIcon`
 * — a type-only import here doesn't pull runtime code into emit, and plugins
 * already share the host's one `lucide-react` instance via the import map.
 * `published-surface.test.ts` asserts the real `stable` prop interfaces stay
 * assignable to these published shapes (drift guard).
 *
 * `Stability` is dep-free and RE-EXPORTED from its canonical host module, the
 * catalog's React-free slice (single source of truth). `Tag` (2.1.40) is the
 * M18 type published from the ROOT of `@c4s/plugin-runtime`; this subpath
 * imports it from there and keeps re-exporting the same type, so an import from
 * `/ui` still names the one `Tag`. A `TagListItem` from `useTags()` is
 * assignable to it without a cast.
 */

import type { ComponentType, ReactNode, CSSProperties, FormEvent } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { Tag } from './plugin-runtime.js';

export type { Tag };
export type { Stability } from '../shared/plugin-host/ui-kit-surface.js';

// ── Core (stable) — part of the versioned `hostApiVersion` surface ──
export interface DetailBreadcrumb {
  label: ReactNode;
  /** Ignored on the last crumb: it is the page heading, never a link. */
  onClick?: () => void;
}
/**
 * The breadcrumb bar (with `actions`) stands outside the scroll region; the
 * content (`children`) scrolls under it.
 */
export interface DetailPanelShellProps {
  /** Hops left → right; the last is the current entity, rendered as the page heading. */
  breadcrumb: DetailBreadcrumb[];
  actions?: ReactNode;
  children: ReactNode;
}
export declare const DetailPanelShell: ComponentType<DetailPanelShellProps>;

/** No scrolling of its own: sets no `overflow`, the parent scrolls it. */
export interface FieldGridProps {
  children: ReactNode;
  maxWidth?: number;
}
export declare const FieldGrid: ComponentType<FieldGridProps>;

export interface FieldRowProps {
  label: ReactNode;
  children: ReactNode;
  /** Default `'center'`; `'start'` drops the label (2 px `padding-top`) to the value's first line. */
  align?: 'center' | 'start';
  /**
   * Host API `2.4.0`. Default `'inline'` (label column beside the value); `'stacked'` puts the label
   * on its own line above a full-width value, ignores `align` and spans the full `FieldGrid` width.
   */
  layout?: 'inline' | 'stacked';
}
export declare const FieldRow: ComponentType<FieldRowProps>;

export interface EntityListHeaderProps {
  /** Leading icon — the same `LucideIcon` type as `EntityListRow.icon`. */
  icon?: LucideIcon;
  title: string;
  count?: number;
  search?: string;
  onSearchChange?: (q: string) => void;
  searchPlaceholder?: string;
  /**
   * Between search and actions — for compact fixed-width controls (segmented
   * tabs, a select). In a narrow panel the whole area moves to a second header
   * line; it never collapses into a menu. `TagFilterBar` does not go here: it
   * stands under the header, as its sibling in `EntityListLayout.header`.
   */
  filters?: ReactNode;
  actions?: ReactNode;
}
export declare const EntityListHeader: ComponentType<EntityListHeaderProps>;

// ── List (experimental) — OUTSIDE the version guarantee ──

export interface EntityListLayoutProps {
  /** Stands outside the scroll region; the body under it scrolls. */
  header?: ReactNode;
  children: ReactNode;
}
export declare const EntityListLayout: ComponentType<EntityListLayoutProps>;

export interface PaginationProps {
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
}
export declare const Pagination: ComponentType<PaginationProps>;

/**
 * One empty state for both empty-list cases — no entities, and no results for
 * the current filter. There is no variant and no error state: the type tells
 * the cases apart by the text it passes.
 */
export interface EmptyStateProps {
  title: string;
  hint?: ReactNode;
  action?: ReactNode;
}
export declare const EmptyState: ComponentType<EmptyStateProps>;

export interface EntityListRowProps {
  /** General-purpose leading slot; use `icon` instead for the common plain-icon case. */
  leading?: ReactNode;
  /** Leading icon — the same `LucideIcon` type as `EntityListHeader.icon`. */
  icon?: LucideIcon;
  /** With it the whole row is a `<button>`; without it a `<div>` container for the row's own controls. */
  onClick?: () => void;
  /** Tag slugs to render as chips; resolved through `tagLookup`. */
  tags?: string[];
  /**
   * slug → `Tag`; a tag missing from the map shows its slug in the default
   * colour. In a `renderRow` slot: the slot's own `tagLookup` prop, passed on —
   * never one built from `useTags`. On a plugin's own list screen: a map built
   * from `useTags`.
   */
  tagLookup: ReadonlyMap<string, Tag>;
  trailing?: ReactNode;
  align?: 'center' | 'start';
  style?: CSSProperties;
  children: ReactNode;
}
export declare const EntityListRow: ComponentType<EntityListRowProps>;

/**
 * Groups are formed by the CONSUMER and laid out here — the kit renders, it does
 * not compute. There is deliberately no `groupBy` prop: which key a type groups
 * on, and what an item belonging to no group means, are entity semantics.
 *
 * Flat rendering is not a mode of this component. A consumer offering a "Flat
 * list" toggle renders its ordinary flat list instead.
 */
export interface GroupedEntityListGroup<T> {
  /** Stable identity — the React key, never displayed. */
  key: string;
  label: ReactNode;
  items: T[];
}
export interface GroupedEntityListProps<T> {
  groups: GroupedEntityListGroup<T>[];
  renderRow: (item: T, index: number) => ReactNode;
  /** Drawn when there is nothing to show at all. */
  emptyState?: ReactNode;
  /**
   * Drawn inside a group holding no items. Omitting it SKIPS empty groups, which
   * is the default; supplying it is how a consumer keeps an empty group visible.
   */
  emptyGroupState?: ReactNode;
}
export declare const GroupedEntityList: <T>(props: GroupedEntityListProps<T>) => ReactNode;

/**
 * Stands under `EntityListHeader`, full width, as its sibling in
 * `EntityListLayout.header` — not in the header's `filters` slot. Renders
 * nothing when `tags` is empty. Each tag is a `TagChip`, a selected one
 * `active`. (2.1.40: named after the `<Component>Props` convention.)
 */
export interface TagFilterBarProps {
  /** `Tag` items, optionally with `counts` like `useTags()` items. */
  tags: Array<Tag & { counts?: Record<string, number> }>;
  tagFilter: string[];
  onTagToggle: (slug: string) => void;
  tagMode: 'and' | 'or';
  onToggleMode: () => void;
  onClear: () => void;
  /** `'collapsed'` (default): one line, overflow behind "+N"; `'wrap'`: multi-line. */
  variant?: 'collapsed' | 'wrap';
  /** The list's entity type: with `counts`, drops zero-count tags and sorts by that count. */
  entityType?: string;
}
export declare const TagFilterBar: ComponentType<TagFilterBarProps>;

// ── Actions & states (experimental) ──
export type ActionButtonVariant = 'primary' | 'secondary' | 'ghost';
export interface ActionButtonProps {
  label: ReactNode;
  /** Omit when `type="submit"` and the enclosing form's `onSubmit` already handles the action — avoids double-firing on click. */
  onClick?: () => void;
  icon?: ReactNode;
  variant?: ActionButtonVariant;
  disabled?: boolean;
  /** Native tooltip — useful to explain a disabled state. */
  title?: string;
  /** Native button type. Defaults to `button`; set `submit` to make this the form's default action (e.g. Enter-to-submit) inside a `FormShell`. */
  type?: 'button' | 'submit';
}
export declare const ActionButton: ComponentType<ActionButtonProps>;

export type ActionBarVariant = ActionButtonVariant;
export interface ActionBarAction {
  /** Stable React key; defaults to the label. */
  key?: string;
  label: string;
  icon?: ReactNode;
  onClick(): void;
  /** Defaults to `'secondary'`. */
  variant?: ActionBarVariant;
  disabled?: boolean;
  /** Native tooltip — useful to explain a disabled state. */
  title?: string;
}
export interface ActionBarProps {
  /** Optional left-aligned status text. */
  status?: ReactNode;
  /** Right-aligned action buttons. */
  actions: ActionBarAction[];
}
export declare const ActionBar: ComponentType<ActionBarProps>;

/**
 * A non-interactive value marker (enum value, count, state). 2.1.39: no dot,
 * no click, never a Tab stop — tag chips are `TagChip`. Never a link: a link to
 * a record (e.g. "open" in a picker) is `EntityRefValue`; a ghost `ActionButton`
 * is for actions and links WITHOUT a record identity ("+N") only (2.1.41).
 */
export interface BadgeProps {
  label: ReactNode;
  small?: boolean;
  /** Text color; defaults to `var(--c-ink)`. */
  foreground?: string;
  mono?: boolean;
  minWidth?: number;
  /** `'broken'` marks a dangling reference (red ink, ⚠ prefix); wins over `foreground`. */
  variant?: 'default' | 'broken';
}
export declare const Badge: ComponentType<BadgeProps>;

/** The catalog's one tag chip (2.1.39): a leading dot in `color`, optionally clickable and removable. */
export interface TagChipProps {
  label: string;
  /** Dot colour; with `active` also the fill and border. Defaults to `var(--c-muted)`. */
  color?: string;
  active?: boolean;
  small?: boolean;
  onClick?: () => void;
  /** Adds a "×" remove button (`aria-label="remove"`). */
  onRemove?: () => void;
}
export declare const TagChip: ComponentType<TagChipProps>;

/**
 * 2.1.41 (M13) — one entry of a `refLookup` map, keyed `${type}:${slug}` of the
 * TARGET record. Declared here, beside `EntityRefValue`; the root of
 * `@c4s/plugin-runtime` re-exports this same type because `useRefLookup`
 * returns it.
 */
export interface RefLookupEntry {
  /** The target record's display name (its slug in a broken entry). */
  title: string;
  /** The target type's icon from the host's type registry. */
  icon: LucideIcon;
  /** deleted entity | inactive package | unknown type. */
  broken?: 'deleted' | 'inactive' | 'unknown';
}

/**
 * 2.1.41 (M34, `experimental`) — a field value that is a link to a record: the
 * target type's icon and the record's display name. Click opens the target
 * (`editorBridge.openEntity`; a hidden type opens its `<type>-expand` window),
 * then calls `onOpen`; propagation is stopped, so it never opens a list row.
 * Broken (`refEntry` absent or `refEntry.broken`): a non-clickable broken
 * `Badge` with the slug and the cause in its tooltip. Fetches nothing.
 */
export interface EntityRefValueProps {
  /** Label before the value (inline, in a list row); a detail field row passes none. */
  label?: string;
  type: string;
  slug: string;
  /**
   * The `refLookup` entry under `${type}:${slug}` — required, `undefined` for none.
   * Named `refEntry`: React 18 does not pass a `ref` prop to a function component.
   */
  refEntry: RefLookupEntry | undefined;
  onOpen?: () => void;
}
export declare const EntityRefValue: ComponentType<EntityRefValueProps>;

export interface LoadingStateProps {
  width?: number | string;
  height?: number | string;
  radius?: number | string;
  circle?: boolean;
  lines?: number;
  className?: string;
  style?: CSSProperties;
}
export declare const LoadingState: ComponentType<LoadingStateProps>;

// ── Form (experimental) ──
export interface FormFieldProps {
  label: ReactNode;
  error?: string | null;
  children: ReactNode;
}
export declare const FormField: ComponentType<FormFieldProps>;

export interface InlineEditFieldProps {
  value: string;
  onCommit: (next: string) => void;
  placeholder?: string;
  mono?: boolean;
}
export declare const InlineEditField: ComponentType<InlineEditFieldProps>;

// ── Overlay (group `overlay`, experimental) ──
export interface DialogProps {
  /** Open state, controlled by the consumer; with `false` the component renders nothing. */
  open: boolean;
  /** Required for both `dismissible` variants; with `dismissible={false}` the consumer passes a no-op. */
  onClose: () => void;
  /** Setting it implies a header row with a ✕ button. */
  title?: ReactNode;
  /** Slot pinned under the scrollable body. */
  footer?: ReactNode;
  /** The dialog body; scrollable. */
  children: ReactNode;
  /** Width tier: `sm` 420 px, `md` 560 px, `lg` 760 px. Defaults to `md`. The height cap, `calc(100dvh - 48px)` (the dynamic viewport height, so the panel fits above an on-screen keyboard), is one for every tier (there is no `maxHeight` prop — a taller body scrolls under a pinned footer). */
  size?: 'sm' | 'md' | 'lg';
  /** Exact panel width in px, taking precedence over `size`. It does not touch the overflow contract — the height cap is the same with or without it. */
  width?: number;
  /**
   * Defaults to `true`. With `false` the scrim click, `Escape` and the header ✕
   * are gone — for decision gates that must not be left unresolved; the
   * consumer calls `onClose()` after an explicit action.
   */
  dismissible?: boolean;
  /** Accessible name when there is no `title` to derive one from. */
  ariaLabel?: string;
  /** Overlay layer; overrides the default 1200 (a number — the token bridge exposes no `--z-modal` variable). */
  zIndex?: number;
}
export declare const Dialog: ComponentType<DialogProps>;

export interface FormShellProps {
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  children: ReactNode;
  actions?: ReactNode;
  busy?: boolean;
  error?: ReactNode;
}
export declare const FormShell: ComponentType<FormShellProps>;

// ── Panel detalu (experimental, M34/L11) ──
export interface SegmentedControlTabsProps {
  tabs: { id: string; label: string }[];
  active: string;
  onChange(id: string): void;
}
export declare const SegmentedControlTabs: ComponentType<SegmentedControlTabsProps>;

export interface VersionHistoryItem {
  id: string;
  label: string;
  createdAt: string;
  author?: string;
  /** M13/M34: the release this version belongs to — the `timeline` GROUP HEADING ("Unreleased" group on top when absent), not a per-row label. */
  releaseLabel?: string;
  /** M13/M34: who made the change — a colour-coded badge in `timeline`, so agent edits read differently from user edits. */
  changedBy?: 'user' | 'agent' | 'filesystem';
  /** M13/M34: one-line description of what the change did. */
  summary?: string;
}
export interface VersionHistoryProps {
  versions: VersionHistoryItem[];
  activeVersion?: string;
  onSelect?(id: string): void;
  onRestore?(id: string): void;
  /** M13/M34: `'flat'` (default) keeps the existing list; `'timeline'` adds the two-column/dots layout + "Compare to". */
  variant?: 'flat' | 'timeline';
  /** M13/M34: the version currently selected as the `timeline` "Compare to" target. */
  compareVersion?: string;
  /** M13/M34: fired when a `timeline` row's "Compare to" action is used. */
  onCompare?(id: string): void;
}
export declare const VersionHistory: ComponentType<VersionHistoryProps>;

/**
 * The PUBLIC diff-line vocabulary. Deliberately NOT the host-internal
 * `LineDiffLite` shape (`{ op: 'keep'|'added'|'removed'; content }`, M17/L5) —
 * L11 speaks L12's dictionary. `lineDiffHunks()` (`@c4s/plugin-runtime`) maps
 * version snapshots into this shape.
 */
export interface DiffViewLine {
  op: 'add' | 'del' | 'ctx';
  line: string;
}
export interface DiffViewProps {
  /** Precomputed line hunks. Wins over `before`/`after` if both are given. */
  hunks?: DiffViewLine[];
  /** Pre-stringified "before" text — DiffView never serializes values itself. Only used when `hunks` is absent; requires `after` too. */
  before?: string;
  /** Pre-stringified "after" text — see `before`. */
  after?: string;
  title?: string;
  /** `'inline'` (default): one unified column. `'split'`: two columns. Only affects `hunks` — a `before`/`after` pair always renders as two plain-text panes, without add/del colours. */
  mode?: 'inline' | 'split';
}
export declare const DiffView: ComponentType<DiffViewProps>;

export interface EntityDetailToolbarProps {
  title: string;
  onBack?(): void;
  /** Called on the delete click, with no dialog in between — confirming (and warning about broken references) is the consumer's `confirmDestructive` call. */
  onDelete?(): void;
  busy?: boolean;
}
export declare const EntityDetailToolbar: ComponentType<EntityDetailToolbarProps>;

export type RichTextFieldToolbarItem = 'bold' | 'italic' | 'heading' | 'list' | 'table' | 'code';
export interface RichTextFieldProps {
  value: string;
  onChange(value: string): void;
  readOnly?: boolean;
  placeholder?: string;
  toolbar?: RichTextFieldToolbarItem[];
}
export declare const RichTextField: ComponentType<RichTextFieldProps>;

export interface TagPickerProps {
  /** Every tag of the project — the public `Tag` from `@c4s/plugin-runtime` (2.1.42); `useTags()` items go in as is. */
  allTags: Tag[];
  selected: string[];
  onToggle(slug: string): void;
  onCreate?(name: string): void;
  variant?: 'flat' | 'collapsed';
}
export declare const TagPicker: ComponentType<TagPickerProps>;

export interface ReferencesListItem {
  pagePath: string;
  label: string;
  anchor?: string;
}
export interface ReferencesListProps {
  references: ReferencesListItem[];
  onOpen?(ref: ReferencesListItem): void;
  loading?: boolean;
}
export declare const ReferencesList: ComponentType<ReferencesListProps>;

/** A centred column with no scrolling of its own; the parent scrolls it. */
export interface DocumentBodyProps {
  /** Large inline-editable title; read-only without `onChange`. */
  title?: { value: string; onChange?(v: string): void; placeholder?: string };
  children: ReactNode;
  maxWidth?: number;
}
export declare const DocumentBody: ComponentType<DocumentBodyProps>;

export interface DocEditorProps {
  value: string;
  onChange(md: string): void;
  /**
   * Fires when the editor loses focus. The L8 `description` context saves on
   * blur with a single-field `PATCH { description }`; wire that save here and
   * keep `onChange` for local draft state.
   */
  onBlur?(): void;
  readOnly?: boolean;
  placeholder?: string;
}
export declare const DocEditor: ComponentType<DocEditorProps>;

/**
 * The catalog's first `binding: 'connected'` block: give it `type` + `slug` and
 * it fetches versions, snapshots and release labels itself, then composes
 * `EntityDetailToolbar` / `VersionHistory` / `SegmentedControlTabs` / `DiffView`.
 * It renders but does not compute — the diff comes from the `lineDiffHunks`
 * util, and restore goes through the host's `useRestoreVersion` hook, never a
 * mutation of its own. Versions are grouped by release, "Unreleased" on top;
 * the version row carries no release pill.
 */
export interface EntityVersionHistoryViewProps {
  type: string;
  slug: string;
  /** Show the restore action per row. Default `true`. */
  allowRestore?: boolean;
  /** Show the "Compare to" selection and the diff panel. Default `true`. */
  allowCompare?: boolean;
  /** Switches the release GROUP heading to the form `Release <release name>` (default `true`); `false` heads it with the bare release name. Until `useReleases` delivers the name, the numeric release id stands in its place. No per-row pill either way. */
  showReleasePill?: boolean;
  /** Rendered instead of the default empty state when the entity has no versions. */
  emptyState?: ReactNode;
  /** Replaces the default diff panel. */
  renderDiff?: (hunks: DiffViewLine[]) => ReactNode;
  /** Fired after a successful restore. */
  onRestored?: (versionId: string) => void;
}
export declare const EntityVersionHistoryView: ComponentType<EntityVersionHistoryViewProps>;

// ── Feedback (group `feedback`, experimental, M34/L12) ──
export interface PopoverProps {
  open: boolean;
  onClose(): void;
  /** Anchor element to position against. Supply this or `at`. */
  anchorRef?: { current: HTMLElement | null };
  /** Fixed viewport coordinates. Wins over `anchorRef` if both are given. */
  at?: { x: number; y: number };
  placement?: 'top' | 'bottom' | 'left' | 'right';
  children: ReactNode;
  /** 320 = create, 280 = edit, 360 = multi-step. Omitted, sizes to content. */
  width?: number;
  title?: string;
  icon?: ReactNode;
  maxHeight?: number;
  footer?: ReactNode;
}
export declare const Popover: ComponentType<PopoverProps>;

export type ToastKind = 'success' | 'error' | 'warning' | 'info';
export interface ToastViewportItem {
  id: number | string;
  kind: ToastKind;
  message: ReactNode;
  action?: ToastAction;
}
export interface ToastViewportProps {
  /**
   * The stack to render — the component is CONTROLLED: it renders these and
   * reports a close through `onDismiss`. Behaviour without `toasts` is not part
   * of the contract.
   */
  toasts?: ToastViewportItem[];
  onDismiss?(id: number | string): void;
  onPause?(id: number | string): void;
  onResume?(id: number | string): void;
}
export declare const ToastViewport: ComponentType<ToastViewportProps>;
export interface ToastAction {
  label: string;
  onClick(): void;
}
/**
 * Exported beside the catalog (no registry entry; tier `experimental`, outside
 * `hostApiVersion`). The `/ui` declarative doctrine's one imperative exception.
 * A thin layer over the shell's `toast` facade: the toast goes onto the host
 * bus and appears in the host's one toast stack — a plugin mounts no
 * `ToastViewport` for it. No `info` kind, no duration.
 */
export declare function useToast(): {
  success(message: string, action?: ToastAction): void;
  error(message: string, action?: ToastAction): void;
  warning(message: string, action?: ToastAction): void;
};

// ── Pickers (experimental, M34/L12) ──
export interface EnumBadgePickerProps {
  options: { value: string; label: string; color?: string }[];
  value: string;
  onChange(value: string): void;
  readOnly?: boolean;
}
export declare const EnumBadgePicker: ComponentType<EnumBadgePickerProps>;

export interface GroupedRelationPickerProps {
  groups: { key: string; label: string; items: { id: string; label: string; badge?: ReactNode }[] }[];
  selected: Record<string, string[]>;
  onAdd(groupKey: string, id: string): void;
  onRemove(groupKey: string, id: string): void;
  /** Query plus the group it was typed in; the widget-level search omits the key. */
  onSearch?(q: string, groupKey?: string): void;
  /** A group's link popover opened — lets the consumer load that group's candidates lazily. */
  onGroupOpen?(groupKey: string): void;
  maxHeight?: number;
}
export declare const GroupedRelationPicker: ComponentType<GroupedRelationPickerProps>;

// ── Token bridge ──
export type HostTokenName =
  | '--c-bg'
  | '--c-panel'
  | '--c-card'
  | '--c-ink'
  | '--c-muted'
  | '--c-subtle'
  | '--c-hair'
  | '--c-hair-strong'
  | '--c-accent'
  | '--c-accent-soft'
  | '--c-accent-ink'
  | '--c-yellow'
  | '--c-yellow-ink'
  | '--c-green'
  | '--c-green-soft'
  | '--c-blue'
  | '--c-blue-soft'
  | '--c-purple'
  | '--c-purple-soft'
  | '--c-red'
  | '--c-red-soft'
  | '--font-heading'
  | '--font-body'
  | '--font-mono'
  | '--text-h1'
  | '--text-h2'
  | '--text-h3'
  | '--text-body'
  | '--text-lede'
  | '--text-code'
  | '--text-sm'
  | '--text-xs'
  | '--text-2xs'
  | '--text-field-touch'
  | '--weight-heading'
  | '--weight-body'
  | '--weight-lede'
  | '--z-popover'
  | '--z-toast';
export declare const HOST_TOKEN_NAMES: readonly HostTokenName[];
export declare function readHostTokens(): Record<HostTokenName, string>;
export declare function useHostTokens(): Record<HostTokenName, string>;

// ── Stability + binding metadata ──
export type WithStability<C> = C & {
  stability: import('../shared/plugin-host/ui-kit-surface.js').Stability;
  binding: import('../shared/plugin-host/ui-kit-surface.js').Binding;
  l11Surfaces?: readonly string[];
};
export type UiKitGroup = 'core' | 'list' | 'actions' | 'form' | 'overlay' | 'detail' | 'feedback' | 'pickers';
export interface UiKitComponentEntry {
  name: string;
  group: UiKitGroup;
  stability: import('../shared/plugin-host/ui-kit-surface.js').Stability;
  binding: import('../shared/plugin-host/ui-kit-surface.js').Binding;
  /** Which L11 surface a `connected` component consumes; absent for `presentational` ones. */
  l11Surfaces?: readonly string[];
}
export declare const UI_KIT_CATALOG: readonly UiKitComponentEntry[];
/**
 * The names of the `stable` catalog components — the versioned `hostApiVersion`
 * part of the kit. Declared ONCE for BOTH legs of `@c4s/plugin-runtime/ui`
 * (M33 `m33rt001`, 2.1.25): the browser leg derives it from the catalog, the
 * React-free backend leg (`dist/server/plugin-runtime/ui.js`) carries it and
 * nothing else, and the two are equal. `…/plugin-runtime/ambient` re-exports it
 * as a value on both legs; `UI_KIT_CATALOG` and the components only on the
 * browser leg.
 */
export declare const UI_KIT_STABLE_COMPONENTS: readonly string[];

