# Images for running agents. Build from this folder: docker build --target gateway .
FROM docker.io/library/node:24-alpine AS gateway
WORKDIR /app
COPY package.json ./
COPY src/gateway ./
USER 5000:5000
CMD ["node", "gateway.ts"]

# Fetches repositories and lists what changed in them.
FROM docker.io/library/node:24-alpine AS git
RUN apk add --no-cache git
WORKDIR /app
COPY package.json ./
COPY src/git ./
USER 4000:3000
CMD ["git", "--version"]

# Where the commands of the agent run, beside the code of the repository. A project that needs more
# can use an image of its own, with Node 24, git, certificates and this /app in it.
FROM docker.io/library/node:24-bookworm-slim AS tools
RUN apt-get update \
  && apt-get install --yes --no-install-recommends ca-certificates curl g++ git make python3 python3-pip python3-venv \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable
# The container goes with the run, so packages need no environment of their own.
ENV PIP_BREAK_SYSTEM_PACKAGES=1
WORKDIR /app
COPY package.json ./
COPY src/tools ./
USER 2000:3000
CMD ["git", "--version"]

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

# Codex as OpenAI publishes it. Optional, and built by each operator like the one above. The tests in
# src/test/codex.test.ts must pass before the version changes, because `src/codex/config.ts` turns off
# all of its own tools by name.
FROM docker.io/library/node:24-bookworm-slim AS codex
RUN apt-get update \
  && apt-get install --yes --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*
RUN npm install --global @openai/codex@0.180.0
# The account's volume.
ENV CODEX_HOME=/codex
WORKDIR /app
COPY package.json ./
COPY src/codex ./
USER 1000:3000
STOPSIGNAL SIGINT
CMD ["codex", "--version"]
