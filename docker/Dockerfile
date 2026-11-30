# syntax=docker/dockerfile:1.7

# Test-environment image for claude4spec.
#
# DEPS_MODE=registry (default) — installs @inharness-ai/agent-adapters and
#   @inharness-ai/agent-chat from npm, matching a real release.
# DEPS_MODE=local — installs those two packages from the sibling checkouts
#   next to this repo (../agent-adapters, ../agent-chat), so proposed
#   uncommitted changes to the agent runtime can be tested end-to-end. Build
#   with `docker/build.sh local`, which wires up the required named build
#   contexts (`--build-context agent-adapters=... agent-chat=...`).

ARG NODE_VERSION=22
ARG DEPS_MODE=registry
ARG AGENT_ADAPTERS_VERSION=^0.9.13
ARG AGENT_CHAT_VERSION=^0.3.4

FROM node:${NODE_VERSION}-bookworm-slim AS base
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

# ---- deps: published npm versions ----
FROM base AS deps-registry
ARG AGENT_ADAPTERS_VERSION
ARG AGENT_CHAT_VERSION
COPY package.json ./
# package-lock.json pins these two as local symlinks ("link": true,
# resolved: "../agent-adapters") — npm keeps honoring that stale link entry
# (installing it as a dangling symlink) even after package.json is rewritten
# to a registry semver range, unless the lockfile is dropped first so npm
# resolves the whole tree fresh from the (rewritten) package.json.
# Matched on the DEPENDENCY KEY, not on the `file:` value it used to hold.
# The committed form is a registry range (see deps-local below for why), so a
# `s#file:../agent-adapters#…#` rewrite silently matches nothing and the
# AGENT_ADAPTERS_VERSION build-arg — the whole point of this stage, and what
# env-runner's `registry` mode passes to pin a library version — is ignored in
# favour of whatever range happens to be committed. Keying on the name covers
# both forms.
#
# npm is upgraded before the install here too. The `edgesOut` crash below was
# read as a `file:`-only failure when deps-local first hit it; it is not. npm
# 10.9.8 — what node:22-bookworm-slim ships — also dies resolving the peer set
# of a plain REGISTRY tree (`idealTree:node_modules/vitest`), which took out
# every `registry`-mode environment as well, and looked like a bad library pin
# because it surfaced on the install that follows the rewrite.
#
# npm@11, the same version deps-local pins, and NOT a later one. npm 12 blocks
# a dependency's `install` script unless it is listed under `allowScripts`, so
# `better-sqlite3` installs without ever compiling its native addon. Nothing
# fails: the block is a `npm warn`, the build exits 0, and the image dies on
# first boot with "Could not locate the bindings file" from `context-cache`.
# A green build and a dead container is the worst failure shape available, and
# every future native dependency would reproduce it, so the version that runs
# install scripts is the one to hold.
RUN npm i -g npm@11 \
    && sed -i \
    -e "s#\"@inharness-ai/agent-adapters\": \"[^\"]*\"#\"@inharness-ai/agent-adapters\": \"${AGENT_ADAPTERS_VERSION}\"#" \
    -e "s#\"@inharness-ai/agent-chat\": \"[^\"]*\"#\"@inharness-ai/agent-chat\": \"${AGENT_CHAT_VERSION}\"#" \
    package.json \
    && npm install

