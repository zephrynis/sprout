# What the tests run in place of Claude Code, git and the code host. Never for real use.
FROM docker.io/library/node:24-alpine
RUN apk add --no-cache git
WORKDIR /app
COPY stand-in.mts ./
