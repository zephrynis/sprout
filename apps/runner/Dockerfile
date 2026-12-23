# Images for running agents. Build from this folder: docker build --target gateway .
FROM docker.io/library/node:24-alpine AS gateway
WORKDIR /app
COPY package.json ./
COPY src/gateway ./
USER 5000:5000
CMD ["node", "gateway.ts"]
