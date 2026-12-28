# Build context is the repo root (npm workspaces share a single lockfile),
# so this is built with:
#   docker build -f apps/backend/Dockerfile -t bridge-backend .
# The Xray binary: one pin for the whole repository (worker/Dockerfile carries the same line; scripts/xray-config-check.mjs fails if they differ and
# validates the configs both builders emit against exactly this image). Bump tag and digest together; Dependabot's docker updater does.
FROM ghcr.io/xtls/xray-core:26.12.22@sha256:79bff179bca033e4ffd65b44ff194561330e1514ebf55a9da44aadd6a195afb7 AS xray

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

# What production runs, and nothing else (S9, #1383). The builder above installed every workspace with its devDependencies to reach dist/ — esbuild and its
# Go binary (Trivy: a CRITICAL in its Go stdlib), the compilers, the linters — and the frontend's own packages (the markdown chain, ~hundreds of
# modules a backend never loads, with two high advisories of their own). The runtime image takes node_modules from here instead: the backend workspace's
# production dependencies and the root's, from the same lockfile.
FROM node:26-alpine AS deps
WORKDIR /app
RUN npm install -g npm@11
COPY package.json package-lock.json ./
COPY apps/backend/package.json apps/backend/package.json
COPY apps/frontend/package.json apps/frontend/package.json
RUN npm ci --omit=dev --workspace=backend --include-workspace-root
# Guarantees the path exists below even when npm hoists every backend dep to
# the root node_modules and leaves nothing to nest here.
RUN mkdir -p apps/backend/node_modules

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production
# Alpine publishes a security fix to its repositories before the official image is rebuilt on it (Trivy, #1383: OpenSSL
# 3.5.9 -> 3.5.10 sat in the repositories while node:26-alpine still shipped r0). Take what the repositories have now; the nightly Trivy scan
# says when this stops being enough.
RUN apk upgrade --no-cache

# The runtime runs `node apps/backend/dist/main` and nothing else (migrations run inside the process, `migrationsRun: true`), so npm has no job here,
# and its own bundled tar (usr/local/lib/node_modules/npm/node_modules/tar) is what Trivy keeps flagging, with fixes npm cannot take yet (see
# .trivyignore). No npm, no finding, a smaller image.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
 && ! command -v npm

COPY --from=deps /app/package.json ./package.json
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/backend/package.json ./apps/backend/package.json
COPY --from=deps /app/apps/backend/node_modules ./apps/backend/node_modules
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
