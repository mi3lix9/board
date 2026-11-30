import { Config, Effect, Option, Redacted, Result, Schema } from "effect";
import * as Digest from "effect/crypto/Digest";

import { AuthStartupError } from "./auth-startup-error.js";
import { normalizeEmail } from "./signup.js";

export const PLATFORM_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/u;

const RESERVED_IDS = new Set(["credential", "github"]);

const PLACEHOLDER_DOMAIN = ".platform.invalid";

export const isPlaceholderEmail = (email: string) =>
  email.trim().toLowerCase().endsWith(PLACEHOLDER_DOMAIN);

export type PlatformSignup = "open" | "policy";

export const GOOGLE_ISSUER = "https://accounts.google.com";

const DOMAIN_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/u;

export interface PlatformSettings {
  readonly audience: string | undefined;
  readonly clientId: string | undefined;
  readonly clientSecret: Redacted.Redacted | undefined;
  readonly domains: readonly string[];
  readonly id: string;
  readonly issuer: string;
  readonly name: string;
  readonly signup: PlatformSignup;
  readonly trustEmail: boolean;
}

const PlatformJson = Schema.Array(
  Schema.Struct({
    audience: Schema.optional(Schema.String),
    clientId: Schema.optional(Schema.String),
    clientSecret: Schema.optional(Schema.String),
    domains: Schema.optional(Schema.Array(Schema.String)),
    id: Schema.String.check(Schema.isPattern(PLATFORM_ID_PATTERN)),
    issuer: Schema.String,
    name: Schema.String,
    signup: Schema.optional(Schema.Literals(["open", "policy"])),
    trustEmail: Schema.optional(Schema.Boolean),
  })
);

const decodeJson = Schema.decodeUnknownResult(
  Schema.fromJsonString(PlatformJson)
);

const EXAMPLE =
  '[{"id":"jaicome","name":"Jaicome","issuer":"https://auth.jaicome.example","clientId":"board","audience":"board"}]';

const invalid = (detail: string) =>
  new AuthStartupError({
    message: `AUTH_PLATFORMS is invalid: ${detail}. It is a JSON array of platforms with an \`id\` (lowercase letters, digits and dashes, at most 32), a \`name\`, an https \`issuer\`, and optional \`clientId\`, \`clientSecret\`, \`audience\`, \`signup\` ("open" or "policy"), \`trustEmail\` and \`domains\`. Fix: correct \`AUTH_PLATFORMS\`, for example \`${EXAMPLE}\`.`,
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

const domainsProblem = (
  id: string,
  trustEmail: boolean,
  domains: readonly string[]
): string | undefined => {
  if (domains.length > 0 && !trustEmail) {
    return `platform "${id}" lists domains but does not set trustEmail, and domains are checked against the email it vouches for`;
  }

  const bad = domains.find(
    (domain) => !DOMAIN_PATTERN.test(normalizeEmail(domain))
  );

  return bad === undefined
    ? undefined
    : `platform "${id}" lists domain "${bad}", which is not a host name like acme.example`;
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
    .map(
      (entry) =>
        issuerProblem(entry.issuer) ??
        domainsProblem(entry.id, entry.trustEmail === true, entry.domains ?? [])
    )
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
      domains: (entry.domains ?? []).map((domain) => normalizeEmail(domain)),
      id: entry.id,
      issuer: trimIssuer(entry.issuer),
      name: entry.name,
      signup: entry.signup ?? "policy",
      trustEmail: entry.trustEmail === true,
    }))
  );
};

export const platformsConfig = Config.String("AUTH_PLATFORMS").pipe(
  Config.withDefault("")
);

const EmailClaims = {
  email: Schema.optional(Schema.Unknown),
  email_verified: Schema.optional(Schema.Unknown),
  hd: Schema.optional(Schema.Unknown),
};

const decodeText = Schema.decodeUnknownOption(Schema.String);

export type ClaimValue = PlatformClaims[keyof typeof EmailClaims];

export const claimText = (claim: ClaimValue) =>
  Option.getOrUndefined(decodeText(claim));

export const RawProfile = Schema.Struct({
  ...EmailClaims,
  id: Schema.optional(Schema.Union([Schema.String, Schema.Finite])),
  name: Schema.optional(Schema.String),
  preferred_username: Schema.optional(Schema.String),
  sub: Schema.optional(Schema.Union([Schema.String, Schema.Finite])),
});

export const claimsOfRawProfile = (
  raw: typeof RawProfile.Type
): PlatformClaims => ({
  email: raw.email,
  email_verified: raw.email_verified,
  hd: raw.hd,
  name: raw.name,
  preferred_username: raw.preferred_username,
  sub: String(raw.sub ?? raw.id ?? ""),
});

export const platformById = (
  platforms: readonly PlatformSettings[],
  id: string
) => platforms.find((platform) => platform.id === id);

export const PlatformClaimsSchema = Schema.Struct({
  ...EmailClaims,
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
  readonly emailVerified: boolean;
  readonly name: string;
}

export const profileOf = (
  platform: PlatformSettings,
  claims: PlatformClaims
): Effect.Effect<PlatformProfile> => {
  const name = claims.name ?? claims.preferred_username ?? claims.sub;

  const verified =
    claims.email_verified === true || claims.email_verified === "true";

  const claimedEmail = claimText(claims.email);

  return platform.trustEmail && verified && claimedEmail !== undefined
    ? Effect.succeed({
        email: normalizeEmail(claimedEmail),
        emailVerified: true,
        name,
      })
    : placeholderEmail(platform.id, claims.sub).pipe(
        Effect.map((email) => ({ email, emailVerified: false, name }))
      );
};

interface EmailEvidence {
  readonly email: string;
  readonly emailVerified: boolean;
  readonly hd: string | undefined;
}

const domainOf = (email: string) =>
  normalizeEmail(email.slice(email.lastIndexOf("@") + 1));

export const emailRefusal = (
  platform: PlatformSettings,
  evidence: EmailEvidence
): string | undefined => {
  if (platform.domains.length === 0) {
    return undefined;
  }

  const allowed = platform.domains.join(", ");
  const fix = `Fix: sign in with an account in ${allowed}, or add its domain to \`domains\` for ${platform.id} in \`AUTH_PLATFORMS\`.`;

  if (!evidence.emailVerified) {
    return `${platform.name} did not vouch for a verified email, and this board admits only verified addresses in ${allowed}. ${fix}`;
  }

  const domain = domainOf(evidence.email);

  if (!platform.domains.includes(domain)) {
    return `${evidence.email} is in ${domain}, and ${platform.name} sign-in is limited to ${allowed}. ${fix}`;
  }

  const hostedDomain =
    evidence.hd === undefined ? undefined : normalizeEmail(evidence.hd);

  return platform.issuer === GOOGLE_ISSUER &&
    (hostedDomain === undefined || !platform.domains.includes(hostedDomain))
    ? `${evidence.email} is not a Google Workspace account of ${allowed}, and a personal Google account can use a company address. ${fix}`
    : undefined;
};
