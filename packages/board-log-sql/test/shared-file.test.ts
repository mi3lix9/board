import { BunServices } from "@effect/platform-bun";
import { describe, expect, it } from "@effect/vitest";
import { BoardLog } from "@mighty-board/board";
import type { DraftEvent } from "@mighty-board/board";
import {
  Context,
  Effect,
  FileSystem,
  Fiber,
  Layer,
  Path,
  Result,
  Schema,
  Stream,
} from "effect";

import { sqliteLog } from "./world.ts";

const draft = (label: string): DraftEvent => ({
  at: 0,
  by: { principal: "tester" },
  id: label,
  path: "general",
  type: "channel.created",
});

const tempFile = Effect.gen(function* tempFile() {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped();

  return path.join(directory, "board.db");
});

const openLog = (layer: Layer.Layer<BoardLog>) =>
  Layer.build(layer).pipe(
    Effect.map((context) => Context.get(context, BoardLog))
  );

const twoInstances = Effect.fnUntraced(function* twoInstances() {
  const file = yield* tempFile;

  return [
    yield* openLog(sqliteLog("shared", file)),
    yield* openLog(sqliteLog("shared", file, { pollInterval: "100 millis" })),
  ] as const;
});

describe("board log on one SQLite file", () => {
  it.live.prop(
    "of several writers racing for one head, exactly one wins",
    { writers: Schema.Int.check(Schema.isBetween({ maximum: 6, minimum: 2 })) },
    ({ writers }) =>
      Effect.gen(function* race() {
        const logs = yield* twoInstances();

        const results = yield* Effect.forEach(
          Array.from({ length: writers }, (_, index) => index),
          (index) =>
            Effect.result(
              logs[index % 2 === 0 ? 0 : 1].append(
                [draft(`w${String(index)}`)],
                0n
              )
            ),
          { concurrency: "unbounded" }
        );

        const wins = results.filter((result) => Result.isSuccess(result));

        expect(wins).toHaveLength(1);
        expect(yield* logs[0].head).toBe(1n);
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer))
  );

  it.live(
    "a second instance sees the first one's appends through polling",
    () =>
      Effect.gen(function* polled() {
        const [writer, reader] = yield* twoInstances();

        const seen = yield* reader
          .subscribe(0n)
          .pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);

        yield* writer.append([draft("one")], 0n);
        yield* writer.append([draft("two")], 1n);

        const events = yield* Fiber.join(seen);

        expect(events.map((event) => event.id)).toEqual(["one", "two"]);
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer))
  );

  it.live("a restart on the same file reads the log back", () =>
    Effect.gen(function* restart() {
      const file = yield* tempFile;

      yield* Effect.gen(function* write() {
        const log = yield* BoardLog;
        yield* log.append([draft("kept")], 0n);
      }).pipe(Effect.provide(sqliteLog("shared", file)));

      const events = yield* Effect.gen(function* readBack() {
        const log = yield* BoardLog;

        return yield* log.read(0n, 10);
      }).pipe(Effect.provide(sqliteLog("shared", file)));

      expect(events.map((event) => event.id)).toEqual(["kept"]);
    }).pipe(Effect.scoped, Effect.provide(BunServices.layer))
  );
});
