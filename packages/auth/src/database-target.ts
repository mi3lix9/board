// @effect-diagnostics-next-line nodeBuiltinImport:off -- the directory must exist before any Effect platform service does, and Better Auth opens the file itself.
import { mkdir } from "node:fs/promises";

import { Effect, Redacted } from "effect";

import { AuthStartupError } from "./auth-startup-error.js";

export type DatabaseTarget =
  | { readonly kind: "postgres"; readonly url: Redacted.Redacted }
  | { readonly kind: "sqlite"; readonly filename: string };

export const DEFAULT_DATABASE_URL = "sqlite:data/board.db";

const SQLITE_PREFIX = "sqlite:";

const POSTGRES_PREFIXES = ["postgres://", "postgresql://"];

const unsupported = (value: string) =>
  new AuthStartupError({
    message: `DATABASE_URL has an unsupported scheme (${value.split(":")[0] ?? ""}). The board stores everything in Postgres or SQLite. Fix: set \`DATABASE_URL\` to \`postgres://user:password@host:5432/database\` or \`sqlite:data/board.db\`, then run \`bun run env:check\`.`,
  });

export const parseDatabaseUrl = (
  raw: string
): Effect.Effect<DatabaseTarget, AuthStartupError> => {
  const value = raw.trim() === "" ? DEFAULT_DATABASE_URL : raw.trim();

  if (POSTGRES_PREFIXES.some((prefix) => value.startsWith(prefix))) {
    return Effect.succeed({ kind: "postgres", url: Redacted.make(value) });
  }

  if (value.startsWith(SQLITE_PREFIX) && value.length > SQLITE_PREFIX.length) {
    return Effect.succeed({
      filename: value.slice(SQLITE_PREFIX.length),
      kind: "sqlite",
    });
  }

  return Effect.fail(unsupported(value));
};

export const sqliteTarget = (filename: string): DatabaseTarget => ({
  filename,
  kind: "sqlite",
});

const directoryOf = (filename: string) => {
  const slash = filename.lastIndexOf("/");

  return slash <= 0 ? "." : filename.slice(0, slash);
};

export const ensureSqliteDirectory = (filename: string) =>
  filename === ":memory:" || filename.startsWith("file:")
    ? Effect.void
    : Effect.tryPromise({
        catch: (cause) =>
          new AuthStartupError({
            message: `Cannot create the directory for the SQLite database ${filename}: ${String(cause)}. The server needs a writable directory. Fix: set \`DATABASE_URL\` to \`sqlite:<writable path>\` or mount a volume there.`,
          }),
        try: () => mkdir(directoryOf(filename), { recursive: true }),
      }).pipe(Effect.asVoid);
