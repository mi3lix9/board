import { describe, expect, it } from "@effect/vitest";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { Effect, Option, Schema } from "effect";

import { PUBLIC_URL, TestApp, serveApp, uniqueChannel } from "./harness.ts";

const LOOPBACK_REDIRECT = "http://127.0.0.1:53682/callback";

const Me = Schema.Struct({
  actor: Schema.Struct({
    principal: Schema.String,
    profile: Schema.optional(Schema.String),
  }),
});

const Posted = Schema.Struct({
  by: Schema.Struct({
    principal: Schema.String,
    profile: Schema.optional(Schema.String),
  }),
  id: Schema.String,
});

const CallResult = Schema.Struct({ structuredContent: Schema.Unknown });

const SignedUp = Schema.Struct({ user: Schema.Struct({ id: Schema.String }) });

const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");

const formFields = (page: string) =>
  new Map(
    [
      ...page.matchAll(
        /<input type="hidden" name="(?<name>[^"]+)" value="(?<value>[^"]*)">/gu
      ),
    ].map((match) => [
      match.groups?.name ?? "",
      (match.groups?.value ?? "")
        .replaceAll("&quot;", '"')
        .replaceAll("&#39;", "'")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&amp;", "&"),
    ])
  );

type Decision = "approve" | "deny";

interface Stored {
  information?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  verifier?: string;
}

interface Agent {
  readonly authorizations: URL[];
  readonly callbacks: URL[];
  readonly provider: OAuthClientProvider;
  readonly registered: () => OAuthClientInformationMixed | undefined;
  readonly seen: string[];
  readonly transport: () => StreamableHTTPClientTransport;
  readonly tokens: () => OAuthTokens | undefined;
}

const makeAgent = (base: string, cookie: string, decision: Decision): Agent => {
  const seen: string[] = [];
  const authorizations: URL[] = [];
  const callbacks: URL[] = [];
  const stored: Stored = {};

  const toServer = (url: URL) =>
    url.origin === PUBLIC_URL
      ? `${base}${url.pathname}${url.search}`
      : url.toString();

  const transportFetch: FetchLike = (input, init) => {
    const url = new URL(input);

    seen.push(`${init?.method ?? "GET"} ${url.pathname}`);

    // @effect-diagnostics-next-line globalFetch:off -- the SDK's OAuthClientProvider and transport take a Promise-returning fetch, so the app is reached through the global one.
    return fetch(toServer(url), init);
  };

  // @effect-diagnostics-next-line asyncFunction:off -- plays the user's browser for the SDK's Promise-returning redirectToAuthorization hook.
  const browse = async (authorizationUrl: URL) => {
    const authorized = await transportFetch(authorizationUrl, {
      headers: { cookie },
      redirect: "manual",
    });

    const consentUrl = new URL(authorized.headers.get("location") ?? "");

    const page = await transportFetch(consentUrl, {
      headers: { cookie },
      redirect: "manual",
    });

    const fields = formFields(await page.text());

    const submitted = await transportFetch(`${PUBLIC_URL}/consent`, {
      body: new URLSearchParams({
        decision,
        oauth_query: fields.get("oauth_query") ?? "",
        scope: fields.get("scope") ?? "",
      }),
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        cookie,
        origin: PUBLIC_URL,
      },
      method: "POST",
      redirect: "manual",
    });

    callbacks.push(new URL(submitted.headers.get("location") ?? ""));
  };

  const provider: OAuthClientProvider = {
    clientInformation: () => stored.information,
    clientMetadata: {
      client_name: "e2e-agent",
      grant_types: ["authorization_code"],
      redirect_uris: [LOOPBACK_REDIRECT],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    codeVerifier: () => stored.verifier ?? "",
    redirectToAuthorization: (authorizationUrl) => {
      authorizations.push(authorizationUrl);

      return browse(authorizationUrl);
    },
    get redirectUrl() {
      return LOOPBACK_REDIRECT;
    },
    saveClientInformation: (information) => {
      stored.information = information;
    },
    saveCodeVerifier: (verifier) => {
      stored.verifier = verifier;
    },
    saveTokens: (tokens) => {
      stored.tokens = tokens;
    },
    tokens: () => stored.tokens,
  };

  return {
    authorizations,
    callbacks,
    transport: () =>
      new StreamableHTTPClientTransport(new URL(`${PUBLIC_URL}/mcp`), {
        authProvider: provider,
        fetch: transportFetch,
      }),
    provider,
    registered: () => stored.information,
    seen,
    tokens: () => stored.tokens,
  };
};

const signUp = Effect.fnUntraced(function* signUp(name: string) {
  const app = yield* TestApp;
  const email = `${name}@board.test`;

  const response = yield* app.handle(
    new Request(`${PUBLIC_URL}/api/auth/sign-up/email`, {
      body: JSON.stringify({ email, name, password: "password1234" }),
      headers: { "content-type": "application/json", origin: PUBLIC_URL },
      method: "POST",
    })
  );

  const body = yield* Effect.promise(() => response.clone().json()).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(SignedUp)),
    Effect.orDie
  );

  return { cookie: cookieOf(response), personId: body.user.id };
});

class ConnectRefused extends Schema.TaggedError<
  ConnectRefused,
  { readonly brand: unique symbol }
