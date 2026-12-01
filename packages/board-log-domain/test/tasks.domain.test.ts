import { describe, expect, it } from "@effect/vitest";
import { Board } from "@mighty-board/board";
import { Effect, Schema } from "effect";

import { boardOnDomain } from "./world.ts";

describe("task claims over the Domain log", () => {
  it.effect.prop(
    "exactly one of many concurrent claimers wins",
    { racers: Schema.Literals([2, 3, 5, 8]) },
    ({ racers }) =>
      Effect.gen(function* race() {
        const board = yield* Board;

        const created = yield* board.taskCreate(
          { principal: "ada" },
          { channel: "work", text: "contested" }
        );

        const results = yield* Effect.all(
          Array.from({ length: racers }, (_, position) =>
            board
              .taskClaim(
                { principal: "ada", profile: `p${position}` },
                { id: created.item.message.id }
              )
              .pipe(
                Effect.match({
                  onFailure: (error) => error._tag,
                  onSuccess: () => "ok",
                })
              )
          ),
          { concurrency: "unbounded" }
        );

        expect(results.filter((result) => result === "ok")).toHaveLength(1);
        expect(
          results.filter((result) => result === "task_claimed")
        ).toHaveLength(racers - 1);
      }).pipe(Effect.provide(boardOnDomain(`race-${racers}`)))
  );
});
