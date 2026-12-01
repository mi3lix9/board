import { Effect, Schema } from "effect";

import { Failure } from "./result.js";

export const SECRETS = [
  {
    about: "Google OAuth client ID for sign-in",
    name: "google-client-id",
  },
  {
    about: "Google OAuth client secret for sign-in",
    name: "google-client-secret",
  },
  {
    about: "Cloudflare tunnel token for the cloudflare reach",
    name: "cloudflare-tunnel-token",
  },
] as const;

export const SecretNameSchema = Schema.Literals(
  SECRETS.map((secret) => secret.name)
);

export type SecretName = typeof SecretNameSchema.Type;

export const parseSecretName = (name: string) =>
  Schema.decodeUnknownEffect(SecretNameSchema)(name).pipe(
    Effect.mapError(
      (cause) =>
        new Failure({
          cause,
          fix: "`./board secret list`",
          message: `Unknown secret "${name}". Only ${SECRETS.map((secret) => secret.name).join(", ")} exist.`,
        })
    )
  );

const SingleTokenSchema = Schema.String.check(
  Schema.isPattern(/^[^\s'\\]+$/u, { message: "one token without quotes" })
);

export const parseSecretValue = (name: SecretName, raw: string) =>
  Schema.decodeEffect(SingleTokenSchema)(raw.trim()).pipe(
    Effect.mapError(
      (cause) =>
        new Failure({
          cause,
          fix: `\`./board secret set ${name}\``,
          message: `The value for ${name} is empty or has whitespace, a quote or a backslash. A secret is one token.`,
        })
    )
  );
