# Build context is the repo root (npm workspaces share a single lockfile),
# so this is built with:
#   docker build -f apps/backend/Dockerfile -t bridge-backend .
# The Xray binary: one pin for the whole repository (worker/Dockerfile carries the same line; scripts/xray-config-check.mjs fails if they differ and
# validates the configs both builders emit against exactly this image). Bump tag and digest together; Dependabot's docker updater does.
FROM ghcr.io/xtls/xray-core:26.11.9@sha256:9812e382e229e9ed63fd179bf1a4e3fe244c12ff3ae4fd8128745d79c87575ab AS xray

FROM node:26-alpine AS builder
WORKDIR /app
# node:22-alpine bundles npm 10.9.8, which has a bug resolving nested
# optionalDependencies (e.g. vitest's own esbuild copy) that makes npm ci
# wrongly reject platform packages with EBADPLATFORM. npm 11+ fixes it.
RUN npm install -g npm@11

COPY package.json package-lock.json ./
COPY apps/backend/package.json apps/backend/package.json
COPY apps/frontend/package.json apps/frontend/package.json
RUN npm ci

COPY apps/backend apps/backend
RUN npm run build -w backend
# Only what production runs (S9): devDependencies — esbuild and its Go binary (Trivy: a CRITICAL in its Go stdlib), the compilers, linters and test
# runners — were needed to reach dist/ above and have no business in the runtime image, which copies this node_modules out. The worker image
# prunes the same way.
RUN npm prune --omit=dev
# Guarantees the path exists below even when npm hoists every backend dep to
# the root node_modules and leaves nothing to nest here.
RUN mkdir -p apps/backend/node_modules

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/apps/backend/package.json ./apps/backend/package.json
COPY --from=builder /app/apps/backend/node_modules ./apps/backend/node_modules
COPY --from=builder /app/apps/backend/dist ./apps/backend/dist

# Nest's loadPackage() swallows the real error and only ever logs "package is
# missing" at runtime, which is useless for diagnosing why. Fail the build
# instead, with the real stack trace, if any prod dependency can't load from
# exactly the node_modules this image ships. Resolved from apps/backend, same
# as dist/main.js itself, not from /app — class-validator nests one level in.
RUN cd apps/backend && node -e "require('class-validator'); require('class-transformer'); require('validator'); console.log('deps ok')"

# bridge's own VPN tunnel (tunnel/): an Xray client built from the active connection of the VPN page, so Telegram and GitHub follow it.
# One static binary from the official image (multi-arch), pinned by tag AND digest in the `xray` stage at the top (S9). Without it the tunnel is simply off.
COPY --from=xray /usr/local/bin/xray /usr/local/bin/xray

EXPOSE 3000
CMD ["node", "apps/backend/dist/main"]
