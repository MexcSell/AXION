# AXION dependency image (fast deploy, 2026-11-30): the base image, OS packages, the pinned Claude CLI and the lockfile
# installs; no candidate file but the four package*.json files. Built by the Guard (effects-docker.ts build(); legacy builder)
# WITH a network, and only when its cache key has no image yet:
#   docker build -f evolve/docker/deps.Dockerfile -t <p>-build:deps-<key> .
# <key> = sha256 of this file, server/ and web/ package.json + package-lock.json, and the UTC ISO week (depsCacheKey), so a
# lockfile change rebuilds it at once and the OS packages and the CLI are fetched fresh at least once a week. Before this file
# existed the same stage was rebuilt on every deploy: Docker 29's containerd image store keeps no intermediate images, so
# the legacy builder never found a cache hit (~45 s per build).
FROM node:24-bookworm-slim

# curl/iproute2 (ss)/procps for health checks and the browser-check script; git for the contract test that diffs against a base commit
# (the repository's git dir is mounted read-only at run time, never copied in). safe.directory: that mount is owned by another uid.
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl iproute2 procps git ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && git config --system --add safe.directory '*'
# the chat model runs the Claude CLI (server/src/cloud/claude-cli.ts finds `claude` on PATH); pinned to the host's version
# (found missing in the T8 dry run: without it the live slot has no cloud model and the GM chat never answers)
RUN npm install -g --no-audit --no-fund @anthropic-ai/claude-code@2.1.325 && npm cache clean --force && claude --version

WORKDIR /app

# dependency layers (root-owned): cached on package*.json only
COPY server/package.json server/package-lock.json server/
RUN cd server && npm ci --no-audit --no-fund && npm cache clean --force
COPY web/package.json web/package-lock.json web/
RUN cd web && npm ci --no-audit --no-fund && npm cache clean --force
