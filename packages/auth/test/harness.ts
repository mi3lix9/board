import { Effect, Option, Schema } from "effect";

import { AuthConfig, AuthRoutes, authLiveWith } from "../src/index.js";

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
  Record<string, string | readonly string[] | undefined>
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
