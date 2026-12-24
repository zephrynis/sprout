# What the tests run in place of Claude Code, git and the code host. Never for real use.
FROM docker.io/library/node:24-alpine AS tls
# A certificate for the stand-in hosts, and the authority that only the test images below believe.
RUN apk add --no-cache openssl && mkdir /tls && cd /tls \
  && openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=Sprout tests" -keyout ca.key -out ca.pem \
  && openssl req -newkey rsa:2048 -nodes -subj "/CN=code.test" -keyout host.key -out host.csr \
  && printf 'subjectAltName=DNS:code.test,DNS:anthropic.test' > names \
  && openssl x509 -req -in host.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 3650 -extfile names -out host.pem

FROM docker.io/library/node:24-alpine AS stand-in
RUN apk add --no-cache git git-daemon
COPY --from=tls /tls/host.key /tls/host.pem /tls/
WORKDIR /app
COPY stand-in.mts ./

# The real gateway image, which the tests build first, with names that lead to the stand-in code host.
FROM sprout-agents-gateway:test AS gateway
COPY names.mjs /names/
ENV NODE_OPTIONS=--import=/names/names.mjs

# The real images for git and Claude Code, which trust the stand-in hosts.
FROM sprout-agents-git:test AS git
USER root
COPY --from=tls /tls/ca.pem /tls/
RUN cat /tls/ca.pem >> /etc/ssl/certs/ca-certificates.crt
USER 4000:3000

FROM sprout-agents-claude:test AS claude
COPY --from=tls /tls/ca.pem /tls/
ENV NODE_EXTRA_CA_CERTS=/tls/ca.pem ANTHROPIC_BASE_URL=https://anthropic.test:8443
