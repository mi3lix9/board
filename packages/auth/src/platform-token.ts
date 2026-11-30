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
  emailRefusal,
  profileOf,
  trimIssuer,
} from "./platforms.js";
import type {
  PlatformClaims,
  PlatformProfile,
  PlatformSettings,
} from "./platforms.js";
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

const RoutingClaimsSchema = Schema.Struct({
  aud: Schema.optional(
    Schema.Union([Schema.String, Schema.Array(Schema.String)])
  ),
  iss: Schema.String,
});

type RoutingClaims = typeof RoutingClaimsSchema.Type;

const decodeRouting = Schema.decodeUnknownOption(RoutingClaimsSchema);

export const unverifiedRouting = (token: string): RoutingClaims | undefined => {
  if (!COMPACT_JWT.test(token)) {
    return undefined;
  }

  try {
    return Option.getOrUndefined(decodeRouting(decodeJwt(token)));
  } catch {
    return undefined;
  }
};

const audiencesOf = (claims: RoutingClaims): readonly string[] =>
  [claims.aud ?? []].flat();

export const platformForToken = (
  platforms: readonly PlatformSettings[],
  claims: RoutingClaims
) => {
  const fromIssuer = platforms.filter(
    (platform) =>
      platform.audience !== undefined &&
      trimIssuer(platform.issuer) === trimIssuer(claims.iss)
  );

  return (
    fromIssuer.find((platform) =>
      audiencesOf(claims).includes(platform.audience ?? "")
    ) ?? fromIssuer[0]
  );
};

const messageOf = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

const discoverKeys = (platform: PlatformSettings) =>
  HttpClient.get(discoveryUrlOf(platform.issuer)).pipe(
    Effect.timeout(DISCOVERY_TIMEOUT),
    Effect.mapError((cause) =>
      refused(
        platform,
        `its discovery document could not be fetched (${messageOf(cause)})`
      )
    ),
    Effect.flatMap((response) =>
      HttpClientResponse.schemaBodyJson(Discovery)(response).pipe(
        Effect.mapError(() =>
          refused(platform, "its discovery document has no jwks_uri")
        )
      )
    ),
    Effect.map((discovery): JWTVerifyGetKey =>
      createRemoteJWKSet(new URL(discovery.jwks_uri))
    ),
    Effect.provide(FetchHttpClient.layer)
  );

const admitted = (
  platform: PlatformSettings,
  claims: PlatformClaims,
  profile: PlatformProfile
) => {
  const refusal = emailRefusal(platform, { ...profile, hd: claims.hd });

  return refusal === undefined
    ? Effect.void
    : Effect.fail(refused(platform, refusal));
};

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
    claims: PlatformClaims,
    profile: PlatformProfile
  ) =>
    Effect.tryPromise({
      catch: (cause) =>
        new Unauthenticated({
          message: `${platform.name} person ${claims.sub} could not be created: ${messageOf(cause)}. Either sign-up refused them or their address is taken. Fix: if sign-up refused them, set \`signup\` to "open" for ${platform.id} in \`AUTH_PLATFORMS\` or admit them through \`AUTH_SIGNUP\`; if the address is taken, delete the account that holds it.`,
        }),
      try: () =>
        withPlatformOrigin(platform.id, () =>
          context.internalAdapter.createOAuthUser(profile, {
            accountId: claims.sub,
            providerId: platform.id,
          })
        ),
    }).pipe(Effect.map((created) => created.user.id));

  const linkToOwner = (
    platform: PlatformSettings,
    claims: PlatformClaims,
    owner: { readonly emailVerified: boolean; readonly id: string }
  ) =>
    owner.emailVerified
      ? Effect.promise(() =>
          context.internalAdapter.linkAccount({
            accountId: claims.sub,
            providerId: platform.id,
            userId: owner.id,
          })
        ).pipe(Effect.as(owner.id))
      : Effect.fail(
          new Unauthenticated({
            message: `${platform.name} person ${claims.sub} vouches for an address that belongs to a person who has not verified it, so linking them could hand that account to someone else. Fix: have that person verify their email, or delete the unverified account.`,
          })
        );

  const firstUse = (
    platform: PlatformSettings,
    claims: PlatformClaims,
    profile: PlatformProfile
  ) =>
    profile.emailVerified
      ? Effect.promise(() =>
          context.internalAdapter.findUserByEmail(profile.email)
        ).pipe(
          Effect.flatMap((found) =>
            found === null
              ? createLinkedUser(platform, claims, profile)
              : linkToOwner(platform, claims, found.user)
          )
        )
      : createLinkedUser(platform, claims, profile);

  const userIdFor = (
    platform: PlatformSettings,
    claims: PlatformClaims,
    profile: PlatformProfile
  ) =>
    creating.withPermit(
      findLinkedUser(platform, claims.sub).pipe(
        Effect.flatMap((account) =>
          account === null
            ? firstUse(platform, claims, profile)
            : Effect.succeed(account.userId)
        )
      )
    );

  const resolveUserId = (platform: PlatformSettings, token: string) =>
    Effect.gen(function* resolvePlatformUser() {
      const claims = yield* verify(platform, token);
      const profile = yield* profileOf(platform, claims);

      yield* admitted(platform, claims, profile);

      return yield* userIdFor(platform, claims, profile);
    });

  return { platforms: settings.platforms, resolveUserId };
});

export class PlatformTokens extends Context.Service<
  PlatformTokens,
  Effect.Success<typeof makePlatformTokens>
>()("@mighty-board/auth/PlatformTokens") {
  static readonly layer = Layer.effect(PlatformTokens, makePlatformTokens);
}
