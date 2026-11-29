import { BoardLog, HeadMismatch } from "@mighty-board/board";
import type { BoardEvent, BoardLogService } from "@mighty-board/board";
import {
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  PubSub,
  Queue,
  Ref,
  Schedule,
  Schema,
  Stream,
} from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { decodePayload, encodeDraft } from "./codec.ts";

const PAGE = 200;

export const DEFAULT_POLL_INTERVAL = Duration.seconds(30);

export interface SqlBoardLogOptions {
  readonly boardId: string;
  readonly pollInterval?: Duration.Input;
}

const HeadRow = Schema.Struct({ head: Schema.String });

const EventRow = Schema.Struct({
  payload: Schema.String,
  position: Schema.String,
});

const decodeHead = Schema.decodeUnknownEffect(HeadRow);

const decodeEventRow = Schema.decodeUnknownEffect(EventRow);

export const migrate = Effect.gen(function* migrateBoardEvents() {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`CREATE TABLE IF NOT EXISTS board_events (
    board_id TEXT NOT NULL,
    seq BIGINT NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (board_id, seq)
  )`;
});

const make = ({
  boardId,
  pollInterval = DEFAULT_POLL_INTERVAL,
}: SqlBoardLogOptions) =>
  Effect.gen(function* makeSqlLog() {
    const sql = yield* SqlClient.SqlClient;

    yield* migrate;

    const wake = yield* Queue.sliding<true>(1);
    const live = yield* PubSub.unbounded<BoardEvent>();

    const headQuery =
      sql`SELECT CAST(COALESCE(MAX(seq), 0) AS TEXT) AS head FROM board_events WHERE board_id = ${boardId}`.pipe(
        Effect.flatMap(([row]) => decodeHead(row)),
        Effect.map(({ head }) => BigInt(head)),
        Effect.orDie
      );

    const readRows = (after: bigint, limit: number) =>
      sql`SELECT CAST(seq AS TEXT) AS position, payload FROM board_events WHERE board_id = ${boardId} AND seq > ${Number(after < 0n ? 0n : after)} ORDER BY seq ASC LIMIT ${Math.max(0, limit)}`.pipe(
        Effect.flatMap(Effect.forEach((row) => decodeEventRow(row))),
        Effect.map((rows) =>
          rows.map(({ payload, position }) =>
            decodePayload(BigInt(position), payload)
          )
        ),
        Effect.orDie
      );

    const append: BoardLogService["append"] = (drafts, expectedHead) => {
      const first = Number(expectedHead);

      const rows = drafts.map((draft, index) => ({
        payload: encodeDraft(draft),
        seq: first + 1 + index,
      }));

      const mismatch = (actual: bigint) =>
        new HeadMismatch({ actual, expected: expectedHead });

      const commit = sql.withTransaction(
        Effect.gen(function* appendRows() {
          const actual = yield* headQuery;

          if (actual !== expectedHead) {
            return yield* mismatch(actual);
          }

          yield* Effect.forEach(
            rows,
            (row) =>
              sql`INSERT INTO board_events (board_id, seq, payload) VALUES (${boardId}, ${row.seq}, ${row.payload})`,
            { discard: true }
          );

          return rows.length;
        })
      );

      return commit.pipe(
        Effect.catchTag("SqlError", (failure) =>
          Predicate.isTagged(failure.reason, "UniqueViolation")
            ? headQuery.pipe(
                Effect.flatMap((actual) => Effect.fail(mismatch(actual)))
              )
            : Effect.die(failure)
        ),
        Effect.tap(() => Queue.offer(wake, true)),
        Effect.map(() =>
          drafts.map((draft, index): BoardEvent => ({
            ...draft,
            seq: expectedHead + 1n + BigInt(index),
          }))
        )
      );
    };

    const published = yield* Ref.make(yield* headQuery);

    const flush: Effect.Effect<void> = Effect.gen(function* publishNew() {
      const after = yield* Ref.get(published);
      const page = yield* readRows(after, PAGE);
      const last = page.at(-1);

      if (last === undefined) {
        return;
      }

      yield* PubSub.publishAll(live, page);
      yield* Ref.set(published, last.seq);

      if (page.length === PAGE) {
        yield* flush;
      }
    });

    yield* flush.pipe(
      Effect.andThen(Effect.race(Queue.take(wake), Effect.sleep(pollInterval))),
      Effect.forever,
      Effect.tapCause(Effect.logWarning),
      Effect.retry(Schedule.spaced("1 second")),
      Effect.forkScoped
    );

    const history = (after: bigint): Stream.Stream<BoardEvent> =>
      Stream.paginate(after, (cursor) =>
        readRows(cursor, PAGE).pipe(
          Effect.map((page) => [
            page,
            page.length < PAGE
              ? Option.none()
              : Option.map(
                  Option.fromNullishOr(page.at(-1)),
                  (event) => event.seq
                ),
          ])
        )
      );

    const subscribe: BoardLogService["subscribe"] = (after) =>
      Stream.unwrap(
        Effect.gen(function* openSubscription() {
          const start = after < 0n ? 0n : after;
          const subscription = yield* PubSub.subscribe(live);
          const covered = yield* Ref.make(start);

          const backlog = history(start).pipe(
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

    return {
      append,
      head: headQuery,
      read: readRows,
      subscribe,
    } satisfies BoardLogService;
  });

export const boardLogSql = (options: SqlBoardLogOptions) =>
  Layer.effect(BoardLog, make(options));
