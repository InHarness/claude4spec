#!/usr/bin/env bash
set -euo pipefail

# Usage: docker/setup-plugin-env.sh <env-name> [--entity-type=<type>[,<type>...]] [--reset]
#
# `--entity-type` is optional and only reported: the script no longer touches
# config.json (it writes no activation). It is still accepted so existing
# callers (c4s-plugin-scaffold's docker/plugin-smoke.sh) keep working.
#
# Wraps docker/setup-env.sh for the Docker plugin smoke-test flow (see
# c4s-plugin-scaffold's docker/plugin-smoke.sh, the only intended caller):
#   1. Delegates provisioning of docker/environments/<env>/... to setup-env.sh.
#   2. Writes no activation: a freshly installed plugin is active unless the
#      project names its package in `disabledPlugins` (2.2.26, M13
#      `o4ju2d7m`; the former `entities` whitelist is no config key any more).
#      `--entity-type` is kept for the caller and only reported. The container
#      starts a workspace (M01 `uxlvmu4n`): the runtime `workspace` directory
#      is mounted as WORKSPACE_DIR (/workspace), the root of the repository.
#   3. Sets trustProjectPlugins=true for /workspace BEFORE any container
#      starts, via `c4s trust-plugins` run directly against the runtime data
#      dir docker-compose.yml mounts as /data — see
#      src/bin/c4s/commands/trust-plugins.ts. Running this OUTSIDE the
#      container, before `docker compose up`, means the trust is already
#      persisted when the container's start opens the workspace, with no
#      dependency on whether a live server would pick up a late trust flip.
#
# Must run BEFORE:
#   docker compose -f docker-compose.yml -f docker-compose.plugin.yml up -d app-registry

ENV_NAME=""
RESET=0
ENTITY_TYPES=""

for arg in "$@"; do
  case "$arg" in
    --reset) RESET=1 ;;
    --entity-type=*) ENTITY_TYPES="${arg#--entity-type=}" ;;
    -*) echo "Usage: $0 <env-name> [--entity-type=<type>[,<type>...]] [--reset]" >&2; exit 1 ;;
    *) ENV_NAME="$arg" ;;
  esac
done

if [ -z "$ENV_NAME" ]; then echo "env-name required" >&2; exit 1; fi

cd "$(dirname "$0")/.."
REPO_ROOT="$(pwd)"

CLI="$REPO_ROOT/dist/bin/c4s.js"
if [ ! -f "$CLI" ]; then
  echo "ERROR: $CLI not found — run 'npm run build:server' in this host checkout first" >&2
  exit 1
fi

if [ "$RESET" = "1" ]; then
  docker/setup-env.sh "$ENV_NAME" --reset
else
  docker/setup-env.sh "$ENV_NAME"
fi

ENV_DIR="$REPO_ROOT/docker/environments/$ENV_NAME"

# Trust, before any container starts. --cwd is WORKSPACE_DIR as the container
# sees it (/workspace, the root of the mounted repository — docker/entrypoint.sh
# starts the process there). --mode matches the entrypoint's own `--mode prod`.
# 2.1.112: trust-plugins takes no --port any more (a port selects no
# workspace); the entrypoint's `--port "$PORT"` only persists the selected
# entry's defaultPort. Done for both modes so `app-local` works too.
for MODE in registry local; do
  DATA_DIR="$ENV_DIR/runtime/$MODE/data"
  mkdir -p "$DATA_DIR"
  C4S_HOME="$DATA_DIR" node "$CLI" trust-plugins --cwd /workspace --mode prod true
done

if [ -n "$ENTITY_TYPES" ]; then
  echo "Plugin smoke-test env '$ENV_NAME' ready — trusted, entity types: $ENTITY_TYPES"
else
  echo "Plugin smoke-test env '$ENV_NAME' ready — trusted"
fi
echo "Run with: PLUGIN_ROOT=<path> PLUGIN_MOUNT_NAME=<name> C4S_ENV=$ENV_NAME PORT_HOST=<port> \\"
echo "  docker compose -f docker-compose.yml -f docker-compose.plugin.yml up -d app-registry"
