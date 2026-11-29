import { Context, Effect, Layer, Option, Schema } from "effect";

import { Auth } from "./auth.js";
import { normalizeEmail } from "./signup.js";

const PersonRow = Schema.Struct({ id: Schema.String });

const decodeRow = Schema.decodeUnknownEffect(PersonRow);

const first = (rows: readonly unknown[]) =>
  rows[0] === undefined
    ? Effect.succeedNone
    : decodeRow(rows[0]).pipe(
        Effect.map((row) => Option.some(row.id)),
        Effect.orDie
      );

export class People extends Context.Service<
  People,
  {
    readonly earliest: Effect.Effect<Option.Option<string>>;
    readonly idByEmail: (email: string) => Effect.Effect<Option.Option<string>>;
    readonly onCreated: (refresh: Effect.Effect<void>) => Effect.Effect<void>;
  }
>()("@mighty-board/auth/People") {
  static readonly layer = Layer.effect(
    People,
    Effect.gen(function* makePeople() {
      const { instance, onPersonCreated } = yield* Auth;
      const context = yield* Effect.promise(() => instance.$context);

      const earliest = Effect.promise(() =>
        context.adapter.findMany({
          limit: 1,
          model: "user",
          sortBy: { direction: "asc", field: "createdAt" },
        })
      ).pipe(Effect.flatMap(first));

      const idByEmail = (email: string) =>
        Effect.promise(() =>
          context.adapter.findMany({
            limit: 1,
            model: "user",
            where: [
              { field: "email", value: normalizeEmail(email) },
              { field: "emailVerified", value: true },
            ],
          })
        ).pipe(Effect.flatMap(first));

      return People.of({ earliest, idByEmail, onCreated: onPersonCreated });
    })
  );
}
