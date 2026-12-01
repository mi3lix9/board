import { Context, Duration, Effect, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";

import { DeliveryFailed } from "./delivery-failed.ts";
import type { ProviderName } from "./provider-name.ts";

export interface PlatformResponse {
  readonly status: number;
  readonly text: string;
}

export const RequestTimeout = Context.Reference<Duration.Input>(
  "@mighty-board/sync/RequestTimeout",
  { defaultValue: () => Duration.seconds(15) }
);

export const excerpt = (text: string): string => text.slice(0, 300);

const scrub = (text: string, secrets: readonly string[]): string => {
  let clean = text;

  for (const secret of secrets) {
    if (secret !== "") {
      clean = clean.replaceAll(secret, "[redacted]");
    }
  }

  return clean;
};

export const send = Effect.fnUntraced(function* send(
  provider: ProviderName,
  request: HttpClientRequest.HttpClientRequest,
  secrets: readonly string[] = []
) {
  const limit = yield* RequestTimeout;

  const response = yield* HttpClient.execute(request).pipe(
    Effect.flatMap((res) =>
      res.text.pipe(Effect.map((text) => ({ status: res.status, text })))
    ),
    Effect.timeout(limit),
    // oxlint-disable-next-line anti-slop-effect/require-cause-when-narrowing -- the transport error can echo a token-bearing URL, so only its scrubbed message is kept
    Effect.mapError(
      (error) =>
        new DeliveryFailed({
          platformError: scrub(error.message, secrets),
          provider,
          status: 0,
        })
    )
  );

  return response satisfies PlatformResponse;
});

export const decodeReply = <S extends Schema.Decoder<unknown>>(
  provider: ProviderName,
  schema: S,
  response: PlatformResponse
) =>
  Schema.decodeEffect(Schema.fromJsonString(schema))(response.text).pipe(
    Effect.mapError(
      (cause) =>
        new DeliveryFailed({
          cause,
          platformError: `unexpected reply ${excerpt(response.text)}`,
          provider,
          status: response.status,
        })
    )
  );
