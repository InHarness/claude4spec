#!/usr/bin/env bash
set -euo pipefail

# Usage: docker/setup-env.sh [env-name] [--reset]
#
# Provisions the bind-mount source directories for a named test environment
# under docker/environments/<env-name>/runtime/{registry,local}/{workspace,data},
# so `docker compose up` has something real to mount. Must run before
# `docker compose up` — Compose can auto-create empty bind-mount dirs but
# can't seed content into them.
#
# The container starts a workspace (M01 `uxlvmu4n`): the runtime `workspace`
# directory is mounted as WORKSPACE_DIR, the root of the workspace's
# repository. It is seeded from docker/environments/<env-name>/seed/workspace/
# when that exists, or left empty: the container's start creates the
# repository and the workspace itself (`--yes --init-repo`).
#
# Safe to re-run: a workspace directory that already exists is left alone.
# --reset wipes and reseeds both modes for the given environment.

ENV_NAME="default"
RESET=0

for arg in "$@"; do
  case "$arg" in
    --reset) RESET=1 ;;
    -*) echo "Usage: $0 [env-name] [--reset]" >&2; exit 1 ;;
    *)  ENV_NAME="$arg" ;;
  esac
done

cd "$(dirname "$0")/.."

# Ensure AGENT_ADAPTERS_DIR/AGENT_CHAT_DIR default to the sibling checkouts
# of the MAIN repo root (not this checkout's cwd), so `docker compose build
# app-local` resolves correctly from inside a git worktree too. Only
# appends if the key is absent — never overwrites a value already set.
MAIN_ROOT="$(cd "$(git rev-parse --git-common-dir)/.." && pwd)"
SIBLINGS_DIR="$(dirname "$MAIN_ROOT")"
ensure_env_default() {
  if [ -f .env ] && grep -q "^$1=" .env; then
    return
  fi
  # .env may exist without a trailing newline — appending blindly would
  # otherwise concatenate onto whatever key was last in the file.
  if [ -s .env ] && [ -n "$(tail -c1 .env)" ]; then
    printf '\n' >> .env
  fi
  printf '%s=%s\n' "$1" "$2" >> .env
}
ensure_env_default AGENT_ADAPTERS_DIR "$SIBLINGS_DIR/agent-adapters"
ensure_env_default AGENT_CHAT_DIR "$SIBLINGS_DIR/agent-chat"

ENV_DIR="docker/environments/$ENV_NAME"
SEED_WORKSPACE="$ENV_DIR/seed/workspace"

# The old seed layout would be mounted as WORKSPACE_DIR/project and refused by
# the container with LEGACY_PROJECT_MOUNT — say so here instead.
if [ -d "$ENV_DIR/seed/project" ]; then
  echo "WARNING: $ENV_DIR/seed/project is the old layout — move the repository root's content to $SEED_WORKSPACE" >&2
fi

for MODE in registry local; do
  WORKSPACE_DIR="$ENV_DIR/runtime/$MODE/workspace"
  DATA_DIR="$ENV_DIR/runtime/$MODE/data"

  if [ "$RESET" = "1" ]; then
    echo "[$MODE] --reset: wiping runtime state for env '$ENV_NAME'"
    rm -rf "$WORKSPACE_DIR" "$DATA_DIR"
  fi

  mkdir -p "$DATA_DIR"

  if [ -d "$WORKSPACE_DIR" ]; then
    echo "[$MODE] workspace already provisioned — leaving as-is"
  elif [ -d "$SEED_WORKSPACE" ]; then
    echo "[$MODE] seeding workspace from $SEED_WORKSPACE"
    mkdir -p "$(dirname "$WORKSPACE_DIR")"
    cp -R "$SEED_WORKSPACE" "$WORKSPACE_DIR"
  else
    echo "[$MODE] no seed at $SEED_WORKSPACE — creating an empty workspace directory"
    mkdir -p "$WORKSPACE_DIR"
  fi
done

echo "Environment '$ENV_NAME' ready."
if [ "$ENV_NAME" != "default" ]; then
  echo "Run with: C4S_ENV=$ENV_NAME docker compose up ..."
fi
