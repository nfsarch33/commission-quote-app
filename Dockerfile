# syntax=docker/dockerfile:1
# Two stages: build with the development dependencies, then run with only what the app needs.
# One image, two entry points: the BFF (default) and the mock vendor (`node dist/vendor/server.js`).

FROM node:26.14.0-alpine AS build
WORKDIR /app
# The lock file is the only source of versions.
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:26.14.0-alpine AS runtime
ENV NODE_ENV=production \
    BFF_PORT=3000 \
    WEB_DIST_DIR=/app/dist/web
WORKDIR /app
# Patch OS packages and strip unused npm/corepack/yarn CLIs from the runtime image.
RUN apk upgrade --no-cache \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
              /usr/local/lib/node_modules/corepack /usr/local/bin/corepack /opt/yarn*
# The base image ships a non-root `node` user (uid/gid 1000); numeric UID satisfies K8s/Hadolint DL3066.
COPY --from=build --chown=1000:1000 /app/node_modules ./node_modules
COPY --from=build --chown=1000:1000 /app/dist ./dist
COPY --chown=1000:1000 package.json ./
USER 1000:1000
EXPOSE 3000
# Liveness for the platform: the same path the load balancer probes.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/bff/server.js"]
