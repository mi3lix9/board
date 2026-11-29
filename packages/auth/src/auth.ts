import { apiKey } from "@better-auth/api-key";
import { oauthProvider } from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import type { BetterAuthOptions } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { getAuthTables } from "better-auth/db";
import { getMigrations } from "better-auth/db/migration";
import { Context, Effect, Layer, Option, Redacted } from "effect";
import { Pool } from "pg";

import { AuthConfig } from "./auth-config.js";
import type { AuthSettings } from "./auth-config.js";
import { AuthStartupError } from "./auth-startup-error.js";

export const BOARD_SCOPE = "board";

export const API_TOKEN_PREFIX = "mbk_";

export const AUTH_BASE_PATH = "/api/auth";

const toBase64Url = (bytes: Uint8Array) =>
  btoa(String.fromCodePoint(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/[=]+$/u, "");

// @effect-diagnostics-next-line asyncFunction:off -- Better Auth's storeTokens hook is a Promise-returning callback.
export const hashToken = async (token: string) =>
  toBase64Url(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))
    )
  );

const migrationFailed = (cause: unknown) =>
  new AuthStartupError({
    message: `Auth database migration failed: ${String(cause)}. The database must be reachable and writable. Fix: check \`DATABASE_URL\` and run \`bun run env:check\`.`,
  });

const makeDatabase = (settings: AuthSettings) =>
  Option.match(settings.databaseUrl, {
    onNone: () => Effect.succeed({ database: undefined }),
    onSome: (url) =>
      Effect.acquireRelease(
        Effect.sync(() => new Pool({ connectionString: Redacted.value(url) })),
        (pool) => Effect.promise(() => pool.end())
      ).pipe(Effect.map((pool) => ({ database: pool }))),
  });

const makeOptions = (settings: AuthSettings) =>
  ({
    baseURL: settings.publicUrl,
    basePath: AUTH_BASE_PATH,
    emailAndPassword: { enabled: true },
    plugins: [
      apiKey({
        defaultPrefix: API_TOKEN_PREFIX,
        enableSessionForAPIKeys: false,
        rateLimit: { enabled: false },
      }),
      oauthProvider({
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationAllowedScopes: [BOARD_SCOPE, "offline_access"],
        clientRegistrationDefaultApplicationType: "infer",
        clientRegistrationDefaultScopes: [BOARD_SCOPE],
        clientRegistrationRequirePKCE: true,
        consentPage: `${settings.publicUrl}/consent`,
        disableJwtPlugin: true,
        loginPage: `${settings.publicUrl}/sign-in`,
        scopes: [BOARD_SCOPE, "offline_access"],
        storeClientSecret: "encrypted",
        storeTokens: { hash: hashToken },
      }),
    ],
    secret: Redacted.value(settings.secret),
    socialProviders: Option.match(settings.github, {
      onNone: () => ({}),
      onSome: (github) => ({
        github: {
          clientId: github.clientId,
          clientSecret: Redacted.value(github.clientSecret),
        },
      }),
    }),
  }) satisfies BetterAuthOptions;

const memoryDatabase = (options: BetterAuthOptions) =>
  memoryAdapter(
    Object.fromEntries(
      Object.values(getAuthTables(options)).map((table) => [
        table.modelName,
        [],
      ])
    )
  );

const makeInstance = (
  settings: AuthSettings,
  database: Pool | ReturnType<typeof memoryAdapter> | undefined
) => {
  const options = makeOptions(settings);

  return betterAuth({
    ...options,
    database: database ?? memoryDatabase(options),
  });
};

export type BetterAuthInstance = ReturnType<typeof makeInstance>;

export class Auth extends Context.Service<
  Auth,
  {
    readonly instance: BetterAuthInstance;
    readonly settings: AuthSettings;
  }
>()("@mighty-board/auth/Auth") {
  static readonly layer = Layer.effect(
    Auth,
    Effect.gen(function* buildAuth() {
      const settings = yield* AuthConfig;
      const { database } = yield* makeDatabase(settings);
      const instance = makeInstance(settings, database);

      if (Option.isSome(settings.databaseUrl)) {
        yield* Effect.tryPromise({
          catch: migrationFailed,
          try: () => getMigrations(instance.options),
        }).pipe(
          Effect.flatMap(({ runMigrations }) =>
            Effect.tryPromise({ catch: migrationFailed, try: runMigrations })
          )
        );
      }

      return Auth.of({ instance, settings });
    })
  );
}
