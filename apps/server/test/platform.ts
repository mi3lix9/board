import { Effect, Layer, Option, Predicate, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

export interface Recorded {
  readonly body: string | undefined;
  readonly headers: Readonly<Record<string, string>>;
  readonly json: Schema.Json | undefined;
  readonly method: string;
  readonly url: string;
}

export interface FakeReply {
  readonly body: Schema.Json;
  readonly status: number;
}

const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json)
);

type RequestLike = Parameters<Parameters<typeof HttpClient.make>[0]>[0];

const textOf = (request: RequestLike): string | undefined =>
  Predicate.isTagged(request.body, "Uint8Array")
    ? new TextDecoder().decode(request.body.body)
    : undefined;

export const fakePlatform = (reply: (request: Recorded) => FakeReply) => {
  const requests: Recorded[] = [];

  const client = HttpClient.make((request) => {
    const text = textOf(request);

    const recorded: Recorded = {
      body: text,
      headers: { ...request.headers },
      json:
        text === undefined
          ? undefined
          : Option.getOrUndefined(decodeJson(text)),
      method: request.method,
      url: request.url,
    };

    requests.push(recorded);
    const { body, status } = reply(recorded);

    return Effect.succeed(
      HttpClientResponse.fromWeb(request, Response.json(body, { status }))
    );
  });

  return {
    layer: Layer.succeed(HttpClient.HttpClient, client),
    requests,
  };
};
