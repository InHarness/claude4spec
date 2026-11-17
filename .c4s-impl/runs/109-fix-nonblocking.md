# Scope of this run

- role: `implementer` (fix pass over non-blocking review findings — all 13 units are verified)
- state dir: `.c4s-impl/`
- findings: every file `.c4s-impl/review/<unit>.md` (non-blocking findings, `id`, `file:line`, reason); full JSON of the last round per unit in `.c4s-impl/review/<unit>.json`
- task: fix each finding that is a real defect — wrong or surprising behaviour, a security/boundary gap (e.g. code-root rev-0006 symlinks in list_code_tree), an unhandled rejection, a test that cannot fail, a race, a client call to a route that is not mounted (pages-capability rev-0002), dead code introduced by this branch — each with a test where behaviour changes. Skip a finding only if fixing it would change behaviour the specification does not settle (then write a non-blocking deviation, `"sent": false`) or it is purely cosmetic; record every skip in `decisions.md` as `<unit> <id>: skipped — <why>`.
- never touch slugs' specified behaviour: every criterion test must stay green.
