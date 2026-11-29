import { Context, Effect, Layer, Schema } from "effect";

import { Auth } from "./auth.js";
import { TokenNotFound } from "./token-not-found.js";

export const ApiTokenSummarySchema = Schema.Struct({
  createdAt: Schema.Date,
  id: Schema.String,
  lastUsedAt: Schema.NullOr(Schema.Date),
  name: Schema.String,
  start: Schema.NullOr(Schema.String),
});

export type ApiTokenSummary = typeof ApiTokenSummarySchema.Type;

export const CreatedTokenSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  token: Schema.String,
});

export type CreatedToken = typeof CreatedTokenSchema.Type;

const CreatedRow = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
});

const StoredRow = Schema.Struct({
  createdAt: Schema.Date,
  id: Schema.String,
  lastRequest: Schema.NullOr(Schema.Date),
  name: Schema.NullOr(Schema.String),
  start: Schema.NullOr(Schema.String),
});

const ownedBy = (personId: string) => ({
  field: "referenceId",
  value: personId,
});

export class ApiTokens extends Context.Service<
  ApiTokens,
  {
    readonly create: (
      personId: string,
      name: string
    ) => Effect.Effect<CreatedToken>;
    readonly list: (
      personId: string
    ) => Effect.Effect<readonly ApiTokenSummary[]>;
    readonly revoke: (
      personId: string,
      tokenId: string
    ) => Effect.Effect<void, TokenNotFound>;
  }
>()("@mighty-board/auth/ApiTokens") {
  static readonly layer = Layer.effect(
    ApiTokens,
    Effect.gen(function* makeApiTokens() {
      const { instance } = yield* Auth;
      const context = yield* Effect.promise(() => instance.$context);

      const create = Effect.fnUntraced(function* create(
        personId: string,
        name: string
      ) {
        const row = yield* Effect.promise(() =>
          instance.api.createApiKey({ body: { name, userId: personId } })
        ).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(CreatedRow)),
          Effect.orDie
        );

        return { id: row.id, name, token: row.key };
      });

      const list = Effect.fnUntraced(function* list(personId: string) {
        const rows = yield* Effect.promise(() =>
          context.adapter.findMany<typeof StoredRow.Encoded>({
            model: "apikey",
            where: [ownedBy(personId)],
          })
        ).pipe(
          Effect.flatMap(Schema.decodeEffect(Schema.Array(StoredRow))),
          Effect.orDie
        );

        return rows.map((row): ApiTokenSummary => ({
          createdAt: row.createdAt,
          id: row.id,
          lastUsedAt: row.lastRequest,
          name: row.name ?? "",
          start: row.start,
        }));
      });

      const revoke = Effect.fnUntraced(function* revoke(
        personId: string,
        tokenId: string
      ) {
        const existing = yield* Effect.promise(() =>
          context.adapter.findOne<typeof StoredRow.Encoded>({
            model: "apikey",
            where: [ownedBy(personId), { field: "id", value: tokenId }],
          })
        );

        if (existing === null) {
          return yield* new TokenNotFound({
            message: `No API token \`${tokenId}\` belongs to this person. Revoking needs the id from the token list. Fix: list tokens with \`ApiTokens.list\` and pass one of those ids.`,
            tokenId,
          });
        }

        return yield* Effect.promise(() =>
          context.adapter.delete({
            model: "apikey",
            where: [ownedBy(personId), { field: "id", value: tokenId }],
          })
        );
      });

      return ApiTokens.of({ create, list, revoke });
    })
  );
}
