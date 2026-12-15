import type { ComponentType, MouseEvent } from 'react';
import { Circle, House, PanelLeftClose, PanelLeftOpen, icons, type LucideIcon } from 'lucide-react';
import { useProjectTypes } from '../../hooks/useProjectTypes.js';
import { useWorkspace } from '../../hooks/useWorkspace.js';
import { PROJECT_TYPE } from '../../lib/api-core.js';
import { AppBranding } from '../shell/AppBranding.js';
import { GitRailButton, WORKSPACE_GIT_PATH } from '../git/GitRailButton.js';
import { HostsRailButton, WORKSPACE_HOSTS_PATH } from '../runner-hosts/HostsRailButton.js';

/** Fixed rail width in px — the rail has no drag handle (M50 `Szyna`). */
export const TYPE_RAIL_WIDTH = 64;

/** The icon drawn for a registry entry whose icon name `lucide-react` does not know. */
const NEUTRAL_ICON: LucideIcon = Circle;

const ICONS = icons as Record<string, LucideIcon | undefined>;

/**
 * The `lucide-react` icon component named by a registry entry (PascalCase), or
 * the neutral icon when the name is unknown. Own keys only, so a name such as
 * `constructor` never resolves to a prototype member.
 */
export function railIconFor(name: string): LucideIcon {
  if (Object.prototype.hasOwnProperty.call(ICONS, name)) {
    const Icon = ICONS[name];
    if (Icon) return Icon;
  }
  return NEUTRAL_ICON;
}

/** A plain primary click — no modifier, so the browser would navigate in this tab. */
function isPlainClick(e: MouseEvent): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

/**
 * 2.1.158 (M50 `8h2a734u`) — an entry of the `Stopka szyny` slot: the module's
 * component and the one ui-view route it claims. On that route the entry is
 * highlighted (`active`) and `Home` is not.
 */
export interface RailFooterEntry {
  id: string;
  /** The `url` of the ui-view the entry leads to and is highlighted on. */
  route: string;
  Component: ComponentType<{ active: boolean }>;
}

/**
 * The entries of the `Stopka szyny` slot, in the closed order GIT → Hosts
 * (M50 `8h2a734u`): M28's GIT button (M28 8i5qf0xx „Sloty”) and M54's Hosts
 * button (M54 `wzku2ck1` „Sloty”, 2.1.161). An entry whose visibility
 * condition fails renders nothing, the others keep their order.
 */
export const RAIL_FOOTER_ENTRIES: readonly RailFooterEntry[] = [
  { id: 'git', route: WORKSPACE_GIT_PATH, Component: GitRailButton },
  { id: 'hosts', route: WORKSPACE_HOSTS_PATH, Component: HostsRailButton },
];

export interface TypeRailProps {
  /** Which kind of route the rail stands on: it decides what is highlighted. */
  route: 'project' | 'workspace';
  /** The current project's type slug; defaults to the one injected with the identity. */
  currentType?: string;
  /**
   * The current route path (workspace routes: unprefixed). A footer entry whose
   * claimed route equals it is highlighted instead of `Home`.
   */
  path?: string;
  /**
   * M50 `8h2a734u` — the sidebar button, the rail's first element from the
   * top. Given only on a project route: a workspace route has no sidebar.
   */
  sidebar?: SidebarToggleProps;
}

/** The DOM id of the rail's sidebar button: a narrow-window Esc gives focus back to it. */
export const SIDEBAR_TOGGLE_ID = 'shell-sidebar-toggle';

export interface SidebarToggleProps {
  /** The sidebar is expanded. */
  open: boolean;
  onToggle: () => void;
  /** The id of the sidebar's element, for `aria-controls`. */
  controlsId?: string;
}

/**
 * M50 `8h2a734u` — the sidebar button: a shell element, not a slot entry, at
 * the top of the rail, above the branding. A click toggles the sidebar between
 * expanded and hidden; it announces the state through `aria-expanded`, its
 * label and tooltip are in English. It does not change the rail's width.
 */
export function SidebarToggleButton({ open, onToggle, controlsId }: SidebarToggleProps) {
  const label = open ? 'Hide sidebar' : 'Show sidebar';
  const Icon = open ? PanelLeftClose : PanelLeftOpen;
  return (
    <button
      type="button"
      id={SIDEBAR_TOGGLE_ID}
      onClick={onToggle}
      aria-expanded={open}
      aria-controls={open ? controlsId : undefined}
      aria-label={label}
      title={label}
      data-testid="rail-sidebar-toggle"
      className="mx-1 flex items-center justify-center rounded-md hover:bg-black/5"
      style={{ minHeight: 40, color: 'var(--c-muted)' }}
    >
      <Icon size={18} aria-hidden="true" />
    </button>
  );
}

