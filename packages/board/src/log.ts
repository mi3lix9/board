import { Context, Effect, Layer, PubSub, Semaphore, Stream } from "effect";

import { HeadMismatch } from "./head-mismatch.ts";
import type { BoardEvent, DraftEvent } from "./schema.ts";

export interface BoardLogService {
  readonly append: (
    events: readonly DraftEvent[],
    expectedHead: bigint
  ) => Effect.Effect<readonly BoardEvent[], HeadMismatch>;
  readonly head: Effect.Effect<bigint>;
  readonly read: (
    after: bigint,
    limit: number
  ) => Effect.Effect<readonly BoardEvent[]>;
  readonly subscribe: (after: bigint) => Stream.Stream<BoardEvent>;
}

const makeMemory = Effect.gen(function* makeMemoryLog() {
  const stored: BoardEvent[] = [];
  const lock = yield* Semaphore.make(1);
  const pubsub = yield* PubSub.unbounded<BoardEvent>();

  const head = Effect.sync(() => BigInt(stored.length));

  const append = (events: readonly DraftEvent[], expectedHead: bigint) =>
    lock.withPermits(1)(
      Effect.gen(function* appendEvents() {
        const actual = BigInt(stored.length);

        if (actual !== expectedHead) {
          return yield* new HeadMismatch({ actual, expected: expectedHead });
        }

        const appended = events.map((draft, index): BoardEvent => ({
          ...draft,
          seq: actual + 1n + BigInt(index),
        }));

        stored.push(...appended);
        yield* PubSub.publishAll(pubsub, appended);

        return appended;
      })
    );

  const read = (after: bigint, limit: number) =>
    Effect.sync(() => {
      const start = Number(after < 0n ? 0n : after);

      return stored.slice(start, start + Math.max(0, limit));
    });

  const subscribe = (after: bigint): Stream.Stream<BoardEvent> =>
    Stream.unwrap(
      Effect.gen(function* openSubscription() {
        const subscription = yield* PubSub.subscribe(pubsub);
        const backlog = stored.slice(Number(after < 0n ? 0n : after));
        const covered = (after < 0n ? 0n : after) + BigInt(backlog.length);

        return Stream.concat(
          Stream.fromIterable(backlog),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((event) => event.seq > covered)
          )
        );
      })
    );

  return { append, head, read, subscribe } satisfies BoardLogService;
});

export class BoardLog extends Context.Service<BoardLog, BoardLogService>()(
  "@mighty-board/board/BoardLog"
) {
  static readonly memory = Layer.effect(this, makeMemory);
}
