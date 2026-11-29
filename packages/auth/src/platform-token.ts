import {
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
  Semaphore,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { createRemoteJWKSet, decodeJwt, jwtVerify } from "jose";
import type { JWTVerifyGetKey } from "jose";

import { Auth } from "./auth.js";
import { withPlatformOrigin } from "./platform-origin.js";
import {
  PlatformClaimsSchema,
  discoveryUrlOf,
  profileOf,
  trimIssuer,
} from "./platforms.js";
import type { PlatformClaims, PlatformSettings } from "./platforms.js";
import { Unauthenticated } from "./unauthenticated.js";

const COMPACT_JWT = /^[\w-]+\.[\w-]+\.[\w-]*$/u;

const CLOCK_TOLERANCE_SECONDS = 60;

const DISCOVERY_TIMEOUT = Duration.seconds(5);

const ALGORITHMS = ["RS256", "ES256", "EdDSA"];

const Discovery = Schema.Struct({ jwks_uri: Schema.String });

const decodeClaims = Schema.decodeUnknownEffect(PlatformClaimsSchema);

const refused = (platform: PlatformSettings, detail: string) =>
  new Unauthenticated({
    message: `The ${platform.name} token was refused: ${detail}. A platform token must be signed by ${platform.issuer} for audience ${platform.audience ?? ""}. Fix: send a fresh token from that platform.`,
  });

const IssuerClaim = Schema.Struct({ iss: Schema.String });

const decodeIssuer = Schema.decodeUnknownOption(IssuerClaim);

export const unverifiedIssuer = (token: string): string | undefined => {
  if (!COMPACT_JWT.test(token)) {
    return undefined;
  }

  try {
    return Option.getOrUndefined(
      Option.map(decodeIssuer(decodeJwt(token)), (claim) => claim.iss)
    );
  } catch {
    return undefined;
  }
};

export const platformForIssuer = (
  platforms: readonly PlatformSettings[],
  issuer: string
) =>
  platforms.find(
    (platform) =>
      platform.audience !== undefined &&
      trimIssuer(platform.issuer) === trimIssuer(issuer)
  );

const messageOf = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

const discoverKeys = (platform: PlatformSettings) =>
  HttpClient.get(discoveryUrlOf(platform.issuer)).pipe(
    Effect.flatMap(HttpClientResponse.schemaBodyJson(Discovery)),
    Effect.timeout(DISCOVERY_TIMEOUT),
    Effect.mapError((cause) =>
      refused(
        platform,
        `its discovery document gave no jwks_uri (${messageOf(cause)})`
      )
    ),
    Effect.map((discovery): JWTVerifyGetKey =>
      createRemoteJWKSet(new URL(discovery.jwks_uri))
    ),
    Effect.provide(FetchHttpClient.layer)
  );

const makePlatformTokens = Effect.gen(function* makePlatformTokens() {
  const { instance, settings } = yield* Auth;
  const context = yield* Effect.promise(() => instance.$context);
  const jwksByPlatform = new Map<string, JWTVerifyGetKey>();
  const creating = yield* Semaphore.make(1);

  const keysFor = (platform: PlatformSettings) =>
    Effect.suspend(() => {
      const cached = jwksByPlatform.get(platform.id);

      if (cached !== undefined) {
        return Effect.succeed(cached);
      }

      return discoverKeys(platform).pipe(
        Effect.tap((keys) =>
          Effect.sync(() => {
            jwksByPlatform.set(platform.id, keys);
          })
        )
      );
    });

  const verify = Effect.fnUntraced(function* verify(
    platform: PlatformSettings,
    token: string
  ) {
    const keys = yield* keysFor(platform);

    const verified = yield* Effect.tryPromise({
      catch: (cause) => refused(platform, messageOf(cause)),
      try: () =>
        jwtVerify(token, keys, {
          algorithms: ALGORITHMS,
          audience: platform.audience ?? "",
          clockTolerance: CLOCK_TOLERANCE_SECONDS,
          issuer: [platform.issuer, `${platform.issuer}/`],
          requiredClaims: ["sub"],
        }),
    });

    return yield* decodeClaims(verified.payload).pipe(
      Effect.mapError(() => refused(platform, "it has no usable sub claim"))
    );
  });

  const findLinkedUser = (platform: PlatformSettings, sub: string) =>
    Effect.promise(() =>
      context.adapter.findOne<{ readonly userId: string }>({
        model: "account",
        where: [
          { field: "providerId", value: platform.id },
          { field: "accountId", value: sub },
        ],
      })
    );

  const createLinkedUser = (
    platform: PlatformSettings,
    claims: PlatformClaims
  ) =>
    profileOf(platform.id, claims).pipe(
      Effect.flatMap((profile) =>
        Effect.tryPromise({
          catch: (cause) =>
            new Unauthenticated({
              message: `${platform.name} person ${claims.sub} could not be created: ${messageOf(cause)}. Sign-up for this platform is not open. Fix: set \`signup\` to "open" for ${platform.id} in \`AUTH_PLATFORMS\`, or admit the person through \`AUTH_SIGNUP\`.`,
            }),
          try: () =>
            withPlatformOrigin(platform.id, () =>
              context.internalAdapter.createOAuthUser(profile, {
                accountId: claims.sub,
                providerId: platform.id,
              })
            ),
        })
      ),
      Effect.map((created) => created.user.id)
    );

  const userIdFor = (platform: PlatformSettings, claims: PlatformClaims) =>
    creating.withPermit(
      findLinkedUser(platform, claims.sub).pipe(
        Effect.flatMap((account) =>
          account === null
            ? createLinkedUser(platform, claims)
            : Effect.succeed(account.userId)
        )
      )
    );

  const resolveUserId = (platform: PlatformSettings, token: string) =>
    verify(platform, token).pipe(
      Effect.flatMap((claims) => userIdFor(platform, claims))
    );

  return { platforms: settings.platforms, resolveUserId };
});

export class PlatformTokens extends Context.Service<
  PlatformTokens,
  Effect.Success<typeof makePlatformTokens>
>()("@mighty-board/auth/PlatformTokens") {
  static readonly layer = Layer.effect(PlatformTokens, makePlatformTokens);
}
