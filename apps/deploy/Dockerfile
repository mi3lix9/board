FROM docker:28.5.2-cli AS docker-cli

FROM oven/bun:1.4.4
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
WORKDIR /installer
COPY package.json bun.lock bunfig.toml ./
COPY apps/cli/package.json apps/cli/package.json
COPY apps/deploy/package.json apps/deploy/package.json
COPY apps/infra/package.json apps/infra/package.json
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/auth/package.json packages/auth/package.json
COPY packages/board/package.json packages/board/package.json
COPY packages/board-log-domain/package.json packages/board-log-domain/package.json
COPY packages/board-log-sql/package.json packages/board-log-sql/package.json
COPY packages/capability/package.json packages/capability/package.json
COPY packages/client/package.json packages/client/package.json
COPY packages/fence/package.json packages/fence/package.json
COPY packages/sync/package.json packages/sync/package.json
COPY packages/turbo-cache/package.json packages/turbo-cache/package.json
RUN bun install --frozen-lockfile --ignore-scripts --production --filter @mighty-board/deploy
COPY apps/deploy/src apps/deploy/src
ENTRYPOINT ["bun", "--no-env-file", "/installer/apps/deploy/src/main.ts"]
