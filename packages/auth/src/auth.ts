import { apiKey } from "@better-auth/api-key";
import { oauthProvider } from "@better-auth/oauth-provider";
import { betterAuth } from "better-auth";
import type { BetterAuthOptions } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { APIError } from "better-auth/api";
import { getAuthTables } from "better-auth/db";
import { getMigrations } from "better-auth/db/migration";
import { Context, Effect, Layer, Option, Redacted } from "effect";
import { Pool } from "pg";

import { AuthConfig } from "./auth-config.js";
import type { AuthSettings } from "./auth-config.js";
import { AuthStartupError } from "./auth-startup-error.js";
import { decideSignup } from "./signup.js";
import type { Candidate } from "./signup.js";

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

export interface PersonHooks {
  readonly admit: (candidate: Candidate) => Promise<string | undefined>;
  readonly created: () => Promise<void>;
}

const makeOptions = (settings: AuthSettings, hooks: PersonHooks) =>
  ({
    databaseHooks: {
      user: {
        create: {
          // @effect-diagnostics-next-line asyncFunction:off -- Better Auth's databaseHooks are Promise-returning callbacks.
          after: async () => {
            await hooks.created();
          },
          // @effect-diagnostics-next-line asyncFunction:off -- Better Auth's databaseHooks are Promise-returning callbacks.
          before: async (user: {
            readonly email: string;
            readonly emailVerified?: boolean | null | undefined;
          }) => {
            const refusal = await hooks.admit({
              email: user.email,
              emailVerified: user.emailVerified === true,
            });

            if (refusal !== undefined) {
              // oxlint-disable-next-line only-throw-error -- Better Auth turns a thrown APIError into the HTTP refusal.
              throw new APIError("FORBIDDEN", { message: refusal });
            }
          },
        },
        update: {
          // @effect-diagnostics-next-line asyncFunction:off -- Better Auth's databaseHooks are Promise-returning callbacks.
          after: async () => {
            await hooks.created();
          },
        },
      },
    },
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
  database: Pool | ReturnType<typeof memoryAdapter> | undefined,
  hooks: PersonHooks
) => {
  const options = makeOptions(settings, hooks);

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
    readonly onPersonCreated: (
      refresh: Effect.Effect<void>
    ) => Effect.Effect<void>;
    readonly settings: AuthSettings;
  }
>()("@mighty-board/auth/Auth") {
  static readonly layer = Layer.effect(
    Auth,
    Effect.gen(function* buildAuth() {
      const settings = yield* AuthConfig;
      const { database } = yield* makeDatabase(settings);
      const refreshers = new Set<Effect.Effect<void>>();
      const services = yield* Effect.context();
      const runPromise = Effect.runPromiseWith(services);

      const countPeople = Effect.promise(
        // oxlint-disable-next-line no-use-before-define -- the hooks only run after the instance below exists.
        () => instance.$context
      ).pipe(
        Effect.flatMap((context) =>
          Effect.promise(() => context.adapter.count({ model: "user" }))
        )
      );

      const instance = makeInstance(settings, database, {
        admit: (candidate) =>
          runPromise(
            countPeople.pipe(
              Effect.map((people) =>
                decideSignup(settings.signup, candidate, people)
              ),
              Effect.map((decision) =>
                decision.allowed ? undefined : decision.reason
              )
            )
          ),
        created: () =>
          runPromise(
            Effect.forEach(refreshers, (refresh) => refresh, { discard: true })
          ),
      });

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

      const onPersonCreated = (refresh: Effect.Effect<void>) =>
        Effect.sync(() => {
          refreshers.add(refresh);
        });

      return Auth.of({ instance, onPersonCreated, settings });
    })
  );
}
