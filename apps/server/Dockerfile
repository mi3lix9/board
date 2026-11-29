FROM oven/bun:1.4.4 AS deps
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
COPY apps/server/package.json apps/server/package.json
COPY packages/auth/package.json packages/auth/package.json
COPY packages/board/package.json packages/board/package.json
COPY packages/board-log-domain/package.json packages/board-log-domain/package.json
COPY packages/capability/package.json packages/capability/package.json
COPY packages/client/package.json packages/client/package.json
COPY packages/database/package.json packages/database/package.json
RUN bun install --frozen-lockfile --ignore-scripts --production --filter @mighty-board/server

FROM oven/bun:1.4.4 AS build
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY . .
RUN cd packages/capability && bunx tsc -p tsconfig.build.json \
  && cd ../database && bunx tsc -p tsconfig.build.json \
  && cd ../auth && bunx tsc -p tsconfig.build.json

FROM oven/bun:1.4.4 AS runtime
WORKDIR /app
ENV NODE_ENV=production PORT=4100 WEB_DIST=/app/apps/web/dist
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/package.json ./
COPY --from=build /app/apps/server apps/server
COPY --from=build /app/packages/auth packages/auth
COPY --from=build /app/packages/board packages/board
COPY --from=build /app/packages/board-log-domain packages/board-log-domain
COPY --from=build /app/skills/board skills/board
COPY --from=build /app/packages/capability packages/capability
COPY --from=build /app/packages/database packages/database
COPY --from=build /app/packages/client packages/client
USER bun
EXPOSE 4100
CMD ["bun", "apps/server/src/main.ts"]
