ARG NODE_BUILD_IMAGE=public.ecr.aws/docker/library/node:24.22.3-bookworm@sha256:49f7adaf9f1574bc45c20ea317139b39a59d7e758d0e93745e112fd85cb42623
ARG NODE_WEB_IMAGE=public.ecr.aws/docker/library/node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530

FROM ${NODE_BUILD_IMAGE} AS dependencies
WORKDIR /workspace
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable pnpm
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
RUN pnpm --filter @devws/web... install --frozen-lockfile --ignore-scripts

FROM dependencies AS migrate
WORKDIR /workspace/apps/web
COPY apps/web/prisma.config.ts ./
COPY apps/web/src/lib/env/production.ts ./src/lib/env/
COPY apps/web/prisma/schema.prisma apps/web/prisma/db-target-guard.ts apps/web/prisma/postgres-time-zone.ts ./prisma/
COPY apps/web/prisma/migrations ./prisma/migrations
COPY apps/web/scripts/app-db-role.ts apps/web/scripts/self-host-runtime-role.ts ./scripts/
# Download the Prisma schema engine during the image build.
RUN ./node_modules/.bin/prisma --version
USER node
CMD ["sh", "-c", "./node_modules/.bin/prisma migrate deploy && exec node scripts/self-host-runtime-role.ts"]

FROM dependencies AS build
COPY tsconfig.base.json ./
COPY docs/getting-started.md docs/
COPY apps/web apps/web
COPY packages/contracts packages/contracts
RUN rm apps/web/scripts/admin-role.ts apps/web/scripts/admin-role-operation.ts
# Allow only public assets in the directory that the web image serves.
RUN mkdir -p apps/web/public \
    && blocked="$(find apps/web/public \( -name '.*' -o ! -type d \
      \( ! -type f -o ! \( -iname '*.avif' -o -iname '*.gif' -o -iname '*.ico' \
        -o -iname '*.jpeg' -o -iname '*.jpg' -o -iname '*.png' -o -iname '*.svg' \
        -o -iname '*.webp' -o -iname '*.otf' -o -iname '*.ttf' -o -iname '*.woff' \
        -o -iname '*.woff2' -o -iname '*.webmanifest' -o -iname '*.txt' \) \) \) \
      -print -quit)" \
    && test -z "$blocked" \
    || { echo "Remove unsupported files, hidden entries and links from apps/web/public before building." >&2; exit 1; }
RUN pnpm --filter @devws/web db:generate
ARG DEVWS_LOCAL_FONT_FIXTURE
RUN export CI=true NEXT_TELEMETRY_DISABLED=1 DEVWS_STANDALONE=1 \
    && if [ "$DEVWS_LOCAL_FONT_FIXTURE" = 1 ]; then \
      node apps/web/scripts/with-font-fixture.ts pnpm build; \
    else \
      pnpm build; \
    fi
# Copy the startup check and its runtime dependencies outside Next.js file tracing.
RUN cd apps/web \
    && mkdir -p /startup/node_modules \
    && cp --parents package.json scripts/validate-server-env.ts src/lib/env/server.ts src/lib/env/production.ts src/lib/env/mail.ts src/lib/env/billing.ts /startup \
    && cp -RL node_modules/server-only node_modules/zod /startup/node_modules/

FROM ${NODE_WEB_IMAGE} AS web
WORKDIR /app
ENV NODE_ENV=production \
    DEVWS_RUNTIME=1 \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
COPY --from=build --chown=node:node /workspace/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /workspace/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /workspace/apps/web/public ./apps/web/public
COPY --from=build --chown=node:node /startup ./startup
USER node
EXPOSE 3000
CMD ["sh", "-c", "node --conditions=react-server startup/scripts/validate-server-env.ts && exec node apps/web/server.js"]
