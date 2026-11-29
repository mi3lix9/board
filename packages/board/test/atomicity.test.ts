import { describe, expect, it } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, Layer, Match, Schema } from "effect";

import { Board, BoardLog, cloneState, fold } from "../src/index.ts";
import type { BoardLogService, BoardService } from "../src/index.ts";
import { ada, attempt, boardLayer, cryptoLayer, withBoard } from "./harness.ts";

const index = Schema.Literals([0, 1, 2, 3, 4, 5]);

const CommandSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("post") }),
  Schema.Struct({ kind: Schema.Literal("reply"), target: index }),
  Schema.Struct({
    claim: Schema.Boolean,
    kind: Schema.Literal("taskCreate"),
    needs: Schema.Array(index).check(Schema.isMaxLength(3)),
  }),
  Schema.Struct({ kind: Schema.Literal("claim"), target: index }),
  Schema.Struct({ kind: Schema.Literal("complete"), target: index }),
  Schema.Struct({ kind: Schema.Literal("cancel"), target: index }),
  Schema.Struct({ kind: Schema.Literal("remove"), target: index }),
  Schema.Struct({ kind: Schema.Literal("edit"), target: index }),
  Schema.Struct({ kind: Schema.Literal("ghost") }),
]);

type Command = typeof CommandSchema.Type;

const pick = (ids: readonly string[], position: number): string =>
  ids[position % ids.length] ?? "missing";

const run = (board: BoardService, ids: string[], command: Command) =>
  Match.value(command).pipe(
    Match.discriminatorsExhaustive("kind")({
      cancel: (found) =>
        attempt(
          board.taskCancel(ada, { id: pick(ids, found.target), reason: "no" })
        ),
      claim: (found) =>
        attempt(board.taskClaim(ada, { id: pick(ids, found.target) })),
      complete: (found) =>
        attempt(
          board.taskComplete(ada, {
            epoch: 1,
            id: pick(ids, found.target),
            token: "bogus",
          })
        ),
      edit: (found) =>
        attempt(
          board.edit(ada, { id: pick(ids, found.target), text: "edited" })
        ),
      ghost: () => attempt(board.remove(ada, { id: "ghost" })),
      post: () =>
        attempt(board.post(ada, { channel: "work", text: "hello" })).pipe(
          Effect.tap((result) =>
            Effect.sync(() => {
              if (result.ok) {
                ids.push(result.value.id);
              }
            })
          )
        ),
      remove: (found) =>
        attempt(board.remove(ada, { id: pick(ids, found.target) })),
      reply: (found) =>
        attempt(board.reply(ada, { text: "re", to: pick(ids, found.target) })),
      taskCreate: (found) =>
        attempt(
          board.taskCreate(ada, {
            channel: "work",
            claim: found.claim,
            needs: found.needs.map((need) => pick(ids, need)),
            text: "task",
          })
        ).pipe(
          Effect.tap((result) =>
            Effect.sync(() => {
              if (result.ok) {
                ids.push(result.value.item.message.id);
              }
            })
          )
        ),
    })
  );

const loggedEvents = Effect.gen(function* readAll() {
  const log = yield* BoardLog;
  const head = yield* log.head;

  return yield* log.read(0n, Number(head) + 1);
});

describe("a refused operation leaves no trace", () => {
  it.effect.prop(
    "every failing command leaves the log head and the folded state unchanged",
    {
      commands: Schema.Array(CommandSchema).check(
        Schema.isMinLength(10),
        Schema.isMaxLength(40)
      ),
    },
    ({ commands }) =>
      Effect.gen(function* check() {
        const board = yield* Board;
        const log = yield* BoardLog;
        const ids: string[] = [];

        for (const seed of ["post", "taskCreate"] as const) {
          yield* run(
            board,
            ids,
            seed === "post"
              ? { kind: "post" }
              : { claim: false, kind: "taskCreate", needs: [] }
          );
        }

        for (const command of commands) {
          const headBefore = yield* log.head;
          const stateBefore = yield* board.inspect(cloneState);
          const result = yield* run(board, ids, command);
          const headAfter = yield* log.head;
          const stateAfter = yield* board.inspect(cloneState);

          if (!result.ok) {
            expect(headAfter).toBe(headBefore);
            expect(stateAfter).toEqual(stateBefore);
          }

          expect(stateAfter).toEqual(fold(yield* loggedEvents));
        }
      }).pipe(withBoard()),
    { arbitrary: { runs: 200 } }
  );
});

