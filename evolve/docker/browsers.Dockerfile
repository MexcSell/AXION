# AXION browser image (fast deploy, 2026-11-30): Playwright's Chromium and its OS libraries on the dependency image
# (deps.Dockerfile). No candidate file. Built by the Guard WITH a network, only when its cache key has no image yet:
#   docker build -f evolve/docker/browsers.Dockerfile --build-arg DEPS_IMAGE=<p>-build:deps-<key> -t <p>-build:browsers-<key2> .
# <key2> = sha256 of the dependency key and this file (browsersCacheKey). It was the browsers stage of checks.Dockerfile,
# rebuilt on every deploy (~55 s, 1.28 GB) because the legacy builder found no cache in Docker 29's containerd store.
ARG DEPS_IMAGE=axion-build:deps
FROM ${DEPS_IMAGE}
USER root
# a world-readable browser dir, so any run-time uid can launch it; --with-deps installs Chromium's OS libraries
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN cd web && npx playwright install --with-deps chromium \
 && rm -rf /var/lib/apt/lists/* \
 && chmod -R a+rX /ms-playwright
