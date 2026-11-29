import { expect, it } from "@effect/vitest";
import { Duration, Effect, Layer } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { RequestTimeout, send } from "../src/http.ts";

const hanging = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make(() => Effect.never)
);

it.live("a platform call that never answers fails with DeliveryFailed", () =>
  Effect.gen(function* check() {
    const failure = yield* send(
      "slack",
      HttpClientRequest.get(
        "https://slack.com/api/chat.postMessage?token=xoxb-secret"
      ),
      ["xoxb-secret"]
    ).pipe(
      Effect.provideService(RequestTimeout, Duration.millis(20)),
      Effect.provide(hanging),
      Effect.flip
    );

    expect(failure._tag).toBe("DeliveryFailed");
    expect(failure.status).toBe(0);
    expect(failure.message).not.toContain("xoxb-secret");
  })
);

it.live("the timeout leaves a prompt answer alone", () =>
  Effect.gen(function* check() {
    const answered = yield* send(
      "slack",
      HttpClientRequest.get("https://slack.com/api/auth.test")
    ).pipe(
      Effect.provideService(RequestTimeout, Duration.millis(500)),
      Effect.provide(
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response("ok"))
            )
          )
        )
      )
    );

    expect(answered).toEqual({ status: 200, text: "ok" });
  })
);
