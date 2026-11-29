import { Schema } from "effect";

export const PrincipalKind = Schema.Literals([
  "person",
  "token",
  "mcp",
  "platform",
]);

export const PrincipalSchema = Schema.Struct({
  displayName: Schema.String,
  handle: Schema.String,
  id: Schema.String,
  kind: PrincipalKind,
  profile: Schema.optional(Schema.String),
});

export type Principal = typeof PrincipalSchema.Type;

export const PROFILE_HEADER = "x-board-as";

const PROFILE_PATTERN = /^[\w .@-]{1,64}$/u;

export const parseProfile = (value: string | null | undefined) => {
  const trimmed = value?.trim() ?? "";

  return PROFILE_PATTERN.test(trimmed) ? trimmed : undefined;
};

export const handleFromEmail = (email: string) => {
  const local = (email.split("@")[0] ?? "").toLowerCase();
  const cleaned = local.replaceAll(/[^a-z0-9._-]/gu, "-").slice(0, 32);

  return cleaned === "" ? "person" : cleaned;
};

export const actorLabel = (principal: Principal) =>
  principal.profile === undefined
    ? principal.displayName
    : `${principal.profile} via ${principal.displayName}`;
