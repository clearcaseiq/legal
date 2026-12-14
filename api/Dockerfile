FROM node:20-alpine AS base
# openssl is required for Prisma to detect the OpenSSL version and load the
# correct query engine (linux-musl-openssl-3.0.x) on Alpine.
# ffmpeg is used to sample frames from uploaded evidence videos for Rekognition
# relevance validation (see api/src/lib/evidence-vision.ts analyzeVideoRelevance).
RUN apk add --no-cache libc6-compat openssl ffmpeg
WORKDIR /repo
RUN corepack enable

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml* .npmrc ./
COPY api/package.json ./api/package.json
RUN pnpm install --frozen-lockfile

FROM base AS builder
COPY --from=deps /repo/node_modules ./node_modules
COPY --from=deps /repo/api/node_modules ./api/node_modules
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml* turbo.json* ./
COPY api ./api
WORKDIR /repo/api
RUN pnpm prisma generate
RUN pnpm build

FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4000

# Build provenance, surfaced on the admin System Status page. Declared in the
# runner stage only so changing it does not invalidate the dependency or build
# layers. Both are optional; unset just reads as "unknown".
ARG GIT_COMMIT=""
ARG BUILD_TIME=""
ENV GIT_COMMIT=$GIT_COMMIT
ENV BUILD_TIME=$BUILD_TIME

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nodejs

COPY --from=builder /repo/api/dist ./dist
COPY --from=builder /repo/api/prisma ./prisma
COPY --from=builder /repo/api/package.json ./package.json
COPY --from=builder /repo/api/docker-entrypoint.sh ./docker-entrypoint.sh
# Curated public-domain SOL authority used when ML retrieval is cold.
COPY --from=builder /repo/api/data ./data
# Operational scripts (data imports, audits, backfills) are run with `docker exec`
# against a live container, so they have to ship in the runtime image. They are
# TypeScript and executed via tsx, which is present because the copied
# node_modules is a full install rather than a production-only one.
#
# src/ comes along because the scripts import helpers from it by source path
# (`../src/lib/...`) rather than from the compiled dist/. tsx transpiles those on
# demand, so only the modules a given script actually reaches get loaded.
COPY --from=builder /repo/api/scripts ./scripts
COPY --from=builder /repo/api/src ./src
COPY --from=builder /repo/node_modules ../node_modules
COPY --from=builder /repo/api/node_modules ./node_modules

RUN mkdir -p uploads && chown nodejs:nodejs uploads
RUN chmod +x ./docker-entrypoint.sh

USER nodejs

EXPOSE 4000

# The entrypoint runs a non-destructive `prisma db push` to keep the DB in sync
# with schema.prisma, then execs `node dist/index.js`. We invoke via `sh` so the
# script works regardless of file mode / line endings. Node is run directly (not
# `pnpm start`) so the runtime never invokes corepack/pnpm.
CMD ["sh", "./docker-entrypoint.sh"]
