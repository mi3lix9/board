import { Config, Context, Effect, Layer, Option, Redacted } from "effect";

import {
  DEFAULT_DATABASE_URL,
  parseDatabaseUrl,
  sqliteTarget,
} from "./database-target.js";
import type { DatabaseTarget } from "./database-target.js";
import { platformsConfig, parsePlatforms } from "./platforms.js";
import type { PlatformSettings } from "./platforms.js";
import { openSignup, signupConfig } from "./signup.js";
import type { SignupPolicy } from "./signup.js";

export interface GithubCredentials {
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted;
}

export interface AuthSettings {
  readonly database: DatabaseTarget;
  readonly github: Option.Option<GithubCredentials>;
  readonly platforms: readonly PlatformSettings[];
  readonly publicUrl: string;
  readonly secret: Redacted.Redacted;
  readonly signup: SignupPolicy;
}

const settingsConfig = Config.all({
  databaseUrl: Config.Redacted("DATABASE_URL").pipe(
    Config.withDefault(Redacted.make(DEFAULT_DATABASE_URL))
  ),
  githubClientId: Config.option(Config.String("GITHUB_CLIENT_ID")),
  githubClientSecret: Config.option(Config.Redacted("GITHUB_CLIENT_SECRET")),
  platforms: platformsConfig,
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

      const platforms = yield* Effect.fromResult(
        parsePlatforms(parsed.platforms)
      );

      return AuthConfig.of({
        database: yield* parseDatabaseUrl(Redacted.value(parsed.databaseUrl)),
        github: Option.zipWith(
          parsed.githubClientId,
          parsed.githubClientSecret,
          (clientId, clientSecret) => ({ clientId, clientSecret })
        ),
        platforms,
        publicUrl: normalizePublicUrl(parsed.publicUrl),
        secret: parsed.secret,
        signup: parsed.signup,
      });
    })
  );

  static settings(input: {
    readonly database?: DatabaseTarget;
    readonly platforms?: readonly PlatformSettings[];
    readonly publicUrl: string;
    readonly secret: string;
    readonly signup?: SignupPolicy;
  }) {
    return Layer.succeed(
      AuthConfig,
      AuthConfig.of({
        database: input.database ?? sqliteTarget(":memory:"),
        github: Option.none(),
        platforms: input.platforms ?? [],
        publicUrl: normalizePublicUrl(input.publicUrl),
        secret: Redacted.make(input.secret),
        signup: input.signup ?? openSignup,
      })
    );
  }
}
