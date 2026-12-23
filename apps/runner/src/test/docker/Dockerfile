# What the tests run in place of Claude Code, git and the code host. Never for real use.
FROM docker.io/library/node:24-alpine AS stand-in
RUN apk add --no-cache git
WORKDIR /app
COPY stand-in.mts ./

# The real gateway image, which the tests build first, with names that lead to the stand-in code host.
FROM sprout-agents-gateway:test AS gateway
COPY names.mjs /names/
ENV NODE_OPTIONS=--import=/names/names.mjs
