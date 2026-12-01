import { BoardEventSchema } from "@mighty-board/board";
import type { BoardEvent } from "@mighty-board/board";
import { sseFrames } from "@mighty-board/client/sse";
import { DateTime, Effect, Layer, Schema, Stream } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";

import {
  BoardClient,
  BoardClientError,
  PlatformSchema,
} from "../board-client.ts";
import type {
  ApiToken,
  BoardClientService,
  MeValue,
  Platform,
} from "../board-client.ts";
import { RemoteOperations, rpcOperations } from "./operations.ts";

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
  Schema.fromJsonString(Schema.toCodecJson(BoardEventSchema))
);

const ServerErrorFrame = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
});

const decodeErrorFrame = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ServerErrorFrame)
);

const EVENTS_PATH = "/api/v1/events";

const PlatformList = Schema.Array(PlatformSchema);

const PlatformRedirect = Schema.Struct({ url: Schema.String });

export const listPlatforms = (
  http: HttpClient.HttpClient
): Effect.Effect<readonly Platform[], BoardClientError> =>
  http.get("/api/auth/platforms").pipe(
    Effect.flatMap((response) =>
      response.status === 404
        ? Effect.succeed<readonly Platform[]>([])
        : HttpClientResponse.filterStatusOk(response).pipe(
            Effect.flatMap(HttpClientResponse.schemaBodyJson(PlatformList))
          )
    ),
    Effect.mapError(transport("Listing sign-in platforms"))
  );

export const eventStream = (
  http: HttpClient.HttpClient,
  after: string
): Stream.Stream<BoardEvent, BoardClientError> =>
  HttpClientResponse.stream(
    http.execute(
      HttpClientRequest.get(EVENTS_PATH).pipe(
        HttpClientRequest.setHeaders({
          accept: "text/event-stream",
          "last-event-id": after,
        })
      )
    )
  ).pipe(
    Stream.decodeText(),
    Stream.mapError(transport("The live event stream")),
    sseFrames,
    Stream.mapEffect((frame) =>
      frame.event === "error"
        ? decodeErrorFrame(frame.data).pipe(
            Effect.mapError(transport("Decoding a stream error")),
            Effect.flatMap((failure) =>
              Effect.fail(new BoardClientError(failure))
            )
          )
        : Effect.succeed(frame)
    ),
    Stream.filter((frame) => frame.id !== undefined),
    Stream.mapEffect((frame) =>
      decodeEvent(frame.data).pipe(
        Effect.mapError(transport("Decoding a board event"))
      )
    )
  );

export const makeRemoteClient = Effect.gen(function* makeRemote() {
  const base = yield* HttpClient.HttpClient;
  const http = base.pipe(HttpClient.filterStatusOk);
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
    events: (after) => eventStream(http, after),
    me: session,
    mode: "remote",
    platformSignIn: ({ callbackURL, providerId }) =>
      postJson("/api/auth/sign-in/social", {
        callbackURL,
        provider: providerId,
      }).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(PlatformRedirect)),
        Effect.map((answer) => answer.url),
        Effect.mapError(transport("Starting the platform sign-in"))
      ),
    platforms: listPlatforms(base),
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
  operations: Layer.Layer<RemoteOperations> = rpcOperations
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
