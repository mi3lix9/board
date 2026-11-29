import { Effect, Ref, Schedule, Stream } from "effect";

import { AppMessage } from "./app/model.ts";
import type { AppMessageValue } from "./app/model.ts";
import { BoardClient } from "./board-client.ts";

const batchSize = 250;

const pausedAfterAttempts = 3;

const retrySchedule = Schedule.exponential("1 second").pipe(
  Schedule.upTo({ times: 4 }),
  Schedule.concat(Schedule.spaced("30 seconds"))
);

export const liveMessages = (
  after: bigint
): Stream.Stream<AppMessageValue, never, BoardClient> =>
  Stream.unwrap(
    Effect.gen(function* openLive() {
      const client = yield* BoardClient;
      const cursor = yield* Ref.make(after);
      const attempts = yield* Ref.make(0);

      const session = Stream.unwrap(
        Effect.gen(function* resume() {
          const from = yield* Ref.get(cursor);

          return client.events(from.toString()).pipe(
            Stream.groupedWithin(batchSize, "60 millis"),
            Stream.tap((events) => {
              const last = events.at(-1);

              return Effect.all([
                last === undefined ? Effect.void : Ref.set(cursor, last.seq),
                Ref.set(attempts, 0),
              ]);
            }),
            Stream.map((events) => AppMessage.ReceivedEvents({ events })),
            Stream.merge(
              Stream.succeed(
                AppMessage.ChangedConnection({ attempts: 0, status: "live" })
              )
            )
          );
        })
      );

      const failed = Stream.unwrap(
        Ref.updateAndGet(attempts, (count) => count + 1).pipe(
          Effect.map((count) =>
            Stream.succeed(
              AppMessage.ChangedConnection({
                attempts: count,
                status:
                  count >= pausedAfterAttempts ? "paused" : "reconnecting",
              })
            )
          )
        )
      );

      return session.pipe(
        Stream.catchCause(() =>
          failed.pipe(Stream.concat(Stream.fail("retry" as const)))
        ),
        Stream.retry(retrySchedule),
        Stream.orElseSucceed(() =>
          AppMessage.ChangedConnection({ attempts: 0, status: "paused" })
        )
      );
    })
  );
