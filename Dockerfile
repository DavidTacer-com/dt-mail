# syntax=docker/dockerfile:1
# One build, three images: web, api, worker (TASK-003, ADR-017).
# Build: docker build --target <web|api|worker> --build-arg GIT_SHA=<sha> -t dt-mail-<app>:<sha> .

# node:22.23.5-alpine3.24 = node@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a
ARG NODE_IMAGE=node:22.23.5-alpine3.24

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    NEXT_TELEMETRY_DISABLED=1 \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo

# Dependencies: this layer changes only when the lockfile changes.
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# Optional build secret "ca": extra CA bundle for builds behind a TLS-inspecting proxy (not used in CI).
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi \
 && pnpm fetch

FROM deps AS build
COPY . .
# `pnpm deploy` resolves the production subset again, so this step may reach the registry (store cache first).
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    --mount=type=secret,id=ca,required=false \
    if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi \
 && pnpm install --frozen-lockfile --offline \
 && pnpm build \
 && pnpm --filter @dt-mail/api deploy --prod --legacy /out/api \
 && pnpm --filter @dt-mail/worker deploy --prod --legacy /out/worker

# Shared settings of the three runtime images. App files stay root-owned; the process runs as `node` and cannot
# modify them.
FROM ${NODE_IMAGE} AS runtime
ARG GIT_SHA=local
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    DT_GIT_SHA=${GIT_SHA}
LABEL org.opencontainers.image.source="https://github.com/DavidTacer-com/dt-mail" \
      org.opencontainers.image.revision="${GIT_SHA}"
WORKDIR /app
STOPSIGNAL SIGTERM
USER node

FROM runtime AS api
COPY --from=build /out/api /app
COPY infra/prod/compose.yml /app/deploy/compose.yml
ENV PORT=3001
EXPOSE 3001
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3001/api/v1/health || exit 1
CMD ["node", "dist/main.js"]

FROM runtime AS worker
COPY --from=build /out/worker /app
ENV DT_WORKER_HEALTH_PORT=3002
EXPOSE 3002
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3002/healthz || exit 1
CMD ["node", "dist/main.js"]

FROM runtime AS web
COPY --from=build /repo/apps/web/.next/standalone /app
COPY --from=build /repo/apps/web/.next/static /app/apps/web/.next/static
COPY --from=build /repo/apps/web/public /app/apps/web/public
ENV PORT=3000 \
    HOSTNAME=0.0.0.0
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "apps/web/server.js"]
