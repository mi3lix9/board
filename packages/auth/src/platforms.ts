import { Config, Redacted, Result, Schema } from "effect";

import { AuthStartupError } from "./auth-startup-error.js";

export const PLATFORM_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/u;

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
  email: Schema.optional(Schema.String),
  emailVerified: Schema.optional(Schema.Union([Schema.Boolean, Schema.String])),
  email_verified: Schema.optional(
    Schema.Union([Schema.Boolean, Schema.String])
  ),
  id: Schema.optional(Schema.Union([Schema.String, Schema.Finite])),
  name: Schema.optional(Schema.String),
  preferred_username: Schema.optional(Schema.String),
  sub: Schema.optional(Schema.Union([Schema.String, Schema.Finite])),
});

export const claimsOfRawProfile = (
  raw: typeof RawProfile.Type
): PlatformClaims => ({
  email: raw.email,
  email_verified: raw.email_verified ?? raw.emailVerified,
  name: raw.name,
  preferred_username: raw.preferred_username,
  sub: String(raw.sub ?? raw.id ?? ""),
});

export const platformById = (
  platforms: readonly PlatformSettings[],
  id: string
) => platforms.find((platform) => platform.id === id);

export const PlatformClaimsSchema = Schema.Struct({
  email: Schema.optional(Schema.String),
  email_verified: Schema.optional(
    Schema.Union([Schema.Boolean, Schema.String])
  ),
  name: Schema.optional(Schema.String),
  preferred_username: Schema.optional(Schema.String),
  sub: Schema.String,
});

export type PlatformClaims = typeof PlatformClaimsSchema.Type;

const emailVerifiedOf = (claims: PlatformClaims) =>
  claims.email_verified === true || claims.email_verified === "true";

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

// @effect-diagnostics-next-line asyncFunction:off -- Better Auth's mapProfileToUser callback may return a Promise and the digest is Promise-based.
export const placeholderEmail = async (platformId: string, sub: string) => {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sub))
  );

  const readable = sub
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]/gu, "-")
    .slice(0, 32);

  return `${readable}-${toHex(digest).slice(0, 16)}@${platformId}.platform.invalid`;
};

export interface PlatformProfile {
  readonly email: string;
  readonly emailVerified: boolean;
  readonly name: string;
}

// @effect-diagnostics-next-line asyncFunction:off -- Better Auth's mapProfileToUser callback may return a Promise and the digest is Promise-based.
export const profileOf = async (
  platformId: string,
  claims: PlatformClaims,
  emailTaken: (email: string) => Promise<boolean>
): Promise<PlatformProfile> => {
  const name = claims.name ?? claims.preferred_username ?? claims.sub;
  const claimed = claims.email?.trim().toLowerCase();

  if (
    claimed !== undefined &&
    claimed !== "" &&
    emailVerifiedOf(claims) &&
    !(await emailTaken(claimed))
  ) {
    return { email: claimed, emailVerified: true, name };
  }

  return {
    email: await placeholderEmail(platformId, claims.sub),
    emailVerified: false,
    name,
  };
};
