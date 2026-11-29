import { describe, expect, it } from "@effect/vitest";
import { BoardEventSchema } from "@mighty-board/board";
import type { BoardEvent } from "@mighty-board/board";
import { Effect, Ref, Schema, Stream } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { BoardClientError } from "../src/client/board-client.ts";
import { eventStream } from "../src/client/remote/remote-board.ts";

const encodeEvent = Schema.encodeSync(
  Schema.fromJsonString(Schema.toCodecJson(BoardEventSchema))
);

const serverFrame = (event: BoardEvent) =>
  `id: ${event.seq.toString()}\nevent: ${event.type}\ndata: ${encodeEvent(event)}\n\n`;

const serverBody = (events: readonly BoardEvent[]) =>
  `retry: 2000\n: connected\n\n${events.map(serverFrame).join(": keepalive\n\n")}`;

const chunked = (bytes: Uint8Array, cuts: readonly number[]) => {
  const ends = [
    ...new Set([...cuts.map((cut) => cut % (bytes.length + 1)), bytes.length]),
  ].toSorted((left, right) => left - right);

  return ends.flatMap((end, index) => {
    const chunk = bytes.slice(index === 0 ? 0 : ends[index - 1], end);

    return chunk.length === 0 ? [] : [chunk];
  });
};

const fakeServer = (chunks: readonly Uint8Array[]) =>
  Effect.gen(function* startFakeServer() {
    const lastEventIds = yield* Ref.make<readonly (string | undefined)[]>([]);

    const client = HttpClient.make((request) =>
      Ref.update(lastEventIds, (seen) => [
        ...seen,
        request.headers["last-event-id"],
      ]).pipe(
        Effect.as(
          HttpClientResponse.fromWeb(
            request,
            new Response(
              new ReadableStream<Uint8Array>({
                start: (controller) => {
                  for (const chunk of chunks) {
                    controller.enqueue(chunk);
                  }

                  controller.close();
                },
              })
            )
          )
        )
      )
    );

    return {
      client: HttpClient.mapRequest(
        client,
        HttpClientRequest.prependUrl("http://board.test")
      ),
      lastEventIds,
    };
  });

describe("the remote client's live event stream", () => {
  it.effect.prop(
    "decodes the server's SSE frames back to the same events, wherever the bytes are split",
    {
      cuts: Schema.Array(
        Schema.Int.check(Schema.isBetween({ maximum: 100_000, minimum: 0 }))
      ),
      events: Schema.Array(BoardEventSchema),
    },
    ({ cuts, events }) =>
      Effect.gen(function* roundTrip() {
        const bytes = new TextEncoder().encode(serverBody(events));
        const server = yield* fakeServer(chunked(bytes, cuts));

        const received = yield* eventStream(server.client, "41").pipe(
          Stream.runCollect
        );

        expect(received.map((event) => encodeEvent(event))).toEqual(
          events.map((event) => encodeEvent(event))
        );
        expect(yield* Ref.get(server.lastEventIds)).toEqual(["41"]);
      }),
    { arbitrary: { runs: 100 } }
  );

  it.effect(
    "fails with the server's code when the stream reports an error",
    () =>
      Effect.gen(function* serverError() {
        const server = yield* fakeServer([
          new TextEncoder().encode(
            `retry: 2000\n\nevent: error\ndata: ${JSON.stringify({ code: "invalid_cursor", message: "bad cursor" })}\n\n`
          ),
        ]);

        const failure = yield* eventStream(server.client, "x").pipe(
          Stream.runCollect,
          Effect.flip
        );

        expect(failure).toEqual(
          new BoardClientError({
            code: "invalid_cursor",
            message: "bad cursor",
          })
        );
      })
  );
});