>()("ConnectRefused", { reason: Schema.instanceOf(Error) }) {}

const firstConnect = (agent: Agent) =>
  Effect.tryPromise({
    catch: (cause) =>
      new ConnectRefused({
        reason: cause instanceof Error ? cause : new Error(String(cause)),
      }),
    try: () =>
      new Client({ name: "e2e-agent", version: "0.0.0" }).connect(
        agent.transport()
      ),
  }).pipe(
    Effect.match({
      onFailure: (refused) => Option.some(refused.reason),
      onSuccess: () => Option.none<Error>(),
    })
  );

const toolResult = <S extends Schema.Top>(
  client: Client,
  name: string,
  args: Readonly<Record<string, Schema.Json>>,
  schema: S
) =>
  Effect.promise(() => client.callTool({ arguments: args, name })).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(CallResult)),
    Effect.flatMap((result) =>
      Schema.decodeUnknownEffect(schema)(result.structuredContent)
    ),
    Effect.orDie
  );

describe("MCP OAuth with the SDK client", () => {
  it.layer(TestApp.layer, { excludeTestServices: true })(
    "against the running app",
    (test) => {
      test.effect(
        "connects through discovery, registration, PKCE, consent and token",
        () =>
          Effect.gen(function* approved() {
            const base = yield* serveApp;
            const { cookie, personId } = yield* signUp("oauth-ada");
            const agent = makeAgent(base, cookie, "approve");

            const failure = yield* firstConnect(agent);

            expect(Option.getOrUndefined(failure)).toBeInstanceOf(
              UnauthorizedError
            );

            const [authorization] = agent.authorizations;

            expect(agent.authorizations).toHaveLength(1);
            expect(authorization?.pathname).toBe("/api/auth/oauth2/authorize");
            expect(
              authorization?.searchParams.get("code_challenge_method")
            ).toBe("S256");
            expect(
              authorization?.searchParams.get("code_challenge")
            ).toBeTruthy();
            expect(authorization?.searchParams.get("redirect_uri")).toBe(
              LOOPBACK_REDIRECT
            );
            expect(authorization?.searchParams.get("resource")).toBe(
              `${PUBLIC_URL}/mcp`
            );

            const [callback] = agent.callbacks;
            const code = callback?.searchParams.get("code") ?? "";

            expect(`${callback?.origin}${callback?.pathname}`).toBe(
              LOOPBACK_REDIRECT
            );
            expect(code).not.toBe("");
            expect(agent.registered()?.client_id).toBeTruthy();
            expect(agent.tokens()).toBeUndefined();

            const transport = agent.transport();

            yield* Effect.promise(() => transport.finishAuth(code));

            const client = new Client({ name: "e2e-agent", version: "0.0.0" });

            yield* Effect.addFinalizer(() =>
              Effect.tryPromise(() => client.close()).pipe(Effect.ignore)
            );

            const authed = agent.transport();

            yield* Effect.promise(() => client.connect(authed));

            const order = agent.seen;
            const at = (entry: string) => order.indexOf(entry);

            expect(at("POST /mcp")).toBeGreaterThanOrEqual(0);
            expect(
              at("GET /.well-known/oauth-protected-resource")
            ).toBeGreaterThan(at("POST /mcp"));
            expect(at("POST /api/auth/oauth2/register")).toBeGreaterThan(
              at("GET /.well-known/oauth-protected-resource")
            );
            expect(at("GET /consent")).toBeGreaterThan(
              at("POST /api/auth/oauth2/register")
            );
            expect(at("POST /consent")).toBeGreaterThan(at("GET /consent"));
            expect(at("POST /api/auth/oauth2/token")).toBeGreaterThan(
              at("POST /consent")
            );

            expect(agent.tokens()?.access_token).toBeTruthy();

            const me = yield* toolResult(client, "me", {}, Me);

            expect(me.actor.principal).toBe(`user:${personId}`);
            expect(me.actor.profile).toBe("e2e-agent");

            const channel = yield* uniqueChannel("oauth");

            const posted = yield* toolResult(
              client,
              "message_post",
              { channel, text: "hello over oauth" },
              Posted
            );

            expect(posted.by.principal).toBe(`user:${personId}`);
            expect(posted.by.profile).toBe("e2e-agent");
          })
      );

      test.effect("gets no token and no tools when consent is denied", () =>
        Effect.gen(function* denied() {
          const base = yield* serveApp;
          const { cookie } = yield* signUp("oauth-bob");
          const agent = makeAgent(base, cookie, "deny");

          const failure = yield* firstConnect(agent);

          expect(Option.getOrUndefined(failure)).toBeInstanceOf(
            UnauthorizedError
          );

          const [callback] = agent.callbacks;

          expect(callback?.searchParams.get("error")).toBe("access_denied");
          expect(callback?.searchParams.get("code")).toBeNull();
          expect(agent.tokens()).toBeUndefined();
          expect(agent.seen).not.toContain("POST /api/auth/oauth2/token");

          const retry = yield* firstConnect(agent);

          expect(Option.getOrUndefined(retry)).toBeInstanceOf(
            UnauthorizedError
          );
          expect(agent.tokens()).toBeUndefined();
        })
      );
    }
  );
});
