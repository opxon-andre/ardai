# syntax=docker/dockerfile:1
# Full Debian base: git, ssh, curl, python3 and compilers are already in it, so nothing is downloaded for them and agents can
# compile native code. node:24-bookworm-slim (set NODE_IMAGE) is ~1 GB smaller; the missing packages are then installed below.
ARG NODE_IMAGE=node:24-bookworm
ARG DOCKER_CLI_IMAGE=docker:29-cli
FROM ${DOCKER_CLI_IMAGE} AS docker-cli
FROM ${NODE_IMAGE}
ARG CODEX_VERSION=latest
ARG CLAUDE_CODE_VERSION=latest
ARG CRG_VERSION=2.4.0
# Install only what the base image lacks: on node:24-bookworm this is nothing (no apt-get update, no download).
RUN missing=""; \
    for p in git openssh-client ca-certificates curl python3 python3-venv; do dpkg -s "$p" >/dev/null 2>&1 || missing="$missing $p"; done; \
    if [ -n "$missing" ]; then apt-get update && apt-get install -y --no-install-recommends $missing && rm -rf /var/lib/apt/lists/*; fi
# Own layer: the two agent CLIs are the only large download and stay cached while the lines above and the versions are unchanged.
RUN npm install --global "@openai/codex@${CODEX_VERSION}" "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}"
# Code Review Graph (codeGraph.python = /opt/code-review-graph/bin/python) in its own venv; the version matches the graphs of the
# hosts that share an embedding cache (graph database schema).
RUN python3 -m venv /opt/code-review-graph \
    && /opt/code-review-graph/bin/pip install --no-cache-dir "code-review-graph==${CRG_VERSION}" \
    && /opt/code-review-graph/bin/python -c "import code_review_graph"
# Optional extra system packages (e.g. ffmpeg) for the projects ardai works on: build with --build-arg ARDAI_APT_PACKAGES="ffmpeg" (space separated).
# Installed at build time because the container runs without root; the list is shown on the Projects settings page.
ARG ARDAI_APT_PACKAGES=""
RUN if [ -n "$ARDAI_APT_PACKAGES" ]; then \n      printf '%s' "$ARDAI_APT_PACKAGES" | grep -Eq '^[a-z0-9][a-z0-9.+: -]* /usr/local/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins/ /usr/local/libexec/docker/cli-plugins/
WORKDIR /opt/ardai
# Default time zone for log lines and times in the UI (the base image runs in UTC); override with TZ in the compose file.
ENV TZ=Europe/Berlin
COPY package.json config.json brand.json orchestrator.mjs central.mjs LICENSE AGENT_PROTOCOL.md ./
COPY lib/ ./lib/
COPY assets/ ./assets/
COPY hooks/ ./hooks/
COPY docker/ ./docker/
# Windows checkouts may use CRLF; "#!/usr/bin/env node\r" would not start on Linux.
RUN sed -i 's/\r$//' orchestrator.mjs docker/*.mjs hooks/* \
    && chmod +x orchestrator.mjs docker/git-askpass.mjs \
    && npm install --global /opt/ardai \
    && codex --version && claude --version && docker compose version
ENV HOME=/home/node GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/opt/ardai/docker/git-askpass.mjs
USER node
WORKDIR /workspace
ENTRYPOINT ["node", "/opt/ardai/docker/entrypoint.mjs"]
CMD ["serve", "--no-open"]
 || { echo "ARDAI_APT_PACKAGES: invalid package list" >&2; exit 1; }; \n      apt-get update && apt-get install -y --no-install-recommends $ARDAI_APT_PACKAGES && rm -rf /var/lib/apt/lists/*; \n    fi
ENV ARDAI_APT_PACKAGES=$ARDAI_APT_PACKAGES
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins/ /usr/local/libexec/docker/cli-plugins/
WORKDIR /opt/ardai
# Default time zone for log lines and times in the UI (the base image runs in UTC); override with TZ in the compose file.
ENV TZ=Europe/Berlin
COPY package.json config.json brand.json orchestrator.mjs central.mjs LICENSE AGENT_PROTOCOL.md ./
COPY lib/ ./lib/
COPY assets/ ./assets/
COPY hooks/ ./hooks/
COPY docker/ ./docker/
# Windows checkouts may use CRLF; "#!/usr/bin/env node\r" would not start on Linux.
RUN sed -i 's/\r$//' orchestrator.mjs docker/*.mjs hooks/* \
    && chmod +x orchestrator.mjs docker/git-askpass.mjs \
    && npm install --global /opt/ardai \
    && codex --version && claude --version && docker compose version
ENV HOME=/home/node GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/opt/ardai/docker/git-askpass.mjs
USER node
WORKDIR /workspace
ENTRYPOINT ["node", "/opt/ardai/docker/entrypoint.mjs"]
CMD ["serve", "--no-open"]
