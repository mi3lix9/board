import { BoardEventSchema } from "@mighty-board/board";
import type { BoardEvent } from "@mighty-board/board";
import { Cause, DateTime, Effect, Layer, Queue, Schema, Stream } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";

import { BoardClient, BoardClientError } from "../board-client.ts";
import type { ApiToken, BoardClientService, MeValue } from "../board-client.ts";
import { RemoteOperations, unwiredOperations } from "./operations.ts";

const SessionSchema = Schema.Struct({
  user: Schema.Struct({
    id: Schema.String,
    name: Schema.optional(Schema.NullOr(Schema.String)),
  }),
});

const TokenRow = Schema.Struct({
  createdAt: Schema.Union([
    Schema.DateTimeUtcFromString,
    Schema.DateTimeUtcFromMillis,
  ]),
  id: Schema.String,
  name: Schema.optional(Schema.NullOr(Schema.String)),
  start: Schema.optional(Schema.NullOr(Schema.String)),
});

const TokenList = Schema.Union([
  Schema.Array(TokenRow),
  Schema.Struct({ apiKeys: Schema.Array(TokenRow) }),
]);

const CreatedToken = Schema.Struct({ ...TokenRow.fields, key: Schema.String });

const toToken = (row: typeof TokenRow.Type): ApiToken => ({
  createdAt: DateTime.toEpochMillis(row.createdAt),
  id: row.id,
  name: row.name ?? "token",
  start: row.start ?? null,
});

const unauthenticated = new BoardClientError({
  code: "unauthenticated",
  message:
    "You are not signed in, so the board won't answer. Fix: sign in at `/sign-in`.",
});

const transport = (what: string) => (error: { readonly message: string }) =>
  new BoardClientError({
    code: "transport",
    message: `${what} failed: ${error.message}. Fix: check that the board server is running and reachable.`,
  });

const decodeEvent = Schema.decodeUnknownEffect(
  Schema.fromJsonString(BoardEventSchema)
);

export const sseUrl = (after: string): string =>
  `/api/v1/events?after=${encodeURIComponent(after)}`;

const eventSource = (
  after: string
): Stream.Stream<BoardEvent, BoardClientError> =>
  Stream.callback<string, BoardClientError>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const source = new EventSource(sseUrl(after), {
          withCredentials: true,
        });

        source.addEventListener("message", (message) => {
          Queue.offerUnsafe(queue, String(message.data));
        });
        source.addEventListener("error", () => {
          if (source.readyState === EventSource.CLOSED) {
            Queue.failCauseUnsafe(
              queue,
              Cause.fail(
                transport("The live event stream")(
                  new Error("connection closed")
                )
              )
            );
          }
        });

        return source;
      }),
      (source) =>
        Effect.sync(() => {
          source.close();
        })
    )
  ).pipe(
    Stream.mapEffect((data) =>
      decodeEvent(data).pipe(
        Effect.mapError(transport("Decoding a board event"))
      )
    )
  );

export const makeRemoteClient = Effect.gen(function* makeRemote() {
  const http = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
  const operations = yield* RemoteOperations;

  const session = http.get("/api/auth/get-session").pipe(
    Effect.flatMap(
      HttpClientResponse.schemaBodyJson(Schema.NullOr(SessionSchema))
    ),
    Effect.mapError(transport("Reading your session")),
    Effect.flatMap((found) =>
      found === null
        ? Effect.fail(unauthenticated)
        : Effect.succeed<MeValue>({
            actor: { principal: `user:${found.user.id}` },
            display: found.user.name ?? found.user.id,
          })
    )
  );

  const postJson = (url: string, body: Readonly<Record<string, string>>) =>
    HttpClientRequest.post(url).pipe(
      HttpClientRequest.bodyJson(body),
      Effect.flatMap((request) => http.execute(request))
    );

  const client: BoardClientService = {
    ...operations,
    events: (after) => eventSource(after),
    me: session,
    mode: "remote",
    signIn: ({ email, password }) =>
      postJson("/api/auth/sign-in/email", { email, password }).pipe(
        Effect.mapError(transport("Signing in")),
        Effect.andThen(session)
      ),
    signUp: ({ email, name, password }) =>
      postJson("/api/auth/sign-up/email", { email, name, password }).pipe(
        Effect.mapError(transport("Creating your account")),
        Effect.andThen(session)
      ),
    tokenCreate: ({ name }) =>
      postJson("/api/auth/api-key/create", { name }).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(CreatedToken)),
        Effect.map((created) => ({
          secret: created.key,
          token: toToken(created),
        })),
        Effect.mapError(transport("Creating a token"))
      ),
    tokenList: http.get("/api/auth/api-key/list").pipe(
      Effect.flatMap(HttpClientResponse.schemaBodyJson(TokenList)),
      Effect.map((list) =>
        ("apiKeys" in list ? list.apiKeys : list).map(toToken)
      ),
      Effect.mapError(transport("Listing tokens"))
    ),
    tokenRevoke: ({ id }) =>
      postJson("/api/auth/api-key/delete", { keyId: id }).pipe(
        Effect.asVoid,
        Effect.mapError(transport("Revoking a token"))
      ),
  };

  return client;
});

export const remoteClientLayer = (
  operations: Layer.Layer<RemoteOperations> = unwiredOperations
) =>
  Layer.effect(BoardClient, makeRemoteClient).pipe(
    Layer.provide([FetchHttpClient.layer, operations])
  );

export const probeServer = HttpClient.get("/api/auth/get-session").pipe(
  Effect.map((response) => response.status < 500 && response.status !== 404),
  Effect.timeout("1500 millis"),
  Effect.orElseSucceed(() => false),
  Effect.provide(FetchHttpClient.layer)
);
