# Decisions

## Setup — entity parts (per-entity classification, confirmed with the plan)

- `moduly-feature` (spreadsheet): context — all rows, key column `#`. The specification's module index; a new M61/M62 row has no counterpart in code — the modules themselves are built by their units.
- `warstwy` (spreadsheet): context — all rows, key column `Warstwa`. The specification's layer index; layers are built through the modules that fill them.

## Setup — gates

- `build.gates = []`: the loop runs to the end without wave gates (the user's standing preference); always-on stops still apply.
