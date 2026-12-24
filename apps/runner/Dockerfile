# Images for running agents. Build from this folder: docker build --target gateway .
FROM docker.io/library/node:24-alpine AS gateway
WORKDIR /app
COPY package.json ./
COPY src/gateway ./
USER 5000:5000
CMD ["node", "gateway.ts"]

# Claude Code as Anthropic publishes it. Each operator builds this image, and Sprout does not
# publish it: see docs/agents-design.md, section 2. The tests in src/test/claude.test.ts must pass
# before the version changes.
FROM docker.io/library/node:24-bookworm-slim AS claude
RUN npm install --global @anthropic-ai/claude-code@2.1.357
# The account's volume, and no updates by itself.
ENV CLAUDE_CONFIG_DIR=/claude DISABLE_AUTOUPDATER=1
WORKDIR /app
COPY package.json ./
COPY src/claude ./
USER 1000:3000
# How Kubernetes asks it to end. Docker is told by the runner each time.
STOPSIGNAL SIGINT
CMD ["claude", "--version"]
