# The images of ../docker for the tests with Kubernetes. Build from the folder above.
ARG GATEWAY
FROM docker.io/library/node:24-alpine AS stand-in
RUN apk add --no-cache git
WORKDIR /app
COPY docker/stand-in.mts ./
STOPSIGNAL SIGINT

# The real gateway image, with names that lead to the stand-in code host.
FROM ${GATEWAY} AS gateway
ARG CODE_HOST
COPY kubernetes/names.mjs /names/
ENV NODE_OPTIONS=--import=/names/names.mjs CODE_HOST=${CODE_HOST}
