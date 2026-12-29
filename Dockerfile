# One Dockerfile for the whole workspace; compose picks a stage with `target`.
# Build context is the repository root.

FROM docker.io/library/node:24-alpine AS base
WORKDIR /repo
RUN corepack enable
# Copy only the manifests first, so dependency installs are cached until they change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY apps/api/package.json apps/api/
COPY apps/runner/package.json apps/runner/
RUN pnpm install --frozen-lockfile

# --- Development: source is bind-mounted by compose.yaml -------------------

# Vite dev server with hot reload.
FROM base AS web-dev
EXPOSE 5173
CMD ["pnpm", "--filter", "@sprout/web", "dev"]

# API, restarted by Node whenever a source file changes.
FROM base AS api-dev
# Run from the package, so `docker compose exec api pnpm db:seed` and friends work as written.
WORKDIR /repo/apps/api
EXPOSE 3000
CMD ["pnpm", "dev"]

# --- Production -------------------------------------------------------------

FROM base AS web-build
COPY apps/web apps/web
RUN pnpm --filter @sprout/web build

# Static files served by Caddy, which also forwards /api to the API container.
FROM docker.io/library/caddy:2-alpine AS web-prod
COPY apps/web/Caddyfile /etc/caddy/Caddyfile
COPY --from=web-build /repo/apps/web/dist /srv
EXPOSE 80

# Node runs the TypeScript sources directly, so there is no build step.
FROM base AS api-prod
ENV NODE_ENV=production
COPY apps/api apps/api
WORKDIR /repo/apps/api
# Attachments, unless they are kept in a bucket.
ENV SPROUT_ATTACHMENTS_DIR=/data
RUN mkdir /data && chown node:node /data
VOLUME /data
# Which release this is, such as 1.2.3. Empty, or anything else, means that it is not known.
ARG SPROUT_VERSION=
ENV SPROUT_VERSION=$SPROUT_VERSION
USER node
EXPOSE 3000
CMD ["node", "src/index.ts"]

# Runs agents, with Kubernetes. Optional: see charts/sprout. The images it starts are in apps/runner/Dockerfile.
FROM base AS runner-prod
ENV NODE_ENV=production
COPY apps/runner apps/runner
WORKDIR /repo/apps/runner
USER node
EXPOSE 3100
CMD ["node", "src/kubernetes/index.ts"]
