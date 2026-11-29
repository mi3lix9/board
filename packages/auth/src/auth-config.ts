import { Config, Context, Effect, Layer, Option, Redacted } from "effect";

export interface GithubCredentials {
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted;
}

export interface AuthSettings {
  readonly databaseUrl: Option.Option<Redacted.Redacted>;
  readonly github: Option.Option<GithubCredentials>;
  readonly publicUrl: string;
  readonly secret: Redacted.Redacted;
}

const settingsConfig = Config.all({
  databaseUrl: Config.option(Config.Redacted("DATABASE_URL")),
  githubClientId: Config.option(Config.String("GITHUB_CLIENT_ID")),
  githubClientSecret: Config.option(Config.Redacted("GITHUB_CLIENT_SECRET")),
  publicUrl: Config.String("PUBLIC_URL"),
  secret: Config.Redacted("AUTH_SECRET"),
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
      });
    })
  );

  static settings(input: {
    readonly databaseUrl?: string;
    readonly publicUrl: string;
    readonly secret: string;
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
      })
    );
  }
}
