import { Config, Effect, Redacted, Result, Schema } from "effect";
import * as Digest from "effect/crypto/Digest";

import { AuthStartupError } from "./auth-startup-error.js";

export const PLATFORM_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/u;

const RESERVED_IDS = new Set(["credential", "github"]);

const PLACEHOLDER_DOMAIN = ".platform.invalid";

export const isPlaceholderEmail = (email: string) =>
  email.trim().toLowerCase().endsWith(PLACEHOLDER_DOMAIN);

export type PlatformSignup = "open" | "policy";

export interface PlatformSettings {
  readonly audience: string | undefined;
  readonly clientId: string | undefined;
  readonly clientSecret: Redacted.Redacted | undefined;
  readonly id: string;
  readonly issuer: string;
  readonly name: string;
  readonly signup: PlatformSignup;
}

const PlatformJson = Schema.Array(
  Schema.Struct({
    audience: Schema.optional(Schema.String),
    clientId: Schema.optional(Schema.String),
    clientSecret: Schema.optional(Schema.String),
    id: Schema.String.check(Schema.isPattern(PLATFORM_ID_PATTERN)),
    issuer: Schema.String,
    name: Schema.String,
    signup: Schema.optional(Schema.Literals(["open", "policy"])),
  })
);

const decodeJson = Schema.decodeUnknownResult(
  Schema.fromJsonString(PlatformJson)
);

const EXAMPLE =
  '[{"id":"jaicome","name":"Jaicome","issuer":"https://auth.jaicome.example","clientId":"board","audience":"board"}]';

const invalid = (detail: string) =>
  new AuthStartupError({
    message: `AUTH_PLATFORMS is invalid: ${detail}. It is a JSON array of platforms with an \`id\` (lowercase letters, digits and dashes, at most 32), a \`name\`, an https \`issuer\`, and optional \`clientId\`, \`clientSecret\`, \`audience\` and \`signup\` ("open" or "policy"). Fix: correct \`AUTH_PLATFORMS\`, for example \`${EXAMPLE}\`.`,
  });

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);

const issuerProblem = (issuer: string): string | undefined => {
  const url = URL.canParse(issuer) ? new URL(issuer) : undefined;

  if (url === undefined) {
    return `issuer "${issuer}" is not a URL`;
  }

  if (url.protocol === "https:") {
    return undefined;
  }

  return url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname)
    ? undefined
    : `issuer "${issuer}" must be https (http is allowed only for 127.0.0.1 and localhost)`;
};

export const trimIssuer = (issuer: string) => issuer.replace(/\/+$/u, "");

export const discoveryUrlOf = (issuer: string) =>
  `${trimIssuer(issuer)}/.well-known/openid-configuration`;

export const parsePlatforms = (
  raw: string
): Result.Result<readonly PlatformSettings[], AuthStartupError> => {
  const text = raw.trim();

  if (text === "") {
    return Result.succeed([]);
  }

  const decoded = decodeJson(text);

  if (Result.isFailure(decoded)) {
    return Result.fail(invalid(decoded.failure.message));
  }

  const entries = decoded.success;
  const ids = entries.map((entry) => entry.id);
  const duplicate = ids.find((id, index) => ids.indexOf(id) !== index);

  if (duplicate !== undefined) {
    return Result.fail(invalid(`id "${duplicate}" appears twice`));
  }

  const reserved = ids.find((id) => RESERVED_IDS.has(id));

  if (reserved !== undefined) {
    return Result.fail(
      invalid(
        `id "${reserved}" is a sign-in method the board already has, so its accounts would be shared with that platform`
      )
    );
  }

  const problem = entries
    .map((entry) => issuerProblem(entry.issuer))
    .find((found) => found !== undefined);

  if (problem !== undefined) {
    return Result.fail(invalid(problem));
  }

  return Result.succeed(
    entries.map((entry): PlatformSettings => ({
      audience: entry.audience,
      clientId: entry.clientId,
      clientSecret:
        entry.clientSecret === undefined
          ? undefined
          : Redacted.make(entry.clientSecret),
      id: entry.id,
      issuer: trimIssuer(entry.issuer),
      name: entry.name,
      signup: entry.signup ?? "policy",
    }))
  );
};

export const platformsConfig = Config.String("AUTH_PLATFORMS").pipe(
  Config.withDefault("")
);

export const RawProfile = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.String, Schema.Finite])),
  name: Schema.optional(Schema.String),
  preferred_username: Schema.optional(Schema.String),
  sub: Schema.optional(Schema.Union([Schema.String, Schema.Finite])),
});

export const claimsOfRawProfile = (
  raw: typeof RawProfile.Type
): PlatformClaims => ({
  name: raw.name,
  preferred_username: raw.preferred_username,
  sub: String(raw.sub ?? raw.id ?? ""),
});

export const platformById = (
  platforms: readonly PlatformSettings[],
  id: string
) => platforms.find((platform) => platform.id === id);

export const PlatformClaimsSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  preferred_username: Schema.optional(Schema.String),
  sub: Schema.String,
});

export type PlatformClaims = typeof PlatformClaimsSchema.Type;

const encoder = new TextEncoder();

const placeholderEmail = (platformId: string, sub: string) =>
  Effect.gen(function* makePlaceholderEmail() {
    const digest = yield* Digest.Digest;
    const hex = yield* digest.digestHex(Digest.sha256, encoder.encode(sub));

    const readable = sub
      .toLowerCase()
      .replaceAll(/[^a-z0-9._-]/gu, "-")
      .slice(0, 32);

    return `${readable}-${hex.slice(0, 16)}@${platformId}${PLACEHOLDER_DOMAIN}`;
  }).pipe(Effect.provide(Digest.layerWebCrypto), Effect.orDie);

export interface PlatformProfile {
  readonly email: string;
  readonly emailVerified: false;
  readonly name: string;
}

export const profileOf = (
  platformId: string,
  claims: PlatformClaims
): Effect.Effect<PlatformProfile> =>
  placeholderEmail(platformId, claims.sub).pipe(
    Effect.map((email) => ({
      email,
      emailVerified: false,
      name: claims.name ?? claims.preferred_username ?? claims.sub,
    }))
  );
