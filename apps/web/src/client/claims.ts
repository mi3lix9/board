import type { ClaimHandle, TaskItem } from "@mighty-board/board";
import { Effect, Predicate, Ref } from "effect";

import { BoardClientError } from "./board-client.ts";

const missingHandle = (id: string) =>
  new BoardClientError({
    code: "claim_lost",
    message: `This tab holds no claim on task "${id}". The claim belongs to another actor or another tab. Fix: claim the task again, or ask its holder.`,
  });

export const trackClaims = Effect.gen(function* claimHandles() {
  const handles = yield* Ref.make<ReadonlyMap<string, ClaimHandle>>(new Map());

  const forget = (id: string) =>
    Ref.update(
      handles,
      (held) => new Map([...held].filter(([key]) => key !== id))
    );

  const remember = (id: string, handle: ClaimHandle) =>
    Ref.update(
      handles,
      (held) =>
        new Map([...held, [id, { epoch: handle.epoch, token: handle.token }]])
    );

  const peek = (id: string) =>
    Ref.get(handles).pipe(Effect.map((held) => held.get(id)));

  const require = (id: string) =>
    peek(id).pipe(
      Effect.filterOrFail(Predicate.isNotUndefined, () => missingHandle(id))
    );

  const settle = (id: string) => (item: TaskItem) =>
    item.task.state === "claimed"
      ? Effect.succeed(item)
      : Effect.as(forget(id), item);

  return { peek, remember, require, settle };
});
