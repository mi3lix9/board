import { Context, Effect, Layer, Option, Schema, Semaphore } from "effect";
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

const DISCOVERY_TIMEOUT_MS = 5000;

const ALGORITHMS = ["RS256", "ES256", "EdDSA"];

const Discovery = Schema.Struct({ jwks_uri: Schema.String });

const decodeDiscovery = Schema.decodeUnknownEffect(Discovery);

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

// @effect-diagnostics-next-line asyncFunction:off -- the discovery document is read with the global fetch, like jose does for the key set.
const fetchDiscovery = async (url: string) => {
  // @effect-diagnostics-next-line globalFetch:off -- jose's createRemoteJWKSet fetches with the global fetch too; the discovery document must come the same way, and no HttpClient service reaches the auth layers.
  const response = await fetch(url, {
    signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
  });

  return await response.json();
};

const discoverKeys = (platform: PlatformSettings) =>
  Effect.tryPromise({
    catch: (cause) =>
      refused(
        platform,
        `its signing keys could not be fetched (${String(cause)})`
      ),
    try: () => fetchDiscovery(discoveryUrlOf(platform.issuer)),
  }).pipe(
    Effect.flatMap((body) =>
      decodeDiscovery(body).pipe(
        Effect.mapError(() =>
          refused(platform, "its discovery document has no jwks_uri")
        )
      )
    ),
    Effect.map((discovery): JWTVerifyGetKey =>
      createRemoteJWKSet(new URL(discovery.jwks_uri))
    )
  );

const makePlatformTokens = Effect.gen(function* makePlatformTokens() {
  const { instance, settings } = yield* Auth;
  const context = yield* Effect.promise(() => instance.$context);
  const jwksByPlatform = new Map<string, Promise<JWTVerifyGetKey>>();
  const creating = yield* Semaphore.make(1);

  const keysFor = (platform: PlatformSettings) =>
    Effect.suspend(() => {
      const cached = jwksByPlatform.get(platform.id);

      if (cached !== undefined) {
        return Effect.promise(() => cached);
      }

      return discoverKeys(platform).pipe(
        Effect.tap((keys) =>
          Effect.sync(() => {
            jwksByPlatform.set(platform.id, Promise.resolve(keys));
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
      catch: (cause) =>
        refused(
          platform,
          cause instanceof Error ? cause.message : String(cause)
        ),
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

  // @effect-diagnostics-next-line asyncFunction:off -- profileOf takes a Promise-returning check because Better Auth's callbacks are Promise-based.
  const emailTaken = async (email: string) =>
    (await context.internalAdapter.findUserByEmail(email)) !== null;

  const createLinkedUser = (
    platform: PlatformSettings,
    claims: PlatformClaims
  ) =>
    Effect.tryPromise({
      catch: (cause) =>
        new Unauthenticated({
          message: `${platform.name} person ${claims.sub} could not be created: ${cause instanceof Error ? cause.message : String(cause)}. Sign-up for this platform is not open. Fix: set \`signup\` to "open" for ${platform.id} in \`AUTH_PLATFORMS\`, or admit the person through \`AUTH_SIGNUP\`.`,
        }),
      // @effect-diagnostics-next-line asyncFunction:off -- Better Auth's internal adapter is Promise-based and the origin flag must wrap exactly its call.
      try: async () => {
        const profile = await profileOf(platform.id, claims, emailTaken);

        const created = await withPlatformOrigin(platform.id, () =>
          context.internalAdapter.createOAuthUser(profile, {
            accountId: claims.sub,
            providerId: platform.id,
          })
        );

        return created.user.id;
      },
    });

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