/**
 * M31 L5 Sloty — the `Szyna` slot entry (2.1.150): at the top `Home` (icon
 * `House`, a link to `/welcome`), below it one button per entry of the
 * project-type registry, in the order of `GET /api/workspace/project-types`,
 * with the entry's icon and rail label. A type button is a real link to
 * `/type/<slug>`: the server picks the project for the type and redirects,
 * so the transition is a document load and Cmd/Ctrl+click opens it in a new
 * tab. A type with no project in the workspace is muted. On a project route
 * the current project's type is highlighted, and a plain click on it does
 * not navigate; on a workspace route `Home` is highlighted. Fixed width, no
 * drag handle.
 *
 * 2.1.158 (M50 `8h2a734u`): the shell owns the rail's top and its background —
 * the application branding (a shell element, a link to the product page in a
 * new tab) stands above `Home`, and the rail has the sidebar's background,
 * the panel surface `var(--c-panel)`, on every route it stands on.
 *
 * 2.1.158 (M50 `8h2a734u`): at the bottom the region of the `Stopka szyny`
 * slot, stuck to the rail's bottom edge and separated from the `Szyna` entry,
 * on project and workspace routes; it does not change the rail's width. Its
 * entries (`RAIL_FOOTER_ENTRIES`) each claim one ui-view route: on a workspace
 * route claimed by an entry, that entry is highlighted and `Home` is not.
 */
export function TypeRail({ route, currentType = PROJECT_TYPE, path, sidebar }: TypeRailProps) {
  const { data: types } = useProjectTypes();
  const { data: workspace } = useWorkspace();

  const typesWithProjects = workspace ? new Set(workspace.projects.map((p) => p.projectType)) : null;
  const claimedBy =
    route === 'workspace' && path !== undefined ? RAIL_FOOTER_ENTRIES.find((e) => e.route === path) : undefined;
  const homeActive = route === 'workspace' && claimedBy === undefined;

  return (
    <nav
      aria-label="Project types"
      data-testid="type-rail"
      className="flex flex-col items-stretch overflow-hidden"
      style={{
        width: TYPE_RAIL_WIDTH,
        minWidth: TYPE_RAIL_WIDTH,
        maxWidth: TYPE_RAIL_WIDTH,
        flexShrink: 0,
        background: 'var(--c-panel)',
        borderRight: '1px solid var(--c-hair)',
      }}
    >
      <div className="flex-1 min-h-0 flex flex-col items-stretch gap-1 pt-2 pb-1 overflow-y-auto overflow-x-hidden">
      {route === 'project' && sidebar ? <SidebarToggleButton {...sidebar} /> : null}
      <div className="flex items-center justify-center pt-1 pb-2" data-testid="type-rail-branding">
        <AppBranding />
      </div>
      <RailLink
        href="/welcome"
        label="Home"
        title="Home"
        Icon={House}
        active={homeActive}
        muted={false}
        testId="type-rail-home"
      />
      {(types ?? []).map((t) => {
        const active = route === 'project' && t.slug === currentType;
        const muted = typesWithProjects !== null && !typesWithProjects.has(t.slug);
        return (
          <RailLink
            key={t.slug}
            href={`/type/${t.slug}`}
            label={t.railLabel}
            title={t.name}
            Icon={railIconFor(t.icon)}
            active={active}
            muted={muted}
            testId="type-rail-type"
            slug={t.slug}
            onClick={active ? (e) => { if (isPlainClick(e)) e.preventDefault(); } : undefined}
          />
        );
      })}
      </div>
      <div
        className="shrink-0 flex flex-col items-stretch gap-1 pt-1 pb-2 empty:hidden"
        style={{ borderTop: '1px solid var(--c-hair)' }}
        data-testid="type-rail-footer"
        data-slot="Stopka szyny"
      >
        {RAIL_FOOTER_ENTRIES.map(({ id, route: entryRoute, Component }) => (
          <Component key={id} active={claimedBy?.route === entryRoute} />
        ))}
      </div>
    </nav>
  );
}

interface RailLinkProps {
  href: string;
  label: string;
  title: string;
  Icon: LucideIcon;
  active: boolean;
  muted: boolean;
  testId: string;
  slug?: string;
  onClick?: (e: MouseEvent<HTMLAnchorElement>) => void;
}

function RailLink({ href, label, title, Icon, active, muted, testId, slug, onClick }: RailLinkProps) {
  return (
    <a
      href={href}
      title={title}
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      data-testid={testId}
      data-type={slug}
      data-muted={muted ? 'true' : undefined}
      className="mx-1 flex flex-col items-center gap-0.5 rounded-md px-1 py-1.5 text-[10px] leading-tight hover:bg-black/5"
      style={{
        background: active ? 'var(--c-accent-soft)' : undefined,
        color: active ? 'var(--c-ink)' : 'var(--c-muted)',
        opacity: muted ? 0.45 : 1,
        textDecoration: 'none',
      }}
    >
      <Icon size={18} aria-hidden="true" style={{ color: active ? 'var(--c-accent)' : undefined, flexShrink: 0 }} />
      <span className="max-w-full truncate">{label}</span>
    </a>
  );
}
