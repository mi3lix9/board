import { BunHttpServer } from "@effect/platform-bun";
import { Context, Effect, Layer } from "effect";
import type { Schema } from "effect";
import { HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import type { CryptoKey } from "jose";

export interface Identity {
  readonly email?: Schema.Json;
  readonly email_verified?: Schema.Json;
  readonly hd?: Schema.Json;
  readonly name?: string;
  readonly preferred_username?: string;
  readonly sub: string;
}

export interface MintOptions {
  readonly audience?: string;
  readonly expiresInSeconds?: number;
  readonly issuer?: string;
  readonly kid?: string;
  readonly signWithForeignKey?: boolean;
}

export interface Authorization {
  readonly codeChallenge: string | null;
  readonly codeChallengeMethod: string | null;
  readonly scope: string | null;
}

export interface FakePlatformServer {
  readonly audience: string;
  readonly authorizations: () => readonly Authorization[];
  readonly clientId: string;
  readonly issuer: string;
  readonly loginAs: (identity: Identity) => Effect.Effect<void>;
  readonly mint: (
    identity: Identity,
    options?: MintOptions
  ) => Effect.Effect<string>;
}

const KID = "fake-key-1";

const lifetimeOf = (seconds: number) =>
  seconds >= 0
    ? `${String(seconds)} seconds`
    : `${String(-seconds)} seconds ago`;

const toBase64Url = (bytes: Uint8Array) =>
  btoa(String.fromCodePoint(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/[=]+$/u, "");

const challengeOf = (verifier: string) =>
  Effect.promise(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))
  ).pipe(Effect.map((digest) => toBase64Url(new Uint8Array(digest))));

interface PendingCode {
  readonly challenge: string | null;
  readonly identity: Identity;
  readonly nonce: string | null;
}

const json = (body: Schema.Json, status = 200) =>
  HttpServerResponse.fromWeb(Response.json(body, { status }));

export const startFakePlatform = (clientId: string, audience: string) =>
  Effect.gen(function* start() {
    const signing = yield* Effect.promise(() => generateKeyPair("RS256"));
    const foreign = yield* Effect.promise(() => generateKeyPair("RS256"));
    const publicJwk = yield* Effect.promise(() => exportJWK(signing.publicKey));
    const pending = new Map<string, PendingCode>();
    const seen: Authorization[] = [];
    const nobody: Identity = { sub: "nobody" };
    const current = { identity: nobody };
    const address = { issuer: "" };

    const sign = (
      key: CryptoKey,
      claims: { readonly nonce?: string },
      identity: Identity,
      options: MintOptions
    ) =>
      Effect.promise(() =>
        new SignJWT({ ...identity, ...claims })
          .setProtectedHeader({ alg: "RS256", kid: options.kid ?? KID })
          .setIssuer(options.issuer ?? address.issuer)
          .setAudience(options.audience ?? audience)
          .setSubject(identity.sub)
          .setIssuedAt()
          .setExpirationTime(lifetimeOf(options.expiresInSeconds ?? 3600))
          .sign(key)
      );

    const mint = (identity: Identity, options: MintOptions = {}) =>
      sign(
        options.signWithForeignKey === true
          ? foreign.privateKey
          : signing.privateKey,
        {},
        identity,
        options
      );

    const authorize = (url: URL) =>
      Effect.sync(() => {
        const code = `code-${String(seen.length)}-${String(pending.size)}`;

        seen.push({
          codeChallenge: url.searchParams.get("code_challenge"),
          codeChallengeMethod: url.searchParams.get("code_challenge_method"),
          scope: url.searchParams.get("scope"),
        });

        pending.set(code, {
          challenge: url.searchParams.get("code_challenge"),
          identity: current.identity,
          nonce: url.searchParams.get("nonce"),
        });

        const target = new URL(url.searchParams.get("redirect_uri") ?? "");
        target.searchParams.set("code", code);
        target.searchParams.set("state", url.searchParams.get("state") ?? "");

        return HttpServerResponse.fromWeb(
          new Response(null, {
            headers: { location: target.toString() },
            status: 302,
          })
        );
      });

    const token = Effect.fnUntraced(function* token(request: Request) {
      const form = new URLSearchParams(
        yield* Effect.promise(() => request.text())
      );

      const found = pending.get(form.get("code") ?? "");
      pending.delete(form.get("code") ?? "");

      if (found === undefined) {
        return json({ error: "invalid_grant" }, 400);
      }

      const verifierChallenge = yield* challengeOf(
        form.get("code_verifier") ?? ""
      );

      if (found.challenge !== null && found.challenge !== verifierChallenge) {
        return json({ error: "invalid_grant" }, 400);
      }

      const idToken = yield* sign(
        signing.privateKey,
        found.nonce === null ? {} : { nonce: found.nonce },
        found.identity,
        { audience: clientId }
      );

      return json({
        access_token: "opaque-access-token",
        expires_in: 3600,
        id_token: idToken,
        token_type: "Bearer",
      });
    });

    const jwks = {
      keys: [{ ...publicJwk, alg: "RS256", kid: KID, use: "sig" }],
    };

    const handler = Effect.gen(function* handle() {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const web = yield* HttpServerRequest.toWeb(request);
      const url = new URL(web.url);

      if (url.pathname === "/.well-known/openid-configuration") {
        return json({
          authorization_endpoint: `${address.issuer}/authorize`,
          id_token_signing_alg_values_supported: ["RS256"],
          issuer: address.issuer,
          jwks_uri: `${address.issuer}/jwks`,
          token_endpoint: `${address.issuer}/token`,
        });
      }

      if (url.pathname === "/jwks") {
        return json(jwks);
      }

      if (url.pathname === "/authorize") {
        return yield* authorize(url);
      }

      if (url.pathname === "/token") {
        return yield* token(web);
      }

      return json({ error: "not_found" }, 404);
    }).pipe(Effect.orDie);

    const context = yield* Layer.build(
      HttpServer.serve(handler).pipe(
        Layer.provideMerge(
          BunHttpServer.layer({ hostname: "127.0.0.1", port: 0 })
        )
      )
    );

    address.issuer = HttpServer.formatAddress(
      Context.get(context, HttpServer.HttpServer).address
    );

    const server: FakePlatformServer = {
      audience,
      authorizations: () => seen,
      clientId,
      issuer: address.issuer,
      loginAs: (identity) =>
        Effect.sync(() => {
          current.identity = identity;
        }),
      mint,
    };

    return server;
  });
