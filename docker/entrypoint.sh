#!/usr/bin/env bash
set -euo pipefail

# 2.1.63 (M01 `uxlvmu4n`): the image's only way to start. An external tool
# configures the start through the environment contract below and never
# overrides this entrypoint. The contract (M01 `mcdkzcb6`) is a stable
# interface of the image (`f2ob9gtq`): a variable may be added, never removed
# or given a new meaning without a release entry.
#
#   PORT            --port <value>          unset/empty: --port 3000
#   PUBLIC_URL      --public-url <value>    unset/empty: flag not passed
#   REMOTE_API_URL  --remote-url <value>    unset/empty: flag not passed
#   WORKSPACE_DIR   the directory the start unset/empty: /workspace
#                   runs in — the home of
#                   the workspace
#
# An empty value means the same as an unset one, for every variable. For
# PUBLIC_URL and REMOTE_API_URL the flag is then NOT passed — never passed
# empty: `--public-url=` has its own meaning (restore the default), and an
# absent flag leaves the value its owner settles (`config.remoteApiUrl`, then
# the production address). The flags' semantics and validation belong to
# M31 / M24, not to this script. `--mode` is internal and gets no variable.
# PORT is always passed, so it overrides and persists the `defaultPort` of the
# workspace the rule selects.
#
# 2.1.78 (M01) — extra container arguments (`$@`) are NOT forwarded to the
# server: the environment contract is the only input of the start.
#
# 2.1.112 (M01 `uxlvmu4n`) — the container starts a workspace only: the root
# of a repository is mounted under WORKSPACE_DIR. The entrypoint sets a fixed
# author identity and `safe.directory` for WORKSPACE_DIR in the container's git
# configuration, then runs the same process start as the CLI (M01 `r7ozfsa9`)
# in WORKSPACE_DIR with `--yes --init-repo`. The rest is the local rule's: a
# directory without a repository gets one (M28 `dj6r1sam`), a repository
# without a workspace gets one at its root. The process does not know it runs
# in a container. Nothing is registered over HTTP: the project-directory and
# project-type variables, the image's repository script and the registration
# POST are gone. The old layout — `project/`
# with `.claude4spec/config.json` under WORKSPACE_DIR — is refused with
# LEGACY_PROJECT_MOUNT before anything is configured or created.

WORKSPACE_DIR="${WORKSPACE_DIR:-/workspace}"
PORT="${PORT:-3000}"
PUBLIC_URL="${PUBLIC_URL:-}"
REMOTE_API_URL="${REMOTE_API_URL:-}"
# The built CLI of the image (WORKDIR /app); the start runs in WORKSPACE_DIR,
# so the path is absolute. Not a contract variable.
C4S_BIN=/app/dist/bin/claude4spec.js

if [ -f "$WORKSPACE_DIR/project/.claude4spec/config.json" ]; then
  echo "LEGACY_PROJECT_MOUNT: $WORKSPACE_DIR/project/.claude4spec/config.json is the old container layout (a project mounted under project/)." >&2
  echo "The container now starts a workspace: mount the root of the project's repository at $WORKSPACE_DIR (e.g. -v /path/to/repo:$WORKSPACE_DIR)." >&2
  exit 1
fi

mkdir -p "$WORKSPACE_DIR"

# A fixed author identity: the start's repository (and its initial commit) and
# every commit of the app take it, so `--yes` never meets GIT_IDENTITY_MISSING
# in the container. A directory mounted from the host belongs to another uid
# than the container's process; `safe.directory` keeps git >= 2.35.2 from
# refusing it as «dubious ownership».
git config --global user.name "claude4spec Docker"
git config --global user.email "docker@claude4spec.test"
if ! git config --global --get-all safe.directory 2>/dev/null | grep -Fxq -- "$WORKSPACE_DIR"; then
  git config --global --add safe.directory "$WORKSPACE_DIR"
fi

cd "$WORKSPACE_DIR"
# exec: the server is the container's process and gets its stop signals itself.
exec node "$C4S_BIN" \
  --mode prod \
  --port "$PORT" \
  --host 0.0.0.0 \
  ${PUBLIC_URL:+--public-url "$PUBLIC_URL"} \
  ${REMOTE_API_URL:+--remote-url "$REMOTE_API_URL"} \
  --no-open \
  --yes \
  --init-repo
