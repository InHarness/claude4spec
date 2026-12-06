import { Link } from '@tanstack/react-router';
import { GitCommit, Plus } from 'lucide-react';
import { useReleaseList } from '../hooks/useReleases.js';
import { usePatches } from '../hooks/usePatches.js';
import { useConfig } from '../hooks/useConfig.js';
import { hasPagesCapability } from '../lib/capabilities.js';
import { AcceptedShadowLine } from './release/AcceptedShadowLine.js';
import { groupPatchesByRelease, ReleasePatchesBlock, ReleaseUnknownPatches } from './release/ReleasePatches.js';

interface Props {
  /** 0.1.122: "+ Create release" now lives in the shared ReleasesPage header
   * (visible on both tabs) — the empty-state CTA here just triggers it. */
  onCreateClick: () => void;
}

export function ReleasesList({ onCreateClick }: Props) {
  // 2.1.121 (ui-view `releases-list`): the card no longer carries a Briefs
  // block — briefs moved to the Codebase project, and the release backend and
  // this screen no longer join them in.
  const { data: releases = [], isLoading } = useReleaseList();
  // 2.1.121 (M23 `m23ui01`): the "Patches" block of each card and the
  // "Release unknown" group — patches joined to the cards here, by the release
  // NAME of their `release` field (one list read, not one per card). M23
  // requires `pages` (`iifnvhtu`): without it there are no patches to read.
  const hasPages = hasPagesCapability(useConfig().data?.capabilities);
  const { data: patches = [] } = usePatches({ enabled: hasPages });
  const { known: patchesByRelease, unknown: unknownPatches } = groupPatchesByRelease(
    patches,
    releases.map((r) => r.name),
  );

  return (
    <div className="flex-1 overflow-auto nice-scroll">
      <div className="mx-auto" style={{ maxWidth: 800, padding: '24px 32px 48px' }}>
        {isLoading && (
          <div className="text-center text-[13px] py-10" style={{ color: 'var(--c-subtle)' }}>
            Loading…
          </div>
        )}
        {!isLoading && releases.length === 0 && (
          <div
            className="text-center py-20 rounded-lg"
            style={{
              background: 'var(--c-card)',
              border: '1px dashed var(--c-hair-strong)',
              color: 'var(--c-subtle)',
            }}
          >
            <div className="text-[14px]">No releases yet.</div>
            <div className="text-[12px] mt-1">
              Create one to snapshot the current spec state.
            </div>
            <button
              onClick={onCreateClick}
              className="mt-4 rounded-md flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] mx-auto"
              style={{ background: 'var(--c-accent)', color: '#fff' }}
            >
              <Plus size={13} />
              Create release
            </button>
          </div>
        )}
        <div className="space-y-2">
          {releases.map((r) => (
            <div
              key={r.id}
              data-release-card={r.name}
              className="px-4 py-3 rounded-md"
              style={{ background: 'var(--c-card)', border: '1px solid var(--c-hair)' }}
            >
              <Link
                to="/releases/$name"
                params={{ name: r.name }}
                className="flex items-start gap-3 transition-colors"
              >
                <GitCommit size={14} style={{ color: 'var(--c-accent)', marginTop: 3 }} />
                <div className="flex-1 min-w-0">
                  <div className="flex items-baseline gap-2">
                    <span className="text-[14px] font-semibold font-mono" style={{ color: 'var(--c-ink)' }}>
                      {r.name}
                    </span>
                    <span className="text-[11px]" style={{ color: 'var(--c-subtle)' }}>
                      by {r.createdBy} · {formatDate(r.createdAt)}
                    </span>
                  </div>
                  <div
                    className="text-[12.5px] mt-1"
                    style={{ color: 'var(--c-muted)' }}
                  >
                    {r.description}
                  </div>
                  {/* 2.1.47: the card of a release that accepted a shadow names it — `id @ sha7`. */}
                  <AcceptedShadowLine acceptedShadow={r.acceptedShadow} className="mt-1" />
                </div>
              </Link>
              {/* Outside the card's link: a patch row carries its own "Open" link. */}
              <ReleasePatchesBlock patches={patchesByRelease.get(r.name) ?? []} />
            </div>
          ))}
        </div>
        {!isLoading && <ReleaseUnknownPatches patches={unknownPatches} />}
      </div>
    </div>
  );
}

function formatDate(iso: string): string {
  // Display-only formatting; preserve UTC ISO interpretation.
  try {
    return new Date(iso.replace(' ', 'T') + 'Z').toLocaleString();
  } catch {
    return iso;
  }
}
