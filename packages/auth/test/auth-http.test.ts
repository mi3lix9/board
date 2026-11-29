import { expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";

import { ApiTokens, PrincipalResolver, Unauthenticated } from "../src/index.js";
import type { JsonBody } from "./harness.js";
import {
  PUBLIC_URL,
  cookieOf,
  readJson,
  send,
  sendJson,
  signUp,
  testAuth,
} from "./harness.js";

const resolveWith = (headers: Record<string, string>) =>
  PrincipalResolver.pipe(
    Effect.flatMap((resolver) => resolver.resolve(new Headers(headers)))
  );

const Registered = Schema.Struct({
  application_type: Schema.optional(Schema.String),
  client_id: Schema.String,
});

const Discovery = Schema.Struct({
  authorization_endpoint: Schema.optional(Schema.String),
  authorization_servers: Schema.optional(Schema.Array(Schema.String)),
  code_challenge_methods_supported: Schema.optional(
    Schema.Array(Schema.String)
  ),
  issuer: Schema.optional(Schema.String),
  registration_endpoint: Schema.optional(Schema.String),
  resource: Schema.optional(Schema.String),
  token_endpoint: Schema.optional(Schema.String),
});

const TokenResponse = Schema.Struct({ access_token: Schema.String });

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCodePoint(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/[=]+$/u, "");

const pkcePair = Effect.gen(function* makePkcePair() {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));

  const digest = yield* Effect.promise(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))
  );

  return { challenge: base64Url(new Uint8Array(digest)), verifier };
});

const register = (body: JsonBody) =>
  sendJson("/api/auth/oauth2/register", {
    client_name: "Test Agent",
    token_endpoint_auth_method: "none",
    ...body,
  });

const REDIRECT = "http://127.0.0.1:53682/callback";

const authorize = Effect.fnUntraced(function* authorize(
  cookie: string,
  clientId: string,
  challenge: string,
  method: string
) {
  const query = new URLSearchParams({
    client_id: clientId,
    code_challenge: challenge,
    code_challenge_method: method,
    redirect_uri: REDIRECT,
    response_type: "code",
    scope: "board",
    state: "state-1",
  });

  return yield* send(`/api/auth/oauth2/authorize?${query.toString()}`, {
    headers: { cookie },
  });
});

const exchange = (clientId: string, code: string, verifier: string) =>
  send("/api/auth/oauth2/token", {
    body: new URLSearchParams({
      client_id: clientId,
      code,
      code_verifier: verifier,
      grant_type: "authorization_code",
      redirect_uri: REDIRECT,
    }),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    method: "POST",
  });

const approve = Effect.fnUntraced(function* approve(
  cookie: string,
  consentUrl: string,
  decision: "approve" | "deny"
) {
  const page = new URL(consentUrl);

  return yield* send("/consent", {
    body: new URLSearchParams({
      decision,
      oauth_query: page.search.slice(1),
      scope: "board",
    }),
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie,
    },
    method: "POST",
  });
});

const connect = Effect.fnUntraced(function* connect(cookie: string) {
  const registered = yield* readJson(
    Registered,
    yield* register({
      redirect_uris: [REDIRECT],
    })
  );

  const pkce = yield* pkcePair;

  const authorized = yield* authorize(
    cookie,
    registered.client_id,
    pkce.challenge,
    "S256"
  );

  const consentUrl = authorized.headers.get("location") ?? "";
  const approved = yield* approve(cookie, consentUrl, "approve");
  const callback = new URL(approved.headers.get("location") ?? "");

  return {
    clientId: registered.client_id,
    code: callback.searchParams.get("code") ?? "",
    consentUrl,
    pkce,
  };
});

