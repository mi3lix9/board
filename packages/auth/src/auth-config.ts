import { Config, Context, Effect, Layer, Option, Redacted } from "effect";

import { openSignup, signupConfig } from "./signup.js";
import type { SignupPolicy } from "./signup.js";

export interface GithubCredentials {
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted;
}

export interface AuthSettings {
  readonly databaseUrl: Option.Option<Redacted.Redacted>;
  readonly github: Option.Option<GithubCredentials>;
  readonly publicUrl: string;
  readonly secret: Redacted.Redacted;
  readonly signup: SignupPolicy;
}

const settingsConfig = Config.all({
  databaseUrl: Config.option(Config.Redacted("DATABASE_URL")),
  githubClientId: Config.option(Config.String("GITHUB_CLIENT_ID")),
  githubClientSecret: Config.option(Config.Redacted("GITHUB_CLIENT_SECRET")),
  publicUrl: Config.String("PUBLIC_URL"),
  secret: Config.Redacted("AUTH_SECRET"),
  signup: signupConfig("closed"),
});

export const normalizePublicUrl = (value: string) => value.replace(/\/+$/u, "");

export class AuthConfig extends Context.Service<AuthConfig, AuthSettings>()(
  "@mighty-board/auth/AuthConfig"
) {
  static readonly layer = Layer.effect(
    AuthConfig,
    Effect.gen(function* readAuthConfig() {
      const parsed = yield* settingsConfig;

      return AuthConfig.of({
        databaseUrl: parsed.databaseUrl,
        github: Option.zipWith(
          parsed.githubClientId,
          parsed.githubClientSecret,
          (clientId, clientSecret) => ({ clientId, clientSecret })
        ),
        publicUrl: normalizePublicUrl(parsed.publicUrl),
        secret: parsed.secret,
        signup: parsed.signup,
      });
    })
  );

  static settings(input: {
    readonly databaseUrl?: string;
    readonly publicUrl: string;
    readonly secret: string;
    readonly signup?: SignupPolicy;
  }) {
    return Layer.succeed(
      AuthConfig,
      AuthConfig.of({
        databaseUrl:
          input.databaseUrl === undefined
            ? Option.none()
            : Option.some(Redacted.make(input.databaseUrl)),
        github: Option.none(),
        publicUrl: normalizePublicUrl(input.publicUrl),
        secret: Redacted.make(input.secret),
        signup: input.signup ?? openSignup,
      })
    );
  }
}
