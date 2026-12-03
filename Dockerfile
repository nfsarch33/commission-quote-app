# syntax=docker/dockerfile:1
# Two stages: build with the development dependencies, then run with only what the app needs.
# One image, two entry points: the BFF (default) and the mock vendor (`node dist/vendor/server.js`).

FROM node:24.18.0-alpine AS build
WORKDIR /app
# The lock file is the only source of versions.
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:24.18.0-alpine AS runtime
ENV NODE_ENV=production \
    BFF_PORT=3000 \
    WEB_DIST_DIR=/app/dist/web
WORKDIR /app
# The base image ships a non-root `node` user; the app never runs as root.
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
USER node
EXPOSE 3000
# Liveness for the platform: the same path the load balancer probes.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/bff/server.js"]
