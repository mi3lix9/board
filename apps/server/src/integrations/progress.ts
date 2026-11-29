import { Deferred, Effect, Ref } from "effect";

interface Waiter {
  readonly done: Deferred.Deferred<boolean>;
  readonly target: bigint;
}

interface ProgressState {
  readonly reached: bigint;
  readonly waiters: readonly Waiter[];
}

export interface Progress {
  readonly advance: (position: bigint) => Effect.Effect<void>;
  readonly reached: (position: bigint) => Effect.Effect<void>;
}

export const progressFrom = (start: bigint): Effect.Effect<Progress> =>
  Effect.gen(function* progressFromTracker() {
    const state = yield* Ref.make<ProgressState>({
      reached: start,
      waiters: [],
    });

    const advance = (position: bigint) =>
      Effect.gen(function* advanceTo() {
        const released = yield* Ref.modify(state, (current) => {
          const next = position > current.reached ? position : current.reached;

          const ready = current.waiters.filter(
            (waiter) => waiter.target <= next
          );

          return [
            ready,
            {
              reached: next,
              waiters: current.waiters.filter((waiter) => waiter.target > next),
            },
          ] as const;
        });

        // oxlint-disable-next-line unicorn/no-array-method-this-argument -- `Effect.forEach` is not `Array#forEach`; its second argument is the effectful mapper.
        yield* Effect.forEach(released, (waiter) =>
          Deferred.succeed(waiter.done, true)
        );
      });

    const reached = (position: bigint) =>
      Effect.gen(function* waitFor() {
        const done = yield* Deferred.make<boolean>();

        const already = yield* Ref.modify(state, (current) =>
          current.reached >= position
            ? ([true, current] as const)
            : ([
                false,
                {
                  ...current,
                  waiters: [...current.waiters, { done, target: position }],
                },
              ] as const)
        );

        if (!already) {
          yield* Deferred.await(done);
        }
      });

    return { advance, reached } satisfies Progress;
  });
