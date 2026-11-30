import { Database } from "bun:sqlite";

import { apiKey } from "@better-auth/api-key";
import { oauthProvider } from "@better-auth/oauth-provider";
import { betterAuth, getCurrentAdapter } from "better-auth";
import type { BetterAuthOptions } from "better-auth";
import { APIError } from "better-auth/api";
import { getMigrations } from "better-auth/db/migration";
import { genericOAuth } from "better-auth/plugins";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { Pool } from "pg";

import { AuthConfig } from "./auth-config.js";
import type { AuthSettings } from "./auth-config.js";
import { AuthStartupError } from "./auth-startup-error.js";
import { ensureSqliteDirectory } from "./database-target.js";
import type { DatabaseTarget } from "./database-target.js";
import { platformOriginOf } from "./platform-origin.js";
import {
  RawProfile,
  claimsOfRawProfile,
  discoveryUrlOf,
  emailRefusal,
  isPlaceholderEmail,
  platformById,
  profileOf,
} from "./platforms.js";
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

const SQLITE_BUSY_TIMEOUT_MS = 5000;

const openSqlite = (filename: string) => {
  const database = new Database(filename);

  database.run(`PRAGMA busy_timeout = ${String(SQLITE_BUSY_TIMEOUT_MS)}`);
  database.run("PRAGMA journal_mode = WAL");

  return database;
};

const makeDatabase = (target: DatabaseTarget) =>
  target.kind === "postgres"
    ? Effect.acquireRelease(
        Effect.sync(
          () => new Pool({ connectionString: Redacted.value(target.url) })
        ),
        (pool) => Effect.promise(() => pool.end())
      )
    : ensureSqliteDirectory(target.filename).pipe(
        Effect.flatMap(() =>
          Effect.acquireRelease(
            Effect.sync(() => openSqlite(target.filename)),
            (database) =>
              Effect.sync(() => {
                database.close();
              })
          )
        )
      );

const decodeRawProfile = Schema.decodeUnknownEffect(RawProfile);

export interface PersonHooks {
  readonly admit: (
    candidate: Candidate,
    platformId: string | undefined
  ) => Promise<string | undefined>;
  readonly created: () => Promise<void>;
  readonly platformProfile: (
    platformId: string,
    // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Better Auth hands over the raw provider profile; `platformProfile` decodes it with `RawProfile` first.
    profile: unknown
  ) => Promise<{ email: string; emailVerified: boolean; name: string }>;
}

const EMAIL_DOMAIN_REFUSED = "email_domain_not_allowed";

const decodeHostedDomain = Schema.decodeUnknownOption(
  Schema.Struct({ hd: Schema.optional(Schema.String) })
);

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
          before: async (
            user: {
              readonly email: string;
              readonly emailVerified?: boolean | null | undefined;
            },
            context?: Parameters<typeof platformOriginOf>[0]
          ) => {
            const refusal = await hooks.admit(
              {
                email: user.email,
                emailVerified: user.emailVerified === true,
              },
              platformOriginOf(context)
            );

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
    user: {
      validateUserInfo: (data) => {
        const platform =
          data.source.oauth === undefined
            ? undefined
            : platformById(settings.platforms, data.source.oauth.providerId);

        const refusal =
          platform === undefined
            ? undefined
            : emailRefusal(platform, {
                email: data.user.email ?? "",
                emailVerified: data.user.emailVerified === true,
                hd: Option.getOrUndefined(
                  decodeHostedDomain(data.source.oauth?.profile)
                )?.hd,
              });

        return refusal === undefined
          ? undefined
          : { error: EMAIL_DOMAIN_REFUSED, errorDescription: refusal };
      },
    },
    basePath: AUTH_BASE_PATH,
    emailAndPassword: { enabled: true },
    plugins: [
      genericOAuth({
        config: settings.platforms.flatMap((platform) =>
          platform.clientId === undefined
            ? []
            : [
                {
                  clientId: platform.clientId,
                  clientSecret:
                    platform.clientSecret === undefined
                      ? undefined
                      : Redacted.value(platform.clientSecret),
                  discoveryUrl: discoveryUrlOf(platform.issuer),
                  mapProfileToUser: (profile) =>
                    hooks.platformProfile(platform.id, profile),
                  name: platform.name,
                  pkce: true,
                  providerId: platform.id,
                  scopes: ["openid", "email", "profile"],
                },
              ]
        ),
      }),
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
        clientRegistrationDefaultResources: [`${settings.publicUrl}/mcp`],
        clientRegistrationDefaultScopes: [BOARD_SCOPE],
        clientRegistrationRequirePKCE: true,
        consentPage: `${settings.publicUrl}/consent`,
        disableJwtPlugin: true,
        loginPage: `${settings.publicUrl}/sign-in`,
        resources: [`${settings.publicUrl}/mcp`],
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

const makeInstance = (
  settings: AuthSettings,
  database: Pool | Database,
  hooks: PersonHooks
) => betterAuth({ ...makeOptions(settings, hooks), database });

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
      const database = yield* makeDatabase(settings.database);
      const refreshers = new Set<Effect.Effect<void>>();
      const services = yield* Effect.context();
      const runPromise = Effect.runPromiseWith(services);

      // @effect-diagnostics-next-line asyncFunction:off -- the count must run inside Better Auth's transaction context, which a fiber would lose.
      const countPeople = async () => {
        // oxlint-disable-next-line no-use-before-define -- the hooks only run after the instance below exists.
        const context = await instance.$context;
        const adapter = await getCurrentAdapter(context.adapter);

        return await adapter.count({ model: "user" });
      };

      const instance = makeInstance(settings, database, {
        // @effect-diagnostics-next-line asyncFunction:off -- Better Auth's databaseHooks are Promise-returning callbacks.
        admit: async (candidate, platformId) => {
          const platform =
            platformId === undefined
              ? undefined
              : platformById(settings.platforms, platformId);

          const openPlatform = platform?.signup === "open";

          if (platform === undefined && isPlaceholderEmail(candidate.email)) {
            return `${candidate.email} is reserved for people who sign in through a platform in \`AUTH_PLATFORMS\`. Taking it would lock that person out. Fix: sign up with your own email address.`;
          }

          const decision = openPlatform
            ? { allowed: true as const }
            : decideSignup(settings.signup, candidate, await countPeople());

          return decision.allowed ? undefined : decision.reason;
        },
        created: () =>
          runPromise(
            Effect.forEach(refreshers, (refresh) => refresh, { discard: true })
          ),
        platformProfile: (platformId, profile) =>
          runPromise(
            Effect.all({
              platform: Effect.fromNullishOr(
                platformById(settings.platforms, platformId)
              ),
              raw: decodeRawProfile(profile),
            }).pipe(
              Effect.orDie,
              Effect.flatMap(({ platform, raw }) =>
                profileOf(platform, claimsOfRawProfile(raw))
              )
            )
          ),
      });

      yield* Effect.tryPromise({
        catch: migrationFailed,
        try: () => getMigrations(instance.options),
      }).pipe(
        Effect.flatMap(({ runMigrations }) =>
          Effect.tryPromise({ catch: migrationFailed, try: runMigrations })
        )
      );

      const onPersonCreated = (refresh: Effect.Effect<void>) =>
        Effect.sync(() => {
          refreshers.add(refresh);
        });

      return Auth.of({ instance, onPersonCreated, settings });
    })
  );
}
