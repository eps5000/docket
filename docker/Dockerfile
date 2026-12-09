# syntax=docker/dockerfile:1
# Docket: one container, one process, one port (BUILD_SPEC §2).
# Build from the repository root:  docker build -f docker/Dockerfile .

ARG NODE_IMAGE=node:22-bookworm-slim

# ---- build: install the workspace, build shared, server and web ----
FROM ${NODE_IMAGE} AS build
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true
RUN npm install --global --no-fund --no-audit pnpm@9.15.0
WORKDIR /src

# Manifests first, so the dependency layer is cached until they change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY web/package.json web/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store

COPY shared/ shared/
COPY server/ server/
COPY web/ web/
# The Help articles and the Workflow notes starter, bundled into the web build
# (BUILD_SPEC §5.17, §5.18).
COPY docs/help/ docs/help/
COPY docs/templates/WORKFLOW-starter.md docs/templates/WORKFLOW-starter.md
ARG DOCKET_VERSION=0.0.0-local
ENV VITE_DOCKET_VERSION=$DOCKET_VERSION
RUN pnpm -r build

# A self-contained server with production dependencies only.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter @docket/server deploy --prod --store-dir /pnpm/store /out/server

# The release manifest (DKT-100 FR-014, FR-015; docs/RELEASING.md): the version and
# commit come from the image workflow (git describe; .git isn't in the context), the
# migration and tool counts from this build. A local build is 0.0.0-local.
COPY scripts/release-manifest.mjs scripts/release-manifest.mjs
ARG DOCKET_VERSION=0.0.0-local
ARG DOCKET_COMMIT=unknown
RUN node scripts/release-manifest.mjs manifest --version "$DOCKET_VERSION" \
      --commit "$DOCKET_COMMIT" --out /out/release.json

# ---- runtime ----
FROM ${NODE_IMAGE} AS runtime
# The port defaults to 7420 (server/src/config.ts). It isn't set here, so an old
# TASKLITE_PORT still works until it is renamed (B28).
ENV NODE_ENV=production

# No git (B76; BUILD_SPEC §5.35): every git read is made by the helper on the host.

RUN groupadd --system --gid 10001 docket \
 && useradd --system --uid 10001 --gid docket --home-dir /app --no-create-home \
      --shell /usr/sbin/nologin docket \
 && mkdir -p /data \
 && chown docket:docket /data

WORKDIR /app
COPY --from=build --chown=root:root /out/server /app/server
COPY --from=build --chown=root:root /src/web/dist /app/web/dist
# The sample seed's data (BUILD_SPEC §8), read by DOCKET_SEED=sample and
# `docket seed sample`. The loader finds it at /app/design.
COPY --chown=root:root design/sample-data.json /app/design/sample-data.json
# The agent files (BUILD_SPEC §5.17): loaded into the bundled layer at startup
# from /app/skills/<name>/SKILL.md and /app/docs/templates/AGENTS-docket.md, and the
# onboarding guide (agent file guide:onboarding; decision 31) from ONBOARDING-guide.md.
COPY --chown=root:root skills/ /app/skills/
COPY --chown=root:root docs/templates/AGENTS-docket.md /app/docs/templates/AGENTS-docket.md
COPY --chown=root:root docs/templates/ONBOARDING-guide.md /app/docs/templates/ONBOARDING-guide.md
# The kit's templates (DKT-60 FR-201): bundled agent files template:workflow,
# template:constitution, template:agents-paragraph and template:reconciliation.
COPY --chown=root:root docs/templates/WORKFLOW-starter.md /app/docs/templates/WORKFLOW-starter.md
COPY --chown=root:root docs/templates/CONSTITUTION-starter.md /app/docs/templates/CONSTITUTION-starter.md
COPY --chown=root:root docs/templates/AGENTS-paragraph.md /app/docs/templates/AGENTS-paragraph.md
COPY --chown=root:root docs/templates/RECONCILIATION.md /app/docs/templates/RECONCILIATION.md

# What this image is (FR-014): read by server/src/version.ts as APP_VERSION. It holds
# no digest; the GitHub Release copy adds it after the push.
COPY --from=build --chown=root:root /out/release.json /app/release.json
ARG DOCKET_VERSION=0.0.0-local
LABEL org.opencontainers.image.version=$DOCKET_VERSION

# `docket owner-key | agent-token | seed sample` (BUILD_SPEC §3, MCP_SPEC §11).
RUN printf '#!/bin/sh\nexec node /app/server/dist/cli/index.js "$@"\n' > /usr/local/bin/docket \
 && chmod 755 /usr/local/bin/docket

USER docket
# A new named volume copies this directory, so /data starts owned by docket.
VOLUME ["/data"]
EXPOSE 7420

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.DOCKET_PORT||process.env.TASKLITE_PORT||7420)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

CMD ["node", "server/dist/index.js"]
