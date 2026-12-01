import * as Domain from "@alchemy.run/domain";
import { BoardLog, HeadMismatch } from "@mighty-board/board";
import type { BoardEvent, BoardLogService } from "@mighty-board/board";
import { Effect, Layer, Option, PubSub, Ref, Schedule, Stream } from "effect";

import { decodeStored, encodeDraft } from "./codec.ts";
import { BoardId, BoardLogApi } from "./model.ts";

const PAGE = 200;

export interface DomainBoardLogOptions {
  readonly boardId: string;
}

const commandIdFor = (
  boardId: string,
  expectedHead: bigint,
  events: readonly object[]
): string => `${boardId}:${expectedHead}:${JSON.stringify(events)}`;

const make = ({ boardId }: DomainBoardLogOptions) =>
  Effect.gen(function* makeDomainLog() {
    const api = yield* BoardLogApi.clientInProcess;
    const id = BoardId.make(boardId);
    const stream = `BoardLog/${boardId}`;
    const known = yield* Ref.make(0);
    const live = yield* PubSub.unbounded<BoardEvent>();

    const observe = (version: number) =>
      Ref.update(known, (current) => Math.max(current, version));

    const atLeast = Effect.map(Ref.get(known), (version) =>
      version === 0 ? {} : { atLeast: { stream, version } }
    );

    const append: BoardLogService["append"] = (drafts, expectedHead) => {
      const events = drafts.map(encodeDraft);

      return api
        .Append(
          id,
          { events, expectedHead: Number(expectedHead) },
          { commandId: commandIdFor(boardId, expectedHead, events) }
        )
        .pipe(
          Effect.tap((receipt) => observe(receipt.version)),
          Effect.map((receipt) =>
            events.map((stored, index) =>
              decodeStored(receipt.version - events.length + 1 + index, stored)
            )
          ),
          Effect.catchTags({
            HeadMismatch: (mismatch) =>
              observe(mismatch.head).pipe(
                Effect.andThen(
                  Effect.fail(
                    new HeadMismatch({
                      actual: BigInt(mismatch.head),
                      expected: expectedHead,
                    })
                  )
                )
              ),
            RpcClientError: Effect.die,
          })
        );
    };

    const head: BoardLogService["head"] = atLeast.pipe(
      Effect.flatMap((options) => api.BoardFeed.get(id, options)),
      Effect.map((state) => BigInt(state?.head ?? 0)),
      Effect.orDie
    );

    const read: BoardLogService["read"] = (after, limit) =>
      atLeast.pipe(
        Effect.flatMap((options) =>
          api.BoardFeed.list(id, {
            ...options,
            after: Number(after < 0n ? 0n : after),
            take: limit,
          })
        ),
        Effect.map((page) =>
          page.entries.map(({ envelope, event }) =>
            decodeStored(envelope.seq, event.event)
          )
        ),
        Effect.orDie
      );

    const published = yield* Ref.make(0);

    const pump = Effect.gen(function* pumpLiveEvents() {
      const after = yield* Ref.get(published);

      yield* api.BoardFeed.events(id, { after }).pipe(
        Stream.filter(Domain.Read.isEvent),
        Stream.runForEach(({ envelope, event }) =>
          PubSub.publish(live, decodeStored(envelope.seq, event.event)).pipe(
            Effect.andThen(Ref.set(published, envelope.seq))
          )
        )
      );
    });

    const startingHead = yield* head;

    yield* Ref.set(published, Number(startingHead));
    yield* pump.pipe(
      Effect.tapCause(Effect.logWarning),
      Effect.retry(Schedule.spaced("1 second")),
      Effect.forkScoped
    );

    const history = (after: bigint): Stream.Stream<BoardEvent> =>
      Stream.paginate(after, (cursor) =>
        read(cursor, PAGE).pipe(
          Effect.map((page) => [
            page,
            page.length < PAGE
              ? Option.none()
              : Option.fromNullishOr(page.at(-1)?.seq),
          ])
        )
      );

    const subscribe: BoardLogService["subscribe"] = (after) =>
      Stream.unwrap(
        Effect.gen(function* openSubscription() {
          const subscription = yield* PubSub.subscribe(live);
          const covered = yield* Ref.make(after < 0n ? 0n : after);

          const backlog = history(after < 0n ? 0n : after).pipe(
            Stream.tap((event) => Ref.set(covered, event.seq))
          );

          const fresh = Stream.fromSubscription(subscription).pipe(
            Stream.filterEffect((event) =>
              Effect.map(Ref.get(covered), (seen) => event.seq > seen)
            )
          );

          return Stream.concat(backlog, fresh);
        })
      );

    return { append, head, read, subscribe } satisfies BoardLogService;
  });

export const domain = (options: DomainBoardLogOptions) =>
  Layer.effect(BoardLog, make(options));