it.layer(testAuth())("auth over HTTP", (suite) => {
  suite.effect(
    "resolves a signed-up and signed-in person from the session cookie",
    () =>
      Effect.gen(function* sessionFlow() {
        yield* signUp("ann@example.com", "Ann Person");

        const signedIn = yield* sendJson("/api/auth/sign-in/email", {
          email: "ann@example.com",
          password: "password1234",
        });

        expect(signedIn.status).toBe(200);

        const principal = yield* resolveWith({ cookie: cookieOf(signedIn) });

        expect(principal.kind).toBe("person");
        expect(principal.id.startsWith("user:")).toBe(true);
        expect(principal.displayName).toBe("Ann Person");
        expect(principal.handle).toBe("ann");
        expect(principal.profile).toBeUndefined();
      })
  );

  suite.effect("refuses callers with no credentials or a garbage bearer", () =>
    Effect.gen(function* anonymous() {
      const none = yield* Effect.flip(resolveWith({}));

      const garbage = yield* Effect.flip(
        resolveWith({ authorization: "Bearer not-a-token" })
      );

      const fakeApi = yield* Effect.flip(
        resolveWith({ authorization: "Bearer mbk_notarealtoken" })
      );

      expect(none).toBeInstanceOf(Unauthenticated);
      expect(garbage).toBeInstanceOf(Unauthenticated);
      expect(fakeApi).toBeInstanceOf(Unauthenticated);
    })
  );

  suite.effect("creates, lists, resolves and revokes API tokens", () =>
    Effect.gen(function* tokenFlow() {
      const cookie = yield* signUp("bob@example.com", "Bob");
      const person = yield* resolveWith({ cookie });
      const tokens = yield* ApiTokens;
      const personId = person.id.slice("user:".length);

      const created = yield* tokens.create(personId, "ci agent");
      const listed = yield* tokens.list(personId);

      expect(created.token.startsWith("mbk_")).toBe(true);
      expect(listed.map((token) => token.id)).toEqual([created.id]);
      expect(JSON.stringify(listed)).not.toContain(created.token);

      const bearer = { authorization: `Bearer ${created.token}` };
      const viaToken = yield* resolveWith(bearer);

      expect(viaToken.kind).toBe("token");
      expect(viaToken.id).toBe(person.id);

      const stranger = yield* tokens
        .revoke("someone-else", created.id)
        .pipe(Effect.flip);

      expect(stranger._tag).toBe("TokenNotFound");
      expect((yield* resolveWith(bearer)).id).toBe(person.id);

      yield* tokens.revoke(personId, created.id);

      expect(yield* Effect.flip(resolveWith(bearer))).toBeInstanceOf(
        Unauthenticated
      );
      expect(yield* tokens.list(personId)).toEqual([]);
    })
  );

  suite.effect("many requests with one token are never rate limited", () =>
    Effect.gen(function* noRateLimit() {
      const cookie = yield* signUp("rate@example.com", "Rate");
      const person = yield* resolveWith({ cookie });
      const tokens = yield* ApiTokens;

      const created = yield* tokens.create(
        person.id.slice("user:".length),
        "busy"
      );

      const results = yield* Effect.forEach(
        Array.from({ length: 25 }, (_, index) => index),
        () => resolveWith({ authorization: `Bearer ${created.token}` })
      );

      expect(results).toHaveLength(25);
    })
  );

  suite.effect("X-Board-As sets the profile on sessions and tokens", () =>
    Effect.gen(function* profileHeader() {
      const cookie = yield* signUp("cat@example.com", "Cat");
      const person = yield* resolveWith({ cookie });
      const tokens = yield* ApiTokens;

      const created = yield* tokens.create(
        person.id.slice("user:".length),
        "t"
      );

      const viaToken = yield* resolveWith({
        authorization: `Bearer ${created.token}`,
        "x-board-as": "release-bot",
      });

      const viaCookie = yield* resolveWith({ cookie, "x-board-as": "scribe" });
      const bad = yield* resolveWith({ cookie, "x-board-as": "<script>" });

      expect(viaToken.profile).toBe("release-bot");
      expect(viaCookie.profile).toBe("scribe");
      expect(bad.profile).toBeUndefined();
    })
  );

  suite.effect("publishes discovery documents that advertise PUBLIC_URL", () =>
    Effect.gen(function* discovery() {
      const server = yield* readJson(
        Discovery,
        yield* send("/.well-known/oauth-authorization-server", {
          headers: {
            host: "attacker.example",
            "x-forwarded-host": "attacker.example",
          },
        })
      );

      const resource = yield* readJson(
        Discovery,
        yield* send("/.well-known/oauth-protected-resource", {
          headers: { host: "attacker.example" },
        })
      );

      expect(server.issuer).toBe(`${PUBLIC_URL}/api/auth`);
      expect(server.token_endpoint).toBe(`${PUBLIC_URL}/api/auth/oauth2/token`);
      expect(server.registration_endpoint).toBe(
        `${PUBLIC_URL}/api/auth/oauth2/register`
      );
      expect(server.code_challenge_methods_supported).toEqual(["S256"]);
      expect(resource.resource).toBe(`${PUBLIC_URL}/mcp`);
      expect(resource.authorization_servers).toEqual([
        `${PUBLIC_URL}/api/auth`,
      ]);
    })
  );

  suite.effect(
    "registers loopback redirects without application_type and refuses other http",
    () =>
      Effect.gen(function* registration() {
        const ip = yield* register({
          redirect_uris: ["http://127.0.0.1:41234/cb"],
        });

        const name = yield* register({
          redirect_uris: ["http://localhost:41234/cb"],
        });

        const v6 = yield* register({
          redirect_uris: ["http://[::1]:41234/cb"],
        });

        const remote = yield* register({
          redirect_uris: ["http://agent.example/cb"],
        });

        const mixed = yield* register({
          redirect_uris: ["http://127.0.0.1:1/cb", "http://agent.example/cb"],
        });

        const sneaky = yield* register({
          redirect_uris: ["http://127.0.0.1@agent.example/cb"],
        });

        expect([ip.status, name.status, v6.status]).toEqual([201, 201, 201]);
        expect((yield* readJson(Registered, ip)).client_id).not.toBe("");
        expect([remote.status, mixed.status, sneaky.status]).toEqual([
          400, 400, 400,
        ]);
      })
  );

  suite.effect(
    "completes authorization code with PKCE and resolves the client as profile",
    () =>
      Effect.gen(function* fullFlow() {
        const cookie = yield* signUp("dan@example.com", "Dan");
        const person = yield* resolveWith({ cookie });
        const { clientId, code, consentUrl, pkce } = yield* connect(cookie);

        expect(new URL(consentUrl).origin).toBe(PUBLIC_URL);
        expect(new URL(consentUrl).pathname).toBe("/consent");

        const issued = yield* exchange(clientId, code, pkce.verifier);

        expect(issued.status).toBe(200);

        const { access_token: accessToken } = yield* readJson(
          TokenResponse,
          issued
        );

        const bearer = { authorization: `Bearer ${accessToken}` };
        const viaMcp = yield* resolveWith(bearer);

        expect(viaMcp.kind).toBe("mcp");
        expect(viaMcp.id).toBe(person.id);
        expect(viaMcp.profile).toBe("Test Agent");

        const named = yield* resolveWith({
          ...bearer,
          "x-board-as": "planner",
        });

        expect(named.profile).toBe("planner");
      })
  );

  suite.effect("rejects a wrong PKCE verifier and a replayed code", () =>
    Effect.gen(function* pkceFailures() {
      const cookie = yield* signUp("eve@example.com", "Eve");
      const { clientId, code, pkce } = yield* connect(cookie);

      const wrong = yield* exchange(clientId, code, `${pkce.verifier}x`);

      expect(wrong.status).toBe(400);

      const redeemed = yield* exchange(clientId, code, pkce.verifier);
      const replay = yield* exchange(clientId, code, pkce.verifier);

      expect(redeemed.status).toBe(200);
      expect(replay.status).toBe(400);
    })
  );

  suite.effect("refuses plain PKCE challenges", () =>
    Effect.gen(function* plainPkce() {
      const cookie = yield* signUp("fay@example.com", "Fay");

      const registered = yield* readJson(
        Registered,
        yield* register({ redirect_uris: [REDIRECT] })
      );

      const response = yield* authorize(
        cookie,
        registered.client_id,
        "plainchallenge",
        "plain"
      );

      const location = response.headers.get("location") ?? "";

      expect(location.startsWith(`${PUBLIC_URL}/consent`)).toBe(false);
      expect(location).toContain("error=");
    })
  );

  suite.effect(
    "shows the client and scopes on the consent page and honours Deny",
    () =>
      Effect.gen(function* consentPage() {
        const cookie = yield* signUp("gus@example.com", "Gus");

        const registered = yield* readJson(
          Registered,
          yield* register({
            client_name: "Evil <b>Bot</b>",
            redirect_uris: [REDIRECT],
          })
        );

        const pkce = yield* pkcePair;

        const authorized = yield* authorize(
          cookie,
          registered.client_id,
          pkce.challenge,
          "S256"
        );

        const consentUrl = authorized.headers.get("location") ?? "";

        const anonymous = yield* send(
          new URL(consentUrl).pathname + new URL(consentUrl).search
        );

        expect(anonymous.status).toBe(302);
        expect(anonymous.headers.get("location")).toContain("/sign-in");

        const page = yield* send(
          new URL(consentUrl).pathname + new URL(consentUrl).search,
          {
            headers: { cookie },
          }
        );

        const text = yield* Effect.promise(() => page.text());

        expect(page.status).toBe(200);
        expect(text).toContain("Evil &lt;b&gt;Bot&lt;/b&gt;");
        expect(text).not.toContain("<b>Bot</b>");
        expect(text).toContain("Approve");
        expect(text).toContain("Deny");

        const crossSite = yield* send("/consent", {
          body: new URLSearchParams({ decision: "approve", oauth_query: "" }),
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            cookie,
            origin: "http://attacker.example",
          },
          method: "POST",
        });

        expect(crossSite.status).toBe(403);

        const denied = yield* approve(cookie, consentUrl, "deny");
        const location = new URL(denied.headers.get("location") ?? "");

        expect(location.origin + location.pathname).toBe(
          "http://127.0.0.1:53682/callback"
        );
        expect(location.searchParams.get("error")).toBe("access_denied");
        expect(location.searchParams.get("code")).toBeNull();
      })
  );
  suite.effect(
    "carries a signed-out person through sign-in and consent to a loopback code",
    () =>
      Effect.gen(function* signedOutFlow() {
        yield* signUp("flow@example.com", "Flow Person");

        const registered = yield* readJson(
          Registered,
          yield* register({ redirect_uris: [REDIRECT] })
        );

        const pkce = yield* pkcePair;

        const authorized = yield* authorize(
          "",
          registered.client_id,
          pkce.challenge,
          "S256"
        );

        const signInPage = new URL(authorized.headers.get("location") ?? "");
        const next = signInPage.searchParams.get("next") ?? "";

        expect(signInPage.pathname).toBe("/sign-in");
        expect(signInPage.searchParams.has("continue")).toBe(false);
        expect(next.startsWith("/api/auth/oauth2/authorize?")).toBe(true);

        const signedIn = yield* sendJson("/api/auth/sign-in/email", {
          email: "flow@example.com",
          password: "password1234",
        });

        const cookie = cookieOf(signedIn);
        const resumed = yield* send(next, { headers: { cookie } });
        const consent = new URL(resumed.headers.get("location") ?? "");

        expect(consent.pathname).toBe("/consent");

        const page = yield* send(`${consent.pathname}${consent.search}`, {
          headers: { cookie },
        });

        expect(page.status).toBe(200);

        const approved = yield* approve(cookie, consent.toString(), "approve");
        const callback = new URL(approved.headers.get("location") ?? "");
        const code = callback.searchParams.get("code") ?? "";

        expect(callback.origin).toBe("http://127.0.0.1:53682");
        expect(callback.searchParams.get("state")).toBe("state-1");
        expect(code).not.toBe("");

        const tokens = yield* readJson(
          TokenResponse,
          yield* exchange(registered.client_id, code, pkce.verifier)
        );

        expect(tokens.access_token).not.toBe("");
      })
  );

  suite.effect(
    "sends a signed-out visit to the consent page to sign-in with next",
    () =>
      Effect.gen(function* consentRedirect() {
        const response = yield* send("/consent?client_id=abc&scope=board");
        const location = new URL(response.headers.get("location") ?? "");

        expect(response.status).toBe(302);
        expect(location.pathname).toBe("/sign-in");
        expect(location.searchParams.get("next")).toBe(
          "/consent?client_id=abc&scope=board"
        );
        expect(location.searchParams.has("continue")).toBe(false);
      })
  );
});
