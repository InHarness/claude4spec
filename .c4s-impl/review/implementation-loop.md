# Review — implementation-loop

- rev-0001 BLOCKING (code-git.ts:180): a bare commit takes the whole index.
- rev-0002..0006: non-blocking (late-deviation write left uncommitted; gate asked twice after a failed commit; unbounded stopped-early retries; unhandled rejection in runLoop; turn.outcome ignored). Fixed per the standing rule.

## round 2
- rev-0001..0006 confirmed fixed.
- rev-0007 (code-git.ts:203): unguarded index sync after the commit. Fixed per the standing rule.
