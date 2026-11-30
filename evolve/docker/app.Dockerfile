# AXION app image (evolve step 1): one image per commit, run as a slot with `node evolve/slot/entry.mjs`.
# No .env and no data ever enter the image (.dockerignore); the slot gets its settings from the environment at run time.
#
# Built by the Guard (effects-docker.ts build(); legacy builder, DOCKER_BUILDKIT=0) on the dependency image:
#   0. with network, only when <p>-build:deps-<key> is missing: deps.Dockerfile (the base image, OS packages, the pinned
#      Claude CLI and the lockfile installs; no candidate file but the lockfiles, so no candidate code runs with a network).
#   1. no network:    docker build --network none -f evolve/docker/app.Dockerfile --build-arg DEPS_IMAGE=<p>-build:deps-<key>
#                       --build-arg AXION_COMMIT=<sha> -t <p>-app:<tag> .
#      FROM the dependency image itself (no stage is rebuilt here, nothing needs a network). The candidate tree is copied in
#      and the web build (which runs the candidate's vite.config.ts) runs without any network.
# /app is owned by root: the build runs as the Guard's worker user (R31: AXION_BUILD_UID/GID = axion-ws) and can write only
# web/dist and web/node_modules/.vite-temp, so candidate build code cannot rewrite tests, scripts or node_modules in the
# image it is then judged by.
ARG DEPS_IMAGE=axion-build:deps
FROM ${DEPS_IMAGE}
# R31: the uid:gid the candidate's web build runs as: the Guard passes its worker user (axion-ws, a non-login system user,
# looked up at run time); never the image's node (uid 1000 is a login account on the host). Declared here only, never in
# deps.Dockerfile, so the dependency image is the same for every build user. The default (65534 = nobody) resolves to no login account either.
ARG AXION_BUILD_UID=65534
ARG AXION_BUILD_GID=65534
# the repo tree (server/, web/, shared/, evolve/, ...); server tests read web/src, so everything not ignored comes in (root-owned)
COPY . .
# the only paths the build user can write: the web build output, and the dir vite bundles vite.config.ts into (vite preview
# writes it again at start, as the run-time uid: --user <axion uid>)
RUN rm -rf web/dist web/node_modules/.vite-temp \
 && mkdir web/dist web/node_modules/.vite-temp \
 && chown "$AXION_BUILD_UID:$AXION_BUILD_GID" web/dist && chmod 1777 web/node_modules/.vite-temp
USER ${AXION_BUILD_UID}:${AXION_BUILD_GID}
# HOME: the build uid has no passwd entry in the image (npm's cache and logs go to the world-writable /tmp)
# S4-R33 I2: web/package.json's build (tsc, then vite build), with the protected config named: vite would otherwise pick a
# sibling vite.config.js/.mjs first (and drop the CSP of web/vite.config.ts). No npm: nothing reads a project .npmrc here
RUN cd web && HOME=/tmp node node_modules/typescript/bin/tsc --noEmit -p . && HOME=/tmp node node_modules/vite/bin/vite.js build --config vite.config.ts
# a neutral default user (nobody); every container of this image is started with --user (slots, boot, migrate: axion;
# the runner's typecheck: axion-ws; the mission CLI: axion)
USER 65534:65534

# last, so a new commit never invalidates the layers above
ARG AXION_COMMIT
ENV AXION_COMMIT=$AXION_COMMIT

EXPOSE 4190
CMD ["node", "evolve/slot/entry.mjs"]
