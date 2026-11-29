import { PgClient } from "@effect/sql-pg";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import { ensureSqliteDirectory } from "@mighty-board/auth";
import type { AuthStartupError, DatabaseTarget } from "@mighty-board/auth";
import { Effect, Layer } from "effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

export const sqlClientLayer = (
  target: DatabaseTarget
): Layer.Layer<SqlClient.SqlClient, AuthStartupError | SqlError.SqlError> =>
  target.kind === "postgres"
    ? PgClient.layer({ url: target.url })
    : Layer.unwrap(
        ensureSqliteDirectory(target.filename).pipe(
          Effect.map(() => SqliteClient.layer({ filename: target.filename }))
        )
      );
