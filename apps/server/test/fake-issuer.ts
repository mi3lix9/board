import { BunHttpServer } from "@effect/platform-bun";
import { Context, Effect, Layer } from "effect";
import type { Schema } from "effect";
import { HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SignJWT, exportJWK, generateKeyPair } from "jose";

const KID = "fake-issuer-key";

const json = (body: Schema.Json, status = 200) =>
  HttpServerResponse.fromWeb(Response.json(body, { status }));

export interface FakeIssuer {
  readonly audience: string;
  readonly issuer: string;
  readonly mint: (sub: string) => Effect.Effect<string>;
}

export const startFakeIssuer = (audience: string) =>
  Effect.gen(function* start() {
    const { privateKey, publicKey } = yield* Effect.promise(() =>
      generateKeyPair("RS256")
    );

    const publicJwk = yield* Effect.promise(() => exportJWK(publicKey));
    const address = { issuer: "" };

    const handler = Effect.gen(function* handle() {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const web = yield* HttpServerRequest.toWeb(request);
      const { pathname } = new URL(web.url);

      if (pathname === "/.well-known/openid-configuration") {
        return json({
          authorization_endpoint: `${address.issuer}/authorize`,
          issuer: address.issuer,
          jwks_uri: `${address.issuer}/jwks`,
          token_endpoint: `${address.issuer}/token`,
        });
      }

      return pathname === "/jwks"
        ? json({ keys: [{ ...publicJwk, alg: "RS256", kid: KID, use: "sig" }] })
        : json({ error: "not_found" }, 404);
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

    const mint = (sub: string) =>
      Effect.promise(() =>
        new SignJWT({ name: sub })
          .setProtectedHeader({ alg: "RS256", kid: KID })
          .setIssuer(address.issuer)
          .setAudience(audience)
          .setSubject(sub)
          .setIssuedAt()
          .setExpirationTime("1h")
          .sign(privateKey)
      );

    const issuer: FakeIssuer = { audience, issuer: address.issuer, mint };

    return issuer;
  });
