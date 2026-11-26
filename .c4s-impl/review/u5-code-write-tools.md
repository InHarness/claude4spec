# u5-code-write-tools — non-blocking findings

- rev-0004 `src/server/implementations/code-write.ts:487`: the CODE_PATH_EXISTS refusal is built in two places (moveNoClobber and moveFile pre-check); use one helper.
