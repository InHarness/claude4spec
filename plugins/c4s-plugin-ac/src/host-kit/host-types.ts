/**
 * Host shapes this envelope names, declared STRUCTURALLY.
 *
 * Same device `c4s-plugin-api-contracts` uses: the envelope names the shape it
 * depends on instead of importing the host's full interface.
 *
 * 2.1.119 — the `MountContext` slice (`AcMountContext`, the bound read
 * operations, the registry view) went with the retired `backend`: the envelope
 * mounts nothing, so it reads nothing from a mount context.
 */

/**
 * A projection row as the host's own reader shapes it. Mirrored structurally —
 * `c4s-plugin-frontend-mockups` carries the same four fields for the same
 * reason. It appears here ONLY as the type parameter of
 * `SerializationContribution`, which is a host-facing declaration; nothing in
 * this package ever holds one.
 */
export interface RawEntity {
  type: string;
  slug: string;
  data: Record<string, unknown>;
  tags: string[];
}

