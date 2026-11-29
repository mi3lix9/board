import { DEFAULT_DATABASE_URL, parseDatabaseUrl } from "@mighty-board/auth";
import type { DatabaseTarget } from "@mighty-board/auth";
import { Config, Context, Effect, Layer, Option, Redacted } from "effect";

import { BOARD_LOG_KINDS } from "./board-log.ts";
import type { BoardLogKind } from "./board-log.ts";

export interface ServerSettings {
  readonly boardId: string;
  readonly boardLog: BoardLogKind;
  readonly database: DatabaseTarget;
  readonly dev: boolean;
  readonly host: string;
  readonly port: number;
  readonly publicUrl: string;
  readonly webDist: string;
}

const DEV_HOST = "127.0.0.1";

const CONTAINER_HOST = "0.0.0.0";

const settingsConfig = Config.all({
  boardId: Config.String("BOARD_ID").pipe(Config.withDefault("default")),
  boardLog: Config.Literals(BOARD_LOG_KINDS, "BOARD_LOG").pipe(
    Config.withDefault("sql" as const)
  ),
  databaseUrl: Config.Redacted("DATABASE_URL").pipe(
    Config.withDefault(Redacted.make(DEFAULT_DATABASE_URL))
  ),
  dev: Config.Boolean("MIGHTY_BOARD_DEV").pipe(Config.withDefault(false)),
  port: Config.Port("PORT").pipe(Config.withDefault(4100)),
  publicUrl: Config.option(Config.String("PUBLIC_URL")),
  webDist: Config.String("WEB_DIST").pipe(Config.withDefault("apps/web/dist")),
});

export class ServerConfig extends Context.Service<
  ServerConfig,
  ServerSettings
>()("@mighty-board/server/ServerConfig") {
  static readonly layer = Layer.effect(
    ServerConfig,
    Effect.gen(function* readServerConfig() {
      const parsed = yield* settingsConfig;

      return ServerConfig.of({
        boardId: parsed.boardId,
        boardLog: parsed.boardLog,
        database: yield* parseDatabaseUrl(Redacted.value(parsed.databaseUrl)),
        dev: parsed.dev,
        host: parsed.dev ? DEV_HOST : CONTAINER_HOST,
        port: parsed.port,
        publicUrl: Option.match(parsed.publicUrl, {
          onNone: () => `http://${DEV_HOST}:${String(parsed.port)}`,
          onSome: (value) => value.replace(/\/+$/u, ""),
        }),
        webDist: parsed.webDist,
      });
    })
  );
}
