import { describe, expect, it } from "@effect/vitest";
import { Effect, Fiber, Schema, Stream } from "effect";
import type { Layer } from "effect";

import { HeadMismatch } from "./head-mismatch.ts";
import { BoardLog } from "./log.ts";
import type { BoardEvent, DraftEvent } from "./schema.ts";

const draft = (label: string): DraftEvent => ({
  at: 0,
  by: { principal: "tester" },
  id: label,
  path: "general",
  type: "channel.created",
});

const drafts = (from: number, count: number): readonly DraftEvent[] =>
  Array.from({ length: count }, (_, index) => draft(`e${from + index}`));

const seqs = (events: readonly BoardEvent[]): readonly bigint[] =>
  events.map((event) => event.seq);

const range = (from: bigint, to: bigint): readonly bigint[] =>
  Array.from(
    { length: Number(to - from + 1n) },
    (_, index) => from + BigInt(index)
  );

const readAll = Effect.gen(function* readAll() {
  const log = yield* BoardLog;

  return yield* log.read(0n, 10_000);
});

const batchSizes = Schema.Array(Schema.Literals([1, 2, 3, 5])).check(
  Schema.isMaxLength(6)
);

export const boardLogConformance = (
  name: string,
  layer: Layer.Layer<BoardLog>
): void => {
  const fresh = <A, E>(effect: Effect.Effect<A, E, BoardLog>) =>
    effect.pipe(Effect.provide(layer));

  describe(`BoardLog conformance: ${name}`, () => {
    it.effect.prop(
      "assigns contiguous sequence numbers and never loses an event",
      { sizes: batchSizes },
      ({ sizes }) =>
        fresh(
          Effect.gen(function* contiguous() {
            const log = yield* BoardLog;
            let next = 0;

            for (const size of sizes) {
              const appended = yield* log.append(
                drafts(next, size),
                BigInt(next)
              );

              expect(seqs(appended)).toEqual(
                range(BigInt(next + 1), BigInt(next + size))
              );
              next += size;
            }

            expect(yield* log.head).toBe(BigInt(next));
            const all = yield* readAll;
            expect(all.map((event) => event.id)).toEqual(
              Array.from({ length: next }, (_, index) => `e${index}`)
            );
            expect(seqs(all)).toEqual(range(1n, BigInt(next)));
          })
        )
    );

    it.effect.prop(
      "pages of any size cover the log exactly once",
      {
        limit: Schema.Literals([1, 2, 3, 7]),
        total: Schema.Literals([0, 1, 5, 11]),
      },
      ({ limit, total }) =>
        fresh(
          Effect.gen(function* paged() {
            const log = yield* BoardLog;
            yield* log.append(drafts(0, total), 0n);
            const collected: BoardEvent[] = [];
            let cursor = 0n;

            for (;;) {
              const page = yield* log.read(cursor, limit);

              if (page.length === 0) {
                break;
              }

              collected.push(...page);
              cursor = page.at(-1)?.seq ?? cursor;
            }

            expect(seqs(collected)).toEqual(range(1n, BigInt(total)));
          })
        )
    );

    it.effect(
      "refuses a stale expected head and leaves the log unchanged",
      () =>
        fresh(
          Effect.gen(function* stale() {
            const log = yield* BoardLog;
            yield* log.append(drafts(0, 2), 0n);
            const failure = yield* Effect.flip(log.append(drafts(10, 1), 1n));
            expect(failure).toBeInstanceOf(HeadMismatch);
            expect(failure.actual).toBe(2n);
            expect(failure.expected).toBe(1n);
            expect(seqs(yield* readAll)).toEqual([1n, 2n]);
          })
        )
    );

    it.effect("lets exactly one of many concurrent writers win", () =>
      fresh(
        Effect.gen(function* race() {
          const log = yield* BoardLog;

          const results = yield* Effect.all(
            Array.from({ length: 8 }, (_, index) =>
              Effect.isSuccess(log.append(drafts(index * 10, 2), 0n))
            ),
            { concurrency: "unbounded" }
          );

          const winners = results.filter(Boolean);
          expect(winners).toHaveLength(1);
          expect(seqs(yield* readAll)).toEqual([1n, 2n]);
        })
      )
    );

    it.effect("pushes appended events to a live subscriber in order", () =>
      fresh(
        Effect.gen(function* live() {
          const log = yield* BoardLog;

          const subscriber = yield* Effect.forkChild(
            log.subscribe(0n).pipe(Stream.take(4), Stream.runCollect)
          );

          yield* log.append(drafts(0, 1), 0n);
          yield* log.append(drafts(1, 2), 1n);
          yield* log.append(drafts(3, 1), 3n);
          const received = yield* Fiber.join(subscriber);
          expect(seqs(received)).toEqual([1n, 2n, 3n, 4n]);
        })
      )
    );

    it.effect.prop(
      "resumes after a sequence number without gaps or repeats",
      {
        after: Schema.Literals([0, 1, 3, 4]),
        extra: Schema.Literals([0, 1, 3]),
      },
      ({ after, extra }) =>
        fresh(
          Effect.gen(function* resume() {
            const log = yield* BoardLog;
            yield* log.append(drafts(0, 4), 0n);
            const expectedCount = 4 - after + extra;

            const subscriber = yield* Effect.forkChild(
              log
                .subscribe(BigInt(after))
                .pipe(Stream.take(expectedCount), Stream.runCollect)
            );

            for (let index = 0; index < extra; index += 1) {
              yield* log.append(drafts(100 + index, 1), BigInt(4 + index));
            }

            const received = yield* Fiber.join(subscriber);
            expect(seqs(received)).toEqual(
              expectedCount === 0
                ? []
                : range(BigInt(after + 1), BigInt(4 + extra))
            );
          })
        )
    );

    it.effect("serves every subscriber the same sequence", () =>
      fresh(
        Effect.gen(function* fanOut() {
          const log = yield* BoardLog;

          const first = yield* Effect.forkChild(
            log.subscribe(0n).pipe(Stream.take(3), Stream.runCollect)
          );

          const second = yield* Effect.forkChild(
            log.subscribe(0n).pipe(Stream.take(3), Stream.runCollect)
          );

          yield* log.append(drafts(0, 3), 0n);
          expect(seqs(yield* Fiber.join(first))).toEqual([1n, 2n, 3n]);
          expect(seqs(yield* Fiber.join(second))).toEqual([1n, 2n, 3n]);
        })
      )
    );
  });
};
