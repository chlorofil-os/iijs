# One image, two shapes: `api` runs web, migrations and commands; `api-render` adds the Chromium the worker prints with.
FROM node:24-bookworm-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/calc-core/package.json packages/calc-core/
COPY packages/domain-types/package.json packages/domain-types/
RUN npm ci --no-audit --no-fund
# OPS-12 SBOM (doc 20 §9): the npm packages this image runs and bundles, CycloneDX, read from the lockfile.
COPY deploy/sbom.mjs /sbom.mjs
RUN node /sbom.mjs package-lock.json > /sbom.cdx.json
COPY . .
RUN npm run build -w apps/web && npm run build -w apps/api

FROM node:24-bookworm-slim AS modules
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/calc-core/package.json packages/calc-core/
COPY packages/domain-types/package.json packages/domain-types/
RUN npm ci --omit=dev --no-audit --no-fund -w apps/api -w packages/calc-core

FROM node:24-bookworm-slim AS api
# OCI labels (OPS-12): publish.sh passes the commit; the registry tag and the signed digest name the same commit.
ARG REVISION=unknown
LABEL org.opencontainers.image.title="calc-v2-api" org.opencontainers.image.revision="${REVISION}" \
  org.opencontainers.image.description="calc-v2 web process, migrations and commands"
ENV NODE_ENV=production HTTP_HOST=0.0.0.0 HTTP_PORT=3000 WEB_ROOT=/app/web
WORKDIR /app
COPY --from=modules /app ./
COPY --from=build /src/apps/api/dist apps/api/dist
COPY --from=build /src/apps/web/dist web
COPY --from=build /sbom.cdx.json sbom.cdx.json
COPY apps/api/scripts apps/api/scripts
COPY apps/api/db apps/api/db
COPY specs/reference/tariff-2022-23-seed.json specs/reference/
RUN mkdir -p /data/storage && chown node:node /data/storage
USER node
HEALTHCHECK --interval=10s --timeout=4s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.HTTP_PORT+'/readyz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["node", "--enable-source-maps"]
CMD ["apps/api/dist/main.mjs", "--role", "web"]

FROM node:24-bookworm-slim AS chromium
RUN apt-get update && apt-get install -y --no-install-recommends chromium && rm -rf /var/lib/apt/lists/*

FROM chromium AS api-render
ARG REVISION=unknown
LABEL org.opencontainers.image.title="calc-v2-api-render" org.opencontainers.image.revision="${REVISION}" \
  org.opencontainers.image.description="calc-v2 worker, with the Chromium it prints with"
ENV NODE_ENV=production HTTP_HOST=0.0.0.0 HTTP_PORT=3000 PDF_CHROMIUM_PATH=/usr/bin/chromium
WORKDIR /app
COPY --from=api /app ./
COPY --from=api --chown=node:node /data /data
USER node
HEALTHCHECK --interval=10s --timeout=4s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.HTTP_PORT+'/readyz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["node", "--enable-source-maps"]
CMD ["apps/api/dist/main.mjs", "--role", "worker"]
