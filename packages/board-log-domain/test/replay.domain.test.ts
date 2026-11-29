import { expect, it } from "@effect/vitest";
import { BoardLog } from "@mighty-board/board";
import type { DraftEvent } from "@mighty-board/board";
import { Effect } from "effect";

import { logLayer } from "./world.ts";

const draft: DraftEvent = {
  at: 1,
  by: { principal: "ada" },
  id: "evt-1",
  path: "general",
  type: "channel.created",
};

it.effect("a retried append replays its receipt instead of mismatching", () =>
  Effect.gen(function* retried() {
    const log = yield* BoardLog;
    const first = yield* log.append([draft], 0n);
    const retry = yield* log.append([draft], 0n);

    expect(retry).toEqual(first);
    expect(yield* log.head).toBe(1n);
  }).pipe(Effect.provide(logLayer("replay")))
);