# ---- deps: local sibling checkouts (proposed/uncommitted agent runtime code) ----
FROM base AS deps-local
COPY --from=agent-adapters . /agent-adapters
COPY --from=agent-chat . /agent-chat
COPY package.json ./
# The MIRROR of the rewrite in deps-registry, and for the same reason: the two
# stages disagree with the committed package.json, in opposite directions.
#
# A `file:../agent-adapters` dependency is a DEVELOPMENT state, not a committed
# one — the release commits rewrite it back to a registry range before publish
# (a published package cannot depend on a path), so what lands on `main` is
# always the semver. deps-local therefore cannot take package.json at its word:
# a plain `npm ci` here resolves the registry tarball and the two source trees
# copied above are installed nowhere, silently. That is not a mode that fails
# loudly — it is a mode that builds an image against the published library
# while claiming to test the local one, which is how DEPS_MODE=local came to
# look broken: an app commit needing an unpublished export failed to compile in
# `local` mode, the one mode that was supposed to supply it.
#
# npm is upgraded before the install. npm 10.9.x — what node:22-bookworm-slim
# ships — cannot resolve a `file:` dependency at all: it dies with `Cannot read
# properties of null (reading 'edgesOut')` before installing anything.
#
# This stage used to say the bug was invisible in `registry` mode because
# deps-registry never meets a `file:` dep. That was wrong, and the correction is
# worth keeping: the same crash later took out `registry` mode too, on the peer
# set of an ordinary tree (`idealTree:node_modules/vitest`), where it read as a
# bad library pin rather than as an npm bug. Both stages upgrade now; see
# deps-registry. Pinned rather than `npm@latest`: a build that resolves a
# different npm on each run is a build that can start failing without a commit.
#
# The lockfile is dropped rather than passed, exactly as deps-registry drops it:
# it pins whichever of the two forms was current when it was written, and npm
# keeps honoring that entry over a rewritten package.json.
RUN sed -i \
    -e "s#\"@inharness-ai/agent-adapters\": \"[^\"]*\"#\"@inharness-ai/agent-adapters\": \"file:/agent-adapters\"#" \
    -e "s#\"@inharness-ai/agent-chat\": \"[^\"]*\"#\"@inharness-ai/agent-chat\": \"file:/agent-chat\"#" \
    package.json \
    && npm i -g npm@11 \
    && npm install

FROM deps-${DEPS_MODE} AS deps

# Fail fast (at build time, not when a user opens agent chat) if the
# platform-specific optional native CLI binary didn't get installed — mirrors
# the resolution @anthropic-ai/claude-agent-sdk itself does at runtime
# (sdk.mjs), so a broken/stale install is caught here instead of surfacing
# later as "Native CLI binary ... not found" in the agent chat UI.
RUN node -e "\
const p = \`@anthropic-ai/claude-agent-sdk-\${process.platform}-\${process.arch}/claude\`; \
try { require.resolve(p); } \
catch { console.error('Missing native claude-agent-sdk binary: ' + p + ' — try rebuilding with --no-cache'); process.exit(1); }"

# ---- build ----
FROM deps AS build
COPY . .
RUN npm run build

# ---- runtime ----
FROM node:${NODE_VERSION}-bookworm-slim AS runtime-base
WORKDIR /app
# git — required at runtime by GitService (src/server/services/git.ts), the
# sole git shell-out in the server, for repo detection / commit-on-release /
# push-on-push.
RUN apt-get update && apt-get install -y --no-install-recommends \
    git \
    && rm -rf /var/lib/apt/lists/*
# 2.1.111 (M01 `uxlvmu4n`): a project must lie in a git repository. The
# container runs as root, and a project bind-mounted from the host belongs to
# another uid — git >= 2.35.2 would refuse it as «dubious ownership», so
# init-git.sh would die and the server's repository check would read it as
# PROJECT_NOT_IN_REPO. The container trusts every directory it is given.
RUN git config --system --add safe.directory '*'
ENV NODE_ENV=production \
    C4S_HOME=/data \
    PROJECT_DIR=/workspace/project \
    PORT=3000

COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
# The whole built dist/, including dist/plugins/<name>: built-in envelopes,
# both those built from source and the prebuilt ones (M13 `m13plenv`) that
# `npm run build` → `build:envelopes` copied there from the committed
# plugins/<name>/dist/. Narrowing this copy drops envelopes silently.
COPY --from=build /app/dist ./dist
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
COPY docker/init-git.sh /usr/local/bin/init-git.sh
RUN chmod +x /usr/local/bin/entrypoint.sh /usr/local/bin/init-git.sh

VOLUME ["/data", "/workspace"]
EXPOSE 3000
# 2.1.63 (M01 `uxlvmu4n`): the entrypoint is the only way to start the image.
# A start is configured through PORT, PUBLIC_URL, REMOTE_API_URL and
# PROJECT_DIR (the contract is documented in docker/entrypoint.sh) — never by
# overriding the entrypoint, and there is no CMD carrying start flags.
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]

FROM runtime-base AS runtime-registry

# In local mode, node_modules/@inharness-ai/{agent-adapters,agent-chat} are
# relative symlinks to /agent-adapters and /agent-chat (npm's usual handling
# of `file:` deps) — those targets, including their OWN node_modules, must
# also exist in the final image or Node's module resolution (which follows
# symlinks to their real path) fails at runtime.
FROM runtime-base AS runtime-local
COPY --from=build /agent-adapters /agent-adapters
COPY --from=build /agent-chat /agent-chat

FROM runtime-${DEPS_MODE} AS runtime
