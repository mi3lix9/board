import { PgClient } from "@effect/sql-pg";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import { Effect, Layer, Redacted } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { boardLogSql } from "../src/adapter.ts";
import type { SqlBoardLogOptions } from "../src/adapter.ts";

export const sqliteLog = (
  boardId: string,
  filename = ":memory:",
  options: Omit<SqlBoardLogOptions, "boardId"> = {}
) =>
  boardLogSql({ ...options, boardId }).pipe(
    Layer.provide(SqliteClient.layer({ filename })),
    Layer.orDie
  );

export const postgresLog = (url: string) =>
  Layer.unwrap(
    Effect.gen(function* freshBoard() {
      const random = yield* SecureRandom.SecureRandom;
      const boardId = yield* random.ulid;

      return boardLogSql({ boardId }).pipe(
        Layer.provide(PgClient.layer({ url: Redacted.make(url) })),
        Layer.orDie
      );
    })
  ).pipe(Layer.provide(SecureRandom.layerWebCrypto));
