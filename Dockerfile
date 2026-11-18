# syntax=docker/dockerfile:1
# Full Debian base: git, ssh, curl, python3 and compilers are already in it, so nothing is downloaded for them and agents can
# compile native code. node:24-bookworm-slim (set NODE_IMAGE) is ~1 GB smaller; the missing packages are then installed below.
ARG NODE_IMAGE=node:24-bookworm
ARG DOCKER_CLI_IMAGE=docker:29-cli
FROM ${DOCKER_CLI_IMAGE} AS docker-cli
FROM ${NODE_IMAGE}
ARG CODEX_VERSION=latest
ARG CLAUDE_CODE_VERSION=latest
# Install only what the base image lacks: on node:24-bookworm this is nothing (no apt-get update, no download).
RUN missing=""; \
    for p in git openssh-client ca-certificates curl python3; do dpkg -s "$p" >/dev/null 2>&1 || missing="$missing $p"; done; \
    if [ -n "$missing" ]; then apt-get update && apt-get install -y --no-install-recommends $missing && rm -rf /var/lib/apt/lists/*; fi
# Own layer: the two agent CLIs are the only large download and stay cached while the lines above and the versions are unchanged.
RUN npm install --global "@openai/codex@${CODEX_VERSION}" "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}"
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins/ /usr/local/libexec/docker/cli-plugins/
WORKDIR /opt/ardai
COPY Dockerfile .dockerignore package.json package-lock.json config.json brand.json orchestrator.mjs LICENSE AGENT_PROTOCOL.md ./
RUN npm ci --omit=dev --ignore-scripts
COPY lib/ ./lib/
COPY assets/ ./assets/
COPY hooks/ ./hooks/
COPY docker/ ./docker/
COPY deploy/updater/daemon.py deploy/updater/install.py deploy/updater/README.md deploy/updater/FIRST_UPDATE.md ./deploy/updater/
# Windows checkouts may use CRLF; "#!/usr/bin/env node\r" would not start on Linux.
# COPY preserves source modes but uses root ownership. Keep application code
# readable/traversable for the runtime UID even after an archive with umask 077.
RUN chmod -R a+rX /opt/ardai \
    && sed -i 's/\r$//' orchestrator.mjs docker/*.mjs hooks/* \
    && chmod +x orchestrator.mjs docker/git-askpass.mjs \
    && npm install --global /opt/ardai \
    && codex --version && claude --version && docker compose version
ARG ARDAI_VERSION=development
ARG ARDAI_REVISION=unknown
LABEL org.opencontainers.image.title="ardai" \
      org.opencontainers.image.version=$ARDAI_VERSION \
      org.opencontainers.image.revision=$ARDAI_REVISION \
      io.opxon.ardai.update.protocol="1" \
      io.opxon.ardai.state.schema="1"
ENV HOME=/home/node GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/opt/ardai/docker/git-askpass.mjs
USER node
WORKDIR /workspace
ENTRYPOINT ["node", "/opt/ardai/docker/entrypoint.mjs"]
CMD ["serve", "--no-open"]
