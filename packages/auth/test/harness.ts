import { Effect, Option, Schema } from "effect";

import {
  AuthConfig,
  AuthRoutes,
  PrincipalResolver,
  authLiveWith,
} from "../src/index.js";

export const PUBLIC_URL = "http://board.test";

export const SECRET = "test-secret-0123456789-abcdefghijklmnopqrstuvwxyz";

export const testAuth = () =>
  authLiveWith(AuthConfig.settings({ publicUrl: PUBLIC_URL, secret: SECRET }));

export const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");

export interface SendInit {
  readonly body?: string | URLSearchParams;
  readonly headers?: Record<string, string>;
  readonly method?: string;
}

export type JsonBody = Readonly<
  Record<
    string,
    string | readonly string[] | Readonly<Record<string, string>> | undefined
  >
>;

export const send = Effect.fnUntraced(function* send(
  path: string,
  init: SendInit = {}
) {
  const routes = yield* AuthRoutes;

  const base = {
    headers: { origin: PUBLIC_URL, ...init.headers },
    method: init.method ?? "GET",
    redirect: "manual",
  } as const;

  const response = yield* routes.handle(
    new Request(
      `${PUBLIC_URL}${path}`,
      init.body === undefined ? base : { ...base, body: init.body }
    )
  );

  return Option.getOrElse(
    response,
    () => new Response("not handled", { status: 404 })
  );
});

export const sendJson = (
  path: string,
  body: JsonBody,
  headers: Record<string, string> = {}
) =>
  send(path, {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...headers },
    method: "POST",
  });

export const readJson = <S extends Schema.Top>(schema: S, response: Response) =>
  Effect.promise(() => response.json()).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(schema))
  );

export const signUp = Effect.fnUntraced(function* signUp(
  email: string,
  name: string
) {
  const response = yield* sendJson("/api/auth/sign-up/email", {
    email,
    name,
    password: "password1234",
  });

  return cookieOf(response);
});

export const resolveWith = (headers: Record<string, string>) =>
  PrincipalResolver.pipe(
    Effect.flatMap((resolver) => resolver.resolve(new Headers(headers)))
  );

export const Registered = Schema.Struct({
  application_type: Schema.optional(Schema.String),
  client_id: Schema.String,
});

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCodePoint(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/[=]+$/u, "");

export const pkcePair = Effect.gen(function* makePkcePair() {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));

  const digest = yield* Effect.promise(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))
  );

  return { challenge: base64Url(new Uint8Array(digest)), verifier };
});

export const register = (body: JsonBody) =>
  sendJson("/api/auth/oauth2/register", {
    client_name: "Test Agent",
    token_endpoint_auth_method: "none",
    ...body,
  });

export const REDIRECT = "http://127.0.0.1:53682/callback";

export const authorize = Effect.fnUntraced(function* authorize(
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

export const approve = Effect.fnUntraced(function* approve(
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
