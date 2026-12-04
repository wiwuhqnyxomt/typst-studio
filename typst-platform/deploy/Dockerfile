# Multi-stage Dockerfile for Typst Platform on OCI Free Tier (Arm64 / AMD)
FROM node:22-alpine AS builder

WORKDIR /app

# Install bun from official image
COPY --from=oven/bun:1-alpine /usr/local/bin/bun /usr/local/bin/bun

# Copy workspace configuration and package manifests
COPY package.json bun.lock ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/backend/package.json ./packages/backend/
COPY packages/frontend/package.json ./packages/frontend/

# Install dependencies
RUN bun install --frozen-lockfile

# Copy packages source
COPY packages/ ./packages/

# Build shared library, frontend application, and backend engine
RUN bun --filter @typst/shared build
RUN bun --filter @typst/frontend build
RUN bun --filter @typst/backend build

# Production runner image (ultra-lean Alpine)
FROM oven/bun:1-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8070
ENV AUTH_DB=/data/typst.db
ENV AUTH_DATA_DIR=/data/auth
ENV TYPST_DATA_DIR=/data/editor

# The server runs on Bun; its memory is bounded by the container's limit (MEMORY_LIMIT in
# docker-compose.yml), not by a heap flag. Measured, it holds about 100 MB with ten thousand
# sessions open and 150-250 MB under a load that fills a core.

RUN apk add --no-cache pandoc

# Copy production artifacts
COPY --from=builder /app/package.json ./
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/packages/shared/package.json ./packages/shared/
COPY --from=builder /app/packages/frontend/dist ./packages/frontend/dist
COPY --from=builder /app/packages/frontend/package.json ./packages/frontend/
COPY --from=builder /app/packages/backend/dist ./packages/backend/dist
COPY --from=builder /app/packages/backend/package.json ./packages/backend/
# The setup and reset pages are served from here at run time (auth/routes/system.ts)
COPY --from=builder /app/packages/backend/public ./packages/backend/public
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/backend/node_modules ./packages/backend/node_modules

# Ensure data persistence directories exist and drop root privileges
RUN mkdir -p /data/editor /data/auth && addgroup -S app && adduser -S -G app app && chown -R app:app /data /app
USER app
RUN mkdir -p /data/editor /data/auth

EXPOSE 8070

# Health check endpoint
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:8070/health || exit 1

CMD ["bun", "packages/backend/dist/server.js"]
