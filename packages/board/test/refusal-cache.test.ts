import { describe, expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Ref, Schema } from "effect";

import { Board, BoardLog } from "../src/index.ts";
import type { BoardLogService } from "../src/index.ts";
import { ada, attempt, cryptoLayer } from "./harness.ts";

class FullReplays extends Context.Service<FullReplays, Ref.Ref<number>>()(
  "test/FullReplays"
) {
  static readonly layer = Layer.effect(this, Ref.make(0));
}

const countingReads = Layer.effect(
  BoardLog,
  Effect.gen(function* wrapLog() {
    const base = yield* BoardLog;
    const replays = yield* FullReplays;

    return {
      ...base,
      read: (after: bigint, limit: number) =>
        after === 0n
          ? Ref.update(replays, (count) => count + 1).pipe(
              Effect.andThen(base.read(after, limit))
            )
          : base.read(after, limit),
    } satisfies BoardLogService;
  })
).pipe(Layer.provide(BoardLog.memory), Layer.provideMerge(FullReplays.layer));

describe("a refused call", () => {
  it.effect.prop(
    "does not make the next write replay the log from the start",
    {
      refusals: Schema.Int.check(Schema.isBetween({ maximum: 8, minimum: 1 })),
    },
    ({ refusals }) =>
      Effect.gen(function* check() {
        const board = yield* Board;
        const replays = yield* FullReplays;
        yield* board.post(ada, { channel: "work", text: "warm" });
        const warmed = yield* Ref.get(replays);

        for (let round = 0; round < refusals; round += 1) {
          const refused = yield* attempt(board.remove(ada, { id: "ghost" }));
          expect(refused.ok).toBe(false);
          yield* board.post(ada, { channel: "work", text: "after" });
        }

        expect(yield* Ref.get(replays)).toBe(warmed);
      }).pipe(
        Effect.provide(
          Board.layer({}).pipe(
            Layer.provideMerge(Layer.mergeAll(countingReads, cryptoLayer))
          )
        )
      ),
    { arbitrary: { runs: 20 } }
  );
});
