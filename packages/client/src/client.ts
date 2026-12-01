import { boardContracts } from "@mighty-board/board/contracts";
import { BoardEventSchema } from "@mighty-board/board/schema";
import type { BoardEvent } from "@mighty-board/board/schema";
import type { AnyContract } from "@mighty-board/capability/contract";
import { Effect, Schema, Stream } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import type { HttpClientError } from "effect/http";

import { BoardApiError, ErrorEnvelope } from "./errors.ts";
import { sseFrames } from "./sse.ts";

type Contract = (typeof boardContracts)[number];

export type ClientError =
  | BoardApiError
  | HttpClientError.HttpClientError
  | Schema.SchemaError;

export type Operations = {
  readonly [C in Contract as C["name"]]: (
    input: C["input"]["Type"]
  ) => Effect.Effect<C["output"]["Type"], ClientError>;
};

export interface ClientOptions {
  readonly as?: string | undefined;
  readonly token: string;
  readonly url: string;
}

export interface EventsQuery {
  readonly after?: string | undefined;
  readonly all?: boolean | undefined;
  readonly by?: string | undefined;
  readonly channel?: string | undefined;
  readonly labels?: Readonly<Record<string, string>> | undefined;
  readonly mentions?: string | undefined;
  readonly text?: string | undefined;
}

export interface AttachmentFile {
  readonly data: Uint8Array;
  readonly name: string;
  readonly type?: string | undefined;
}

export const UploadedAttachmentSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  size: Schema.Int,
  type: Schema.String,
});

export type UploadedAttachment = typeof UploadedAttachmentSchema.Type;

export interface BoardClient extends Operations {
  readonly attachments: {
    readonly upload: (
      file: AttachmentFile
    ) => Effect.Effect<UploadedAttachment, ClientError>;
  };
  readonly events: (
    query?: EventsQuery
  ) => Stream.Stream<BoardEvent, ClientError>;
}

const decodeEvent = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.toCodecJson(BoardEventSchema))
);

const searchOf = (query: EventsQuery) => {
  const params = new URLSearchParams();

  for (const [name, value] of [
    ["by", query.by],
    ["channel", query.channel],
    ["mentions", query.mentions],
    ["text", query.text],
  ] as const) {
    if (value !== undefined) {
      params.set(name, value);
    }
  }

  for (const [key, value] of Object.entries(query.labels ?? {})) {
    params.append("label", `${key}=${value}`);
  }

  if (query.all === true) {
    params.set("all", "true");
  }

  const search = params.toString();

  return search === "" ? "" : `?${search}`;
};

const failureOf = (response: HttpClientResponse.HttpClientResponse) =>
  response.text.pipe(
    Effect.flatMap((text) =>
      Schema.decodeEffect(ErrorEnvelope)(text).pipe(
        Effect.map(({ error }) => error),
        Effect.orElseSucceed(() => ({
          code: "error",
          message:
            text === ""
              ? `The request failed with status ${String(response.status)}.`
              : text,
        }))
      )
    ),
    Effect.flatMap((refusal) =>
      Effect.fail(new BoardApiError({ ...refusal, status: response.status }))
    )
  );

const checked = (response: HttpClientResponse.HttpClientResponse) =>
  response.status >= 400 ? failureOf(response) : Effect.succeed(response);

export const make = (options: ClientOptions) =>
  Effect.gen(function* makeBoardClient() {
    const http = yield* HttpClient.HttpClient;
    const base = options.url.replace(/\/+$/u, "");

    const identity = { authorization: `Bearer ${options.token}` };

    const headers =
      options.as === undefined
        ? identity
        : { ...identity, "x-board-as": options.as };

    const invoke = (contract: AnyContract) => {
      const encode = Schema.encodeUnknownEffect(
        Schema.fromJsonString(Schema.toCodecJson(contract.input))
      );

      const decode = Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.toCodecJson(contract.output))
      );

      // oxlint-disable-next-line anti-slop/no-unknown-parameters -- the contract's `encode` validates this input before it is sent.
      return (input: unknown): Effect.Effect<unknown, ClientError> =>
        Effect.gen(function* call() {
          const body = yield* encode(input);

          const response = yield* http
            .execute(
              HttpClientRequest.post(`${base}/api/v1/${contract.name}`).pipe(
                HttpClientRequest.setHeaders(headers),
                HttpClientRequest.bodyText(body, "application/json")
              )
            )
            .pipe(Effect.flatMap(checked));

          const text = yield* response.text;

          return text === "" ? yield* Effect.void : yield* decode(text);
        });
    };

    const events = (
      query: EventsQuery = {}
    ): Stream.Stream<BoardEvent, ClientError> =>
      HttpClientResponse.stream(
        http
          .execute(
            HttpClientRequest.get(
              `${base}/api/v1/events${searchOf(query)}`
            ).pipe(
              HttpClientRequest.setHeaders(
                query.after === undefined
                  ? { ...headers, accept: "text/event-stream" }
                  : {
                      ...headers,
                      accept: "text/event-stream",
                      "last-event-id": query.after,
                    }
              )
            )
          )
          .pipe(Effect.flatMap(checked))
      ).pipe(
        Stream.decodeText(),
        sseFrames,
        Stream.filter((frame) => frame.id !== undefined),
        Stream.mapEffect((frame) => decodeEvent(frame.data))
      );

    const operations = Object.fromEntries(
      boardContracts.map((contract) => [contract.name, invoke(contract)])
    );

    // SAFETY: `operations` holds one entry per board contract name, each built from that contract's own input and output schemas, which is the shape `Operations` maps from `boardContracts`.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- an Object.fromEntries record cannot carry the per-name mapped type.
    const typed = operations as unknown as Operations;

    const upload = (file: AttachmentFile) =>
      http
        .execute(
          HttpClientRequest.post(`${base}/api/v1/attachments`).pipe(
            HttpClientRequest.setHeaders({
              ...headers,
              "x-board-filename": encodeURIComponent(file.name),
            }),
            HttpClientRequest.bodyUint8Array(
              file.data,
              file.type ?? "application/octet-stream"
            )
          )
        )
        .pipe(
          Effect.flatMap(checked),
          Effect.flatMap((response) => response.text),
          Effect.flatMap(
            Schema.decodeUnknownEffect(
              Schema.fromJsonString(UploadedAttachmentSchema)
            )
          )
        );

    return { ...typed, attachments: { upload }, events } satisfies BoardClient;
  });