class AppendGate extends Context.Service<
  AppendGate,
  Deferred.Deferred<boolean>
>()("test/AppendGate") {
  static readonly layer = Layer.effect(this, Deferred.make<boolean>());
}

const interruptibleAppend = Layer.effect(
  BoardLog,
  Effect.gen(function* wrapLog() {
    const base = yield* BoardLog;
    const entered = yield* AppendGate;

    return {
      ...base,
      append: (...args: Parameters<typeof base.append>) =>
        Deferred.succeed(entered, true).pipe(
          Effect.andThen(Effect.never),
          Effect.andThen(base.append(...args))
        ),
    } satisfies BoardLogService;
  })
).pipe(Layer.provide(BoardLog.memory), Layer.provideMerge(AppendGate.layer));

describe("an interrupted append", () => {
  it.effect("does not leave unpersisted data visible to readers", () =>
    Effect.gen(function* check() {
      const board = yield* Board;
      const log = yield* BoardLog;

      const entered = yield* AppendGate;

      const fiber = yield* Effect.forkChild(
        board.post(ada, { channel: "work", text: "never lands" })
      );

      yield* Deferred.await(entered);
      yield* Fiber.interrupt(fiber);

      expect(yield* log.head).toBe(0n);
      expect(yield* board.inspect((state) => state.messages.size)).toBe(0);
      expect(yield* board.inspect((state) => state.head)).toBe(0n);
    }).pipe(
      Effect.provide(
        Board.layer({}).pipe(
          Layer.provideMerge(Layer.mergeAll(interruptibleAppend, cryptoLayer))
        )
      )
    )
  );
});

const Cursors = Schema.Array(
  Schema.Int.check(Schema.isBetween({ maximum: 60, minimum: 0 }))
).check(Schema.isMinLength(1), Schema.isMaxLength(12));

describe("incremental reads", () => {
  it.effect.prop(
    "events from any cursor match a full replay, in any query order",
    {
      commands: Schema.Array(CommandSchema).check(
        Schema.isMinLength(5),
        Schema.isMaxLength(30)
      ),
      cursors: Cursors,
      everything: Schema.Boolean,
    },
    ({ commands, cursors, everything }) =>
      Effect.gen(function* check() {
        const board = yield* Board;
        const log = yield* BoardLog;
        const ids: string[] = [];
        yield* run(board, ids, { kind: "post" });

        for (const command of commands) {
          yield* run(board, ids, command);
        }

        const fresh = yield* Board.pipe(
          Effect.provide(
            Board.layer({}).pipe(
              Layer.provide(
                Layer.mergeAll(Layer.succeed(BoardLog, log), cryptoLayer)
              )
            )
          )
        );

        for (const cursor of cursors) {
          const input = { after: String(cursor), all: everything, limit: 500 };
          const incremental = yield* board.events(ada, input);

          const replayed = yield* Effect.gen(function* fullReplay() {
            const isolated = yield* Board.pipe(
              Effect.provide(
                Board.layer({}).pipe(
                  Layer.provide(
                    Layer.mergeAll(Layer.succeed(BoardLog, log), cryptoLayer)
                  )
                )
              )
            );

            return yield* isolated.events(ada, input);
          });

          expect(incremental).toEqual(replayed);
          expect(yield* fresh.events(ada, input)).toEqual(replayed);
        }
      }).pipe(Effect.provide(boardLayer())),
    { arbitrary: { runs: 100 } }
  );
});
