// @effect-diagnostics-next-line nodeBuiltinImport:off -- an independent HMAC oracle, so the tests do not verify the code with itself
import { createHmac } from "node:crypto";

import { Effect, Layer, Predicate, Schema } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import type { Challenge } from "../src/challenge.ts";
import type { InboundEvent } from "../src/inbound-event.ts";
import type { WebhookRequest } from "../src/provider.ts";

export type Json = Schema.Json;

export interface Recorded {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Json | undefined;
}

export interface FakeReply {
  readonly status: number;
  readonly body: Json;
}

const decodeJson = Schema.decodeSync(Schema.fromJsonString(Schema.Json));

const isText = Schema.is(Schema.String);

const bodyOf = (request: HttpClientRequestLike): Json | undefined =>
  Predicate.isTagged(request.body, "Uint8Array")
    ? decodeJson(new TextDecoder().decode(request.body.body))
    : undefined;

type HttpClientRequestLike = Parameters<
  Parameters<typeof HttpClient.make>[0]
>[0];

export const fakePlatform = (reply: (request: Recorded) => FakeReply) => {
  const requests: Recorded[] = [];

  const client = HttpClient.make((request) => {
    const recorded: Recorded = {
      body: bodyOf(request),
      headers: { ...request.headers },
      method: request.method,
      url: request.url,
    };

    requests.push(recorded);
    const { body, status } = reply(recorded);

    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(isText(body) ? body : JSON.stringify(body), {
          headers: { "content-type": "application/json" },
          status,
        })
      )
    );
  });

  return {
    layer: Layer.succeed(HttpClient.HttpClient, client),
    requests,
  };
};

export const hmac = (secret: string, data: string) =>
  createHmac("sha256", secret).update(data).digest("hex");

export const webhook = (
  body: Json,
  headers: Record<string, string> = {}
): WebhookRequest => ({
  headers,
  rawBody: isText(body) ? body : JSON.stringify(body),
});

export const flipChar = (value: string, index: number): string => {
  const at = index % value.length;
  const original = value.charAt(at);

  return `${value.slice(0, at)}${original === "x" ? "y" : "x"}${value.slice(at + 1)}`;
};

export const eventsOf = (
  result: readonly InboundEvent[] | Challenge
): readonly InboundEvent[] => ("body" in result ? [] : result);
