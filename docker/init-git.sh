#!/usr/bin/env bash
set -euo pipefail

# 2.1.111 (M01 `uxlvmu4n`): a project must lie in a git repository, so the
# container's entrypoint runs this script BEFORE it registers PROJECT_DIR as a
# workspace project. When the directory is not inside a git work tree it gets
# its own repository: branch `main`, a local author identity, one initial
# commit, no remote. A directory already inside a work tree is left untouched.
#
# A host-repo subdirectory mounted into the container does not see the host's
# repository, so it gets a nested repository of its own here; the app's
# commits go there, not to the host's repository.
#
# Also runnable by hand:
#
#   docker exec <container> init-git.sh
#   docker compose exec app-registry init-git.sh
#
# Idempotent: a no-op when $PROJECT_DIR already lies in a git work tree.

PROJECT_DIR="${PROJECT_DIR:-/workspace/project}"
GIT_AUTHOR_NAME="${GIT_AUTHOR_NAME:-claude4spec Docker}"
GIT_AUTHOR_EMAIL="${GIT_AUTHOR_EMAIL:-docker@claude4spec.test}"

mkdir -p "$PROJECT_DIR"

# A project bind-mounted from the host belongs to another uid than the
# container's root; git >= 2.35.2 would refuse it as «dubious ownership» (the
# work-tree check below would read false and `git symbolic-ref` would die).
# The image trusts every directory system-wide (`safe.directory '*'` in the
# Dockerfile), so nothing is configured here — the script never touches a
# user's global git config when it is run outside the container.

if [ "$(git -C "$PROJECT_DIR" rev-parse --is-inside-work-tree 2>/dev/null || true)" = "true" ]; then
  echo "$PROJECT_DIR already lies in a git repository — nothing to do."
  exit 0
fi

cd "$PROJECT_DIR"
git init -q
# `git init -b` needs git >= 2.28; pointing HEAD at main works on every version.
git symbolic-ref HEAD refs/heads/main
git config user.name "$GIT_AUTHOR_NAME"
git config user.email "$GIT_AUTHOR_EMAIL"
git add -A
git -c commit.gpgsign=false commit -q --no-verify --allow-empty -m "Initial commit"
echo "Initialized git repo at $PROJECT_DIR (branch main)."
