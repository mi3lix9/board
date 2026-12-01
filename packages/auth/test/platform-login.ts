import { Effect, Schema } from "effect";

import type { FakePlatformServer, Identity } from "./fake-platform.js";
import { cookieOf, readJson, send, sendJson } from "./harness.js";

const Started = Schema.Struct({ url: Schema.String });

export const oidcLogin = Effect.fnUntraced(function* oidcLogin(
  provider: string,
  fake: FakePlatformServer,
  identity: Identity,
  callbackURL?: string
) {
  yield* fake.loginAs(identity);

  const started = yield* sendJson("/api/auth/sign-in/social", {
    callbackURL: callbackURL ?? "/",
    provider,
  });

  const { url } = yield* readJson(Started, started);

  const authorized = yield* Effect.promise(() =>
    // @effect-diagnostics-next-line globalFetchInEffect:off -- the test plays the browser against the in-process fake provider.
    fetch(url, { redirect: "manual" })
  );

  const callback = new URL(authorized.headers.get("location") ?? "");

  const finished = yield* send(`${callback.pathname}${callback.search}`, {
    headers: { cookie: cookieOf(started) },
  });

  return { cookie: cookieOf(finished), finished };
});
