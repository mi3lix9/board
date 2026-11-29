FROM oven/bun:1.4.4 AS deps
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
COPY apps/cli/package.json apps/cli/package.json
COPY apps/infra/package.json apps/infra/package.json
COPY apps/server/package.json apps/server/package.json
COPY packages/auth/package.json packages/auth/package.json
COPY packages/board/package.json packages/board/package.json
COPY packages/board-log-domain/package.json packages/board-log-domain/package.json
COPY packages/board-log-sql/package.json packages/board-log-sql/package.json
COPY packages/capability/package.json packages/capability/package.json
COPY packages/catalog/package.json packages/catalog/package.json
COPY packages/client/package.json packages/client/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/database/package.json packages/database/package.json
COPY packages/devtools/package.json packages/devtools/package.json
COPY packages/flags/package.json packages/flags/package.json
COPY packages/sync/package.json packages/sync/package.json
COPY packages/turbo-cache/package.json packages/turbo-cache/package.json
RUN bun install --frozen-lockfile --ignore-scripts --production --filter @mighty-board/server

FROM oven/bun:1.4.4 AS build
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY . .
RUN cd packages/capability && bunx tsc -p tsconfig.build.json \
  && cd ../database && bunx tsc -p tsconfig.build.json \
  && cd ../auth && bunx tsc -p tsconfig.build.json

FROM oven/bun:1.4.4 AS web-deps
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
COPY apps/cli/package.json apps/cli/package.json
COPY apps/infra/package.json apps/infra/package.json
COPY apps/server/package.json apps/server/package.json
COPY packages/auth/package.json packages/auth/package.json
COPY packages/board/package.json packages/board/package.json
COPY packages/board-log-domain/package.json packages/board-log-domain/package.json
COPY packages/board-log-sql/package.json packages/board-log-sql/package.json
COPY packages/capability/package.json packages/capability/package.json
COPY packages/catalog/package.json packages/catalog/package.json
COPY packages/client/package.json packages/client/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/database/package.json packages/database/package.json
COPY packages/devtools/package.json packages/devtools/package.json
COPY packages/flags/package.json packages/flags/package.json
COPY packages/sync/package.json packages/sync/package.json
COPY packages/turbo-cache/package.json packages/turbo-cache/package.json
COPY apps/web/package.json apps/web/package.json
RUN bun install --frozen-lockfile --ignore-scripts --filter @mighty-board/web

FROM oven/bun:1.4.4 AS web
WORKDIR /app
COPY --from=web-deps /app/node_modules node_modules
COPY . .
RUN cd packages/capability && bunx tsc -p tsconfig.build.json \
  && cd ../../apps/web && VITE_BOARD_MODE=remote bunx vite build

FROM oven/bun:1.4.4 AS runtime
WORKDIR /app
ENV NODE_ENV=production PORT=4100 WEB_DIST=/app/apps/web/dist
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/package.json ./
COPY --from=build /app/apps/server apps/server
COPY --from=build /app/packages/auth packages/auth
COPY --from=build /app/packages/board packages/board
COPY --from=build /app/packages/board-log-domain packages/board-log-domain
COPY --from=build /app/packages/board-log-sql packages/board-log-sql
COPY --from=build /app/skills/board skills/board
COPY --from=build /app/packages/capability packages/capability
COPY --from=build /app/packages/database packages/database
COPY --from=build /app/packages/client packages/client
COPY --from=build /app/packages/sync packages/sync
COPY --from=web /app/apps/web/dist apps/web/dist
RUN mkdir -p /app/data/attachments && chown -R bun:bun /app/data
USER bun
EXPOSE 4100
CMD ["bun", "apps/server/src/main.ts"]
