import {
  Board,
  CurrentActor,
  InvalidRequest,
  MAX_WAIT_SECONDS,
  boardCapabilities,
} from "@mighty-board/board";
import type { BoardError, EventPage } from "@mighty-board/board";
import { boardWait, taskClaim } from "@mighty-board/board/contracts";
import { implement } from "@mighty-board/capability/implement";
import { McpProgress } from "@mighty-board/capability/mcp-server";
import { Clock, Effect } from "effect";

export const MAX_MCP_WAIT_SECONDS = 3600;

export const PROGRESS_SLICE_SECONDS = 10;

const totalSecondsOf = (requested: number | undefined, fallback: number) =>
  Math.min(MAX_MCP_WAIT_SECONDS, Math.max(0, requested ?? fallback));

const sliceOf = (remainingSeconds: number) =>
  Math.max(0, Math.min(PROGRESS_SLICE_SECONDS, Math.ceil(remainingSeconds)));

interface Attempt<A, S> {
  readonly done: boolean;
  readonly state: S;
  readonly value: A;
}

const holdUntilDone = <A, S>(
  total: number,
  initial: S,
  attempt: (
    sliceSeconds: number,
    state: S
  ) => Effect.Effect<Attempt<A, S>, BoardError>
) =>
  Effect.gen(function* hold() {
    const startedAt = yield* Clock.currentTimeMillis;

    const secondsSince = Clock.currentTimeMillis.pipe(
      Effect.map((now) => (now - startedAt) / 1000)
    );

    const go = (state: S): Effect.Effect<A, BoardError> =>
      Effect.gen(function* step() {
        const elapsed = yield* secondsSince;

        yield* McpProgress.report(Math.min(elapsed, total), total, "waiting");

        const outcome = yield* attempt(sliceOf(total - elapsed), state);
        const after = yield* secondsSince;

        return outcome.done || after >= total
          ? outcome.value
          : yield* go(outcome.state);
      });

    return yield* go(initial);
  });

const longBoardWait = implement(boardWait, ({ after, all, filter, timeout }) =>
  Effect.gen(function* waitLong() {
    const board = yield* Board;
    const caller = yield* CurrentActor;

    return yield* holdUntilDone<EventPage, string | undefined>(
      totalSecondsOf(timeout, MAX_WAIT_SECONDS),
      after,
      (sliceSeconds, cursor) =>
        board
          .wait(caller, {
            after: cursor,
            all,
            filter,
            timeoutSeconds: sliceSeconds,
          })
          .pipe(
            Effect.map((page) => ({
              done: page.events.length > 0,
              state: page.cursor,
              value: page,
            }))
          )
    );
  })
);

const longTaskClaim = implement(
  taskClaim,
  ({ channel, from, id, labels, lease, wait }) =>
    Effect.gen(function* claimLong() {
      const board = yield* Board;
      const caller = yield* CurrentActor;

      if (id !== undefined) {
        return yield* board.taskClaim(caller, { from, id, lease });
      }

      if (channel === undefined) {
        return yield* new InvalidRequest({
          message:
            "task_claim needs an `id` or a `channel`. Fix: pass the task's id, or a channel path to take its oldest ready task.",
        });
      }

      return yield* holdUntilDone(
        totalSecondsOf(wait, 0),
        undefined,
        (sliceSeconds) =>
          board
            .taskClaimReady(caller, {
              channel,
              from,
              labels,
              lease,
              waitSeconds: sliceSeconds,
            })
            .pipe(
              Effect.map((claimed) => ({
                done: claimed !== null,
                state: undefined,
                value: claimed,
              }))
            )
      );
    })
);

const replacedNames: ReadonlySet<string> = new Set([
  boardWait.name,
  taskClaim.name,
]);

export const mcpBoardCapabilities = [
  ...boardCapabilities.filter(
    (capability) => !replacedNames.has(capability.contract.name)
  ),
  longBoardWait,
  longTaskClaim,
] as const;
