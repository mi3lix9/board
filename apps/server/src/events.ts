import { BoardEventSchema, MAX_WAIT_SECONDS } from "@mighty-board/board";
import type {
  Actor,
  EventPage,
  BoardError,
  BoardEvent,
  BoardService,
  EventFilter,
} from "@mighty-board/board";
import { EventPageSchema } from "@mighty-board/board/contracts";
import { Effect, Option, Schema, Stream } from "effect";

import { errorResponse } from "./error-envelope.ts";

const encodeEvent = Schema.encodeEffect(
  Schema.fromJsonString(Schema.toCodecJson(BoardEventSchema))
);

const encodePage = Schema.encodeEffect(Schema.toCodecJson(EventPageSchema));

const encoder = new TextEncoder();

const HEARTBEAT_FRAME = ": keepalive\n\n";

const OPEN_FRAME = "retry: 2000\n: connected\n\n";

const STATUS_BY_CODE = new Map([
  ["channel_not_found", 404],
  ["forbidden", 403],
  ["invalid_cursor", 400],
  ["invalid_request", 400],
]);

const failed = (failure: BoardError) =>
  errorResponse(
    STATUS_BY_CODE.get(failure._tag) ?? 400,
    failure._tag,
    failure.message
  );

const labelsOf = (params: URLSearchParams) => {
  const entries = params.getAll("label").flatMap((pair): [string, string][] => {
    const split = pair.indexOf("=");

    return split < 1 ? [] : [[pair.slice(0, split), pair.slice(split + 1)]];
  });

  return entries.length === 0 ? undefined : Object.fromEntries(entries);
};

export const filterOf = (params: URLSearchParams): EventFilter => ({
  by: params.get("by") ?? undefined,
  channel: params.get("channel") ?? undefined,
  labels: labelsOf(params),
  mentions: params.get("mentions") ?? undefined,
  text: params.get("text") ?? undefined,
});

const integerParam = (params: URLSearchParams, name: string) => {
  const raw = params.get(name);
  const parsed = raw === null ? Number.NaN : Math.trunc(Number(raw));

  return Number.isFinite(parsed) ? parsed : undefined;
};

const frameOf = (event: BoardEvent) =>
  encodeEvent(event).pipe(
    Effect.map(
      (data) =>
        `id: ${event.seq.toString()}\nevent: ${event.type}\ndata: ${data}\n\n`
    ),
    Effect.orDie
  );

const errorFrame = (failure: BoardError) =>
  `event: error\ndata: ${JSON.stringify({ code: failure._tag, message: failure.message })}\n\n`;

const pageFrames = (page: EventPage) =>
  page.events.length === 0
    ? Effect.succeed(HEARTBEAT_FRAME)
    : // oxlint-disable-next-line unicorn/no-array-method-this-argument -- `Effect.forEach` is not `Array#forEach`; its second argument is the effectful mapper.
      Effect.forEach(page.events, frameOf).pipe(
        Effect.map((frames) => frames.join(""))
      );

const nextPage = (
  board: BoardService,
  caller: Actor,
  options: { readonly all: boolean; readonly filter: EventFilter },
  cursor: string
): Effect.Effect<readonly [readonly string[], Option.Option<string>]> =>
  board
    .wait(caller, {
      after: cursor,
      all: options.all,
      filter: options.filter,
      timeoutSeconds: MAX_WAIT_SECONDS,
    })
    .pipe(
      Effect.flatMap((page) =>
        Effect.map(
          pageFrames(page),
          (text) => [[text], Option.some(page.cursor)] as const
        )
      ),
      Effect.match({
        onFailure: (failure) => [[errorFrame(failure)], Option.none()] as const,
        onSuccess: (step) => step,
      })
    );

const liveFrames = (
  board: BoardService,
  caller: Actor,
  options: {
    readonly all: boolean;
    readonly filter: EventFilter;
    readonly start: string;
  }
) =>
  Stream.paginate(options.start, (cursor) =>
    nextPage(board, caller, options, cursor)
  );

const stream = (
  board: BoardService,
  caller: Actor,
  options: {
    readonly all: boolean;
    readonly filter: EventFilter;
    readonly resumeAfter: string | undefined;
  }
) =>
  Effect.gen(function* openStream() {
    const start =
      options.resumeAfter ??
      (yield* board.wait(caller, { timeoutSeconds: 0 })).cursor;

    const frames = Stream.make(OPEN_FRAME).pipe(
      Stream.concat(
        liveFrames(board, caller, {
          all: options.all,
          filter: options.filter,
          start,
        })
      ),
      Stream.map((text) => encoder.encode(text))
    );

    return new Response(Stream.toReadableStream(frames), {
      headers: {
        "cache-control": "no-cache, no-transform",
        "content-type": "text/event-stream; charset=utf-8",
        "x-accel-buffering": "no",
      },
    });
  }).pipe(
    Effect.match({ onFailure: failed, onSuccess: (response) => response })
  );

const poll = (
  board: BoardService,
  caller: Actor,
  options: {
    readonly after: string | undefined;
    readonly all: boolean;
    readonly filter: EventFilter;
    readonly limit: number | undefined;
    readonly wait: number | undefined;
  }
) =>
  Effect.gen(function* pollEvents() {
    const page =
      options.wait === undefined || options.wait <= 0
        ? yield* board.events(caller, {
            after: options.after,
            all: options.all,
            filter: options.filter,
            limit: options.limit,
          })
        : yield* board.wait(caller, {
            after: options.after,
            all: options.all,
            filter: options.filter,
            timeoutSeconds: options.wait,
          });

    return Response.json(yield* encodePage(page).pipe(Effect.orDie));
  }).pipe(
    Effect.match({ onFailure: failed, onSuccess: (response) => response })
  );

export const eventsResponse = (
  board: BoardService,
  caller: Actor,
  request: Request
): Effect.Effect<Response> => {
  const { searchParams } = new URL(request.url);

  const after =
    request.headers.get("last-event-id") ??
    searchParams.get("after") ??
    undefined;

  const filter = filterOf(searchParams);
  const all = searchParams.get("all") === "true";

  const wantsStream = (request.headers.get("accept") ?? "").includes(
    "text/event-stream"
  );

  return wantsStream
    ? stream(board, caller, { all, filter, resumeAfter: after })
    : poll(board, caller, {
        after,
        all,
        filter,
        limit: integerParam(searchParams, "limit"),
        wait: integerParam(searchParams, "wait"),
      });
};

export const isEventsPath = (pathname: string) => pathname === "/api/v1/events";
