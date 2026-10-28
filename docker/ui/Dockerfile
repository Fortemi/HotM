# HotM UI — multi-stage Docker image
#
# Build stage:  compiles the React SPA
# Serve stage: nginx unprivileged serves the static dist on 8080
#
# Runtime config: set VITE_API_BASE_URL when starting the container.
# The entrypoint rewrites /usr/share/nginx/html/env-config.js so the
# browser picks up the correct API base URL via window.__RUNTIME_CONFIG__.
#
# Example:
#   docker build --build-arg VERSION=2026.2.0 -t hotm-ui .
#   docker run -e VITE_UI_MODE=static -p 8080:8080 hotm-ui

# ---------------------------------------------------------------------------
# Stage 1 — build
# ---------------------------------------------------------------------------
FROM --platform=$BUILDPLATFORM node:22.23.4-bookworm-slim@sha256:de170b39439eb0e5a3444ad7d60b015614a381e10fecae2e30ec9e735122f38d AS builder

# Release labels belong to the runtime stage so they do not invalidate npm layers.
WORKDIR /build

# Install deps first (layer cache)
COPY ui/package*.json ./
RUN npm ci

# Copy source and build
COPY ui/ .
RUN npm run build

# ---------------------------------------------------------------------------
# Stage 2 — serve
# ---------------------------------------------------------------------------
FROM nginx/nginx-unprivileged:stable-alpine@sha256:517607ae849a46afbd400616a783e4ead0290f52d20ccc0618ccea1a49362474 AS runtime

ARG GIT_SHA=unknown
ARG BUILD_DATE=unknown
ARG VERSION=dev

# OCI image labels
LABEL org.opencontainers.image.title="HotM UI" \
      org.opencontainers.image.description="Hall of the Mind — React SPA served via nginx" \
      org.opencontainers.image.source="https://github.com/Fortemi/HotM" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${GIT_SHA}" \
      org.opencontainers.image.created="${BUILD_DATE}"

# Static build output
COPY --from=builder /build/dist /usr/share/nginx/html

# SPA routing + gzip config
COPY docker/ui/nginx.conf /etc/nginx/conf.d/default.conf

# Runtime env-config injection (runs before nginx starts)
COPY --chmod=755 docker/ui/entrypoint.sh /docker-entrypoint.d/40-env-config.sh

EXPOSE 8080
