import { Clock, Context, Effect, Layer, Schema } from "effect";

import { API_TOKEN_PREFIX, Auth, BOARD_SCOPE, hashToken } from "./auth.js";
import {
  PlatformTokens,
  platformForToken,
  unverifiedRouting,
} from "./platform-token.js";
import type { PlatformSettings } from "./platforms.js";
import { PROFILE_HEADER, handleFromEmail, parseProfile } from "./principal.js";
import type { Principal } from "./principal.js";
import { Unauthenticated } from "./unauthenticated.js";

const BEARER = /^Bearer\s+(?<token>\S+)$/iu;

const AccessTokenRow = Schema.Struct({
  clientId: Schema.NullOr(Schema.String),
  expiresAt: Schema.NullOr(Schema.Date),
  revoked: Schema.optional(Schema.NullOr(Schema.Date)),
  scopes: Schema.Array(Schema.String),
  userId: Schema.NullOr(Schema.String),
});

const ClientRow = Schema.Struct({ name: Schema.NullOr(Schema.String) });

const VerifiedKey = Schema.Struct({
  key: Schema.NullOr(Schema.Struct({ referenceId: Schema.String })),
  valid: Schema.Boolean,
});

const unauthenticated = (message: string) => new Unauthenticated({ message });

const bearerOf = (headers: Headers) => {
  const value = headers.get("authorization");

  return value === null ? undefined : BEARER.exec(value)?.groups?.token;
};

export class PrincipalResolver extends Context.Service<
  PrincipalResolver,
  {
    readonly resolve: (
      headers: Headers
    ) => Effect.Effect<Principal, Unauthenticated>;
  }
>()("@mighty-board/auth/PrincipalResolver") {
  static readonly layer = Layer.effect(
    PrincipalResolver,
    Effect.gen(function* makePrincipalResolver() {
      const { instance } = yield* Auth;
      const context = yield* Effect.promise(() => instance.$context);
      const platformTokens = yield* PlatformTokens;

      const findUser = Effect.fnUntraced(function* findUser(
        id: string,
        reason: string
      ) {
        const user = yield* Effect.promise(() =>
          context.internalAdapter.findUserById(id)
        );

        return user === null
          ? yield* unauthenticated(reason)
          : { displayName: user.name, handle: handleFromEmail(user.email), id };
      });

      const fromApiToken = Effect.fnUntraced(function* fromApiToken(
        token: string
      ) {
        const verified = yield* Effect.promise(() =>
          instance.api.verifyApiKey({ body: { key: token } })
        ).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(VerifiedKey)),
          Effect.orDie
        );

        if (!verified.valid || verified.key === null) {
          return yield* unauthenticated("The API token is invalid or revoked");
        }

        const user = yield* findUser(
          verified.key.referenceId,
          "The API token's person no longer exists"
        );

        return { ...user, kind: "token", profile: undefined } as const;
      });

      const fromOAuthToken = Effect.fnUntraced(function* fromOAuthToken(
        token: string
      ) {
        const hashed = yield* Effect.promise(() => hashToken(token));

        const found = yield* Effect.promise(() =>
          context.adapter.findOne<typeof AccessTokenRow.Encoded>({
            model: "oauthAccessToken",
            where: [{ field: "token", value: hashed }],
          })
        );

        const now = yield* Clock.currentTimeMillis;

        const access =
          found === null
            ? null
            : yield* Schema.decodeEffect(AccessTokenRow)(found).pipe(
                Effect.orDie
              );

        if (
          access === null ||
          access.userId === null ||
          (access.revoked !== undefined && access.revoked !== null) ||
          access.expiresAt === null ||
          access.expiresAt.getTime() <= now ||
          !access.scopes.includes(BOARD_SCOPE)
        ) {
          return yield* unauthenticated(
            "The access token is invalid, expired, or revoked"
          );
        }

        const user = yield* findUser(
          access.userId,
          "The access token's person no longer exists"
        );

        const client =
          access.clientId === null
            ? null
            : yield* Effect.promise(() =>
                context.adapter.findOne<typeof ClientRow.Encoded>({
                  model: "oauthClient",
                  where: [{ field: "clientId", value: access.clientId ?? "" }],
                })
              );

        const clientRow =
          client === null
            ? null
            : yield* Schema.decodeEffect(ClientRow)(client).pipe(Effect.orDie);

        return {
          ...user,
          kind: "mcp",
          profile: clientRow?.name ?? undefined,
        } as const;
      });

      const fromPlatformToken = Effect.fnUntraced(function* fromPlatformToken(
        platform: PlatformSettings,
        token: string
      ) {
        const id = yield* platformTokens.resolveUserId(platform, token);

        const user = yield* findUser(
          id,
          "The platform token's person no longer exists"
        );

        return { ...user, kind: "platform", profile: undefined } as const;
      });

      const fromSession = Effect.fnUntraced(function* fromSession(
        headers: Headers
      ) {
        const session = yield* Effect.promise(() =>
          instance.api.getSession({ headers })
        );

        if (session === null) {
          return yield* unauthenticated("A signed-in person is required");
        }

        return {
          displayName: session.user.name,
          handle: handleFromEmail(session.user.email),
          id: session.user.id,
          kind: "person",
          profile: undefined,
        } as const;
      });

      const identify = Effect.fnUntraced(function* identify(headers: Headers) {
        const token = bearerOf(headers);

        if (token === undefined) {
          return yield* fromSession(headers);
        }

        if (token.startsWith(API_TOKEN_PREFIX)) {
          return yield* fromApiToken(token);
        }

        const routing = unverifiedRouting(token);

        const platform =
          routing === undefined
            ? undefined
            : platformForToken(platformTokens.platforms, routing);

        if (platform !== undefined) {
          return yield* fromPlatformToken(platform, token);
        }

        return yield* fromOAuthToken(token);
      });

      const resolve = Effect.fnUntraced(function* resolve(headers: Headers) {
        const base = yield* identify(headers);
        const requested = parseProfile(headers.get(PROFILE_HEADER));

        const principal: Principal = {
          displayName: base.displayName,
          handle: base.handle,
          id: `user:${base.id}`,
          kind: base.kind,
          profile: requested ?? base.profile,
        };

        return principal;
      });

      return PrincipalResolver.of({ resolve });
    })
  );
}
