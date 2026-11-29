import { Clock, Effect, Exit, Ref, Semaphore } from "effect";

import { InvalidCursor } from "./errors.ts";
import type { BoardError } from "./errors.ts";
import { applyInPlace } from "./fold.ts";
import { HeadMismatch } from "./head-mismatch.ts";
import type { BoardLogService } from "./log.ts";
import type {
  Actor,
  BoardEvent,
  DraftEvent,
  EventPayload,
  EventType,
} from "./schema.ts";
import { emptyState } from "./state.ts";
import type { BoardState } from "./state.ts";

export interface Tx {
  readonly emit: <T extends EventType>(
    type: T,
    payload: EventPayload<T>,
    by?: Actor
  ) => Effect.Effect<void>;
  readonly now: number;
  readonly state: BoardState;
}

const PAGE = 500;

const MAX_ATTEMPTS = 12;

const withSeq = (draft: DraftEvent, seq: bigint): BoardEvent =>
  // SAFETY: a draft is a board event minus its seq, so restoring seq rebuilds the same union member.
  ({ ...draft, seq });

export const parseCursor = (
  value: string | undefined,
  fallback: bigint
): Effect.Effect<bigint, InvalidCursor> => {
  if (value === undefined) {
    return Effect.succeed(fallback);
  }

  if (!/^[0-9]{1,30}$/u.test(value)) {
    return Effect.fail(
      new InvalidCursor({
        message: `Cursor "${value}" is not one the board issued. Fix: pass a cursor from an earlier response.`,
      })
    );
  }

  return Effect.succeed(BigInt(value));
};

export const foldLogInto = (
  log: BoardLogService,
  state: BoardState,
  upTo?: bigint
): Effect.Effect<void> =>
  Effect.gen(function* foldLog() {
    for (;;) {
      const page = yield* log.read(state.head, PAGE);

      if (page.length === 0) {
        return;
      }

      for (const event of page) {
        if (upTo !== undefined && event.seq > upTo) {
          return;
        }

        applyInPlace(state, event);
      }
    }
  });

export const transactorFor = (
  log: BoardLogService,
  newId: Effect.Effect<string>
) =>
  Effect.gen(function* transactorForService() {
    const cache = yield* Ref.make<BoardState | null>(null);
    const lock = yield* Semaphore.make(1);

    const load = Effect.gen(function* loadState() {
      const state = (yield* Ref.get(cache)) ?? emptyState();
      yield* foldLogInto(log, state);
      yield* Ref.set(cache, state);

      return state;
    });

    const attempt = <A>(
      caller: Actor,
      body: (tx: Tx) => Effect.Effect<A, BoardError>,
      count: number
    ): Effect.Effect<A, BoardError> =>
      Effect.gen(function* runAttempt() {
        const state = yield* load;
        const startHead = state.head;
        const now = yield* Clock.currentTimeMillis;
        const pending: DraftEvent[] = [];

        const tx: Tx = {
          emit: (type, payload, by) =>
            Effect.gen(function* emitEvent() {
              const id = yield* newId;

              // SAFETY: type and payload are paired by EventPayload<T>, so the merged object is one union member.
              // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- The generic type and payload pair cannot be proven to be one union member by the compiler.
              const draft = {
                at: now,
                by: by ?? caller,
                id,
                type,
                ...payload,
              } as unknown as DraftEvent;

              pending.push(draft);
              applyInPlace(state, withSeq(draft, state.head + 1n));
            }),
          now,
          state,
        };

        const result = yield* body(tx).pipe(
          Effect.onError(() =>
            pending.length > 0 ? Ref.set(cache, null) : Effect.void
          )
        );

        if (pending.length === 0) {
          return result;
        }

        const landed = yield* Effect.isSuccess(
          log.append(pending, startHead)
        ).pipe(
          Effect.onExit((exit) =>
            Exit.isSuccess(exit) && exit.value
              ? Effect.void
              : Ref.set(cache, null)
          )
        );

        if (landed) {
          return result;
        }

        if (count >= MAX_ATTEMPTS) {
          return yield* Effect.die(
            new HeadMismatch({
              actual: yield* log.head,
              expected: startHead,
            })
          );
        }

        return yield* attempt(caller, body, count + 1);
      });

    const transact = <A>(
      caller: Actor,
      body: (tx: Tx) => Effect.Effect<A, BoardError>
    ): Effect.Effect<A, BoardError> =>
      lock.withPermits(1)(attempt(caller, body, 0));

    return { transact };
  });
