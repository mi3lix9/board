import { BunHttpServer, BunServices } from "@effect/platform-bun";
import {
  Auth,
  AuthConfig,
  authLiveWith,
  sqliteTarget,
} from "@mighty-board/auth";
import type { PlatformSettings, SignupPolicy } from "@mighty-board/auth";
import { Board } from "@mighty-board/board";
import type { BoardLog } from "@mighty-board/board";
import { Context, Effect, Layer, Option, Schema, Stream } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { AccessControl } from "../src/access.ts";
import type { AccessOptions } from "../src/access.ts";
import { composeApp } from "../src/app.ts";
import { boardLogLayer } from "../src/board-log.ts";
import { cryptoLayer } from "../src/crypto.ts";
import { createPerson } from "../src/dev.ts";
import { noIntegrations } from "../src/integrations/settings.ts";
import type { IntegrationSettings } from "../src/integrations/settings.ts";
import { Sync } from "../src/integrations/sync.ts";

export const PUBLIC_URL = "http://board.test";

export const sqlLog = (filename = ":memory:") =>
  boardLogLayer({
    boardId: "test",
    database: sqliteTarget(filename),
    kind: "sql",
  }).pipe(Layer.orDie);

const silentPlatform = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(request, new Response("{}", { status: 200 }))
    )
  )
);

const SECRET = "test-secret-0123456789-abcdefghijklmnopqrstuvwxyz";

export const infrastructureWith = <E, R>(
  log: Layer.Layer<BoardLog, E, R>,
  filename = ":memory:"
) =>
  Sync.layer(noIntegrations(PUBLIC_URL)).pipe(
    Layer.provide(silentPlatform),
    Layer.provideMerge(Board.layer().pipe(Layer.provide(log))),
    Layer.provideMerge(
      authLiveWith(
        AuthConfig.settings({
          database: sqliteTarget(filename),
          publicUrl: PUBLIC_URL,
          secret: SECRET,
        })
      )
    ),
    Layer.provideMerge(cryptoLayer),
    Layer.provideMerge(BunServices.layer)
  );

const infrastructure = Board.layer().pipe(
  Layer.provide(sqlLog()),
  Layer.provideMerge(
    authLiveWith(AuthConfig.settings({ publicUrl: PUBLIC_URL, secret: SECRET }))
  ),
  Layer.provideMerge(cryptoLayer),
  Layer.provideMerge(BunServices.layer)
);

export interface RestrictedOptions {
  readonly access: AccessOptions;
  readonly platforms?: readonly PlatformSettings[];
  readonly signup: SignupPolicy;
}

const restrictedInfrastructure = (options: RestrictedOptions) =>
  Layer.unwrap(
    Effect.gen(function* restrictedBoard() {
      const access = yield* AccessControl;

      return Board.layer({ policy: access.policy }).pipe(
        Layer.provide(sqlLog())
      );
    })
  ).pipe(
    Layer.provideMerge(AccessControl.layerWith(options.access)),
    Layer.provideMerge(
      authLiveWith(
        AuthConfig.settings({
          platforms: options.platforms ?? [],
          publicUrl: PUBLIC_URL,
          secret: SECRET,
          signup: options.signup,
        })
      )
    ),
    Layer.provideMerge(cryptoLayer),
    Layer.provideMerge(BunServices.layer)
  );

type App = Effect.Success<ReturnType<typeof composeApp>>;

export class TestApp extends Context.Service<TestApp, App>()(
  "@mighty-board/server/test/TestApp"
) {
  static readonly layerWith = (
    settings: IntegrationSettings,
    platform: Layer.Layer<HttpClient.HttpClient>
  ) =>
    Layer.effect(
      TestApp,
      composeApp({ publicUrl: PUBLIC_URL, webDist: "/nonexistent-web-dist" })
    ).pipe(
      Layer.provideMerge(Sync.layer(settings).pipe(Layer.provide(platform))),
      Layer.provideMerge(infrastructure)
    );

  static readonly layerRestricted = (
    options: RestrictedOptions,
    settings: IntegrationSettings = noIntegrations(PUBLIC_URL),
    platform: Layer.Layer<HttpClient.HttpClient> = silentPlatform
  ) =>
    Layer.effect(
      TestApp,
      composeApp({ publicUrl: PUBLIC_URL, webDist: "/nonexistent-web-dist" })
    ).pipe(
      Layer.provideMerge(Sync.layer(settings).pipe(Layer.provide(platform))),
      Layer.provideMerge(restrictedInfrastructure(options))
    );

  static readonly layer = TestApp.layerWith(
    noIntegrations(PUBLIC_URL),
    silentPlatform
  );
}

const uniqueSuffix = Effect.gen(function* uniqueSuffix() {
  const random = yield* SecureRandom.SecureRandom;

  return (yield* random.ulid).toLowerCase();
});

export const newPerson = Effect.fnUntraced(function* newPerson(name: string) {
  const suffix = yield* uniqueSuffix;

  return yield* createPerson(PUBLIC_URL, {
    email: `${name}-${suffix}@board.test`,
    name,
    password: "password1234",
  });
});

export const signUpStatus = Effect.fnUntraced(function* signUpStatus(
  email: string
) {
  const app = yield* TestApp;

  const response = yield* app.handle(
    new Request(`${PUBLIC_URL}/api/auth/sign-up/email`, {
      body: JSON.stringify({
        email,
        name: "Someone",
        password: "password1234",
      }),
      headers: { "content-type": "application/json", origin: PUBLIC_URL },
      method: "POST",
    })
  );

  return response.status;
});

export interface CallOptions {
  readonly as?: string;
  readonly token?: string | undefined;
}

export const call = Effect.fnUntraced(function* call(
  name: string,
  body: Schema.Json,
  options: CallOptions = {}
) {
  const app = yield* TestApp;

  const headers = new Headers({ "content-type": "application/json" });

  if (options.token !== undefined) {
    headers.set("authorization", `Bearer ${options.token}`);
  }

  if (options.as !== undefined) {
    headers.set("x-board-as", options.as);
  }

  return yield* app.handle(
    new Request(`${PUBLIC_URL}/api/v1/${name}`, {
      body: JSON.stringify(body),
      headers,
      method: "POST",
    })
  );
});

export const bodyOf = <S extends Schema.Top>(schema: S, response: Response) =>
  Effect.promise(() => response.json()).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.orDie
  );

export const uniqueChannel = Effect.fnUntraced(function* uniqueChannel(
  prefix: string
) {
  return `${prefix}-${yield* uniqueSuffix}`;
});

export interface Frame {
  readonly data: string;
  readonly event: string;
  readonly id: string;
}

const frameFields = (block: string): Frame | undefined => {
  const lines = block.split("\n");

  const field = (name: string) =>
    lines.find((line) => line.startsWith(`${name}: `))?.slice(name.length + 2);

  const id = field("id");
  const data = field("data");

  return id === undefined || data === undefined
    ? undefined
    : { data, event: field("event") ?? "message", id };
};

export const framesOf = (text: string): readonly Frame[] =>
  text
    .split("\n\n")
    .map(frameFields)
    .filter((frame): frame is Frame => frame !== undefined);

export const readFrames = (response: Response, count: number) =>
  Stream.fromReadableStream({
    evaluate: () => response.body ?? new ReadableStream<Uint8Array>(),
    onError: (cause) => cause,
  }).pipe(
    Stream.decodeText(),
    Stream.scan(
      () => "",
      (seen, chunk) => seen + chunk
    ),
    Stream.takeUntil((text) => framesOf(text).length >= count),
    Stream.runLast,
    Effect.map((last) => framesOf(Option.getOrElse(last, () => ""))),
    Effect.timeout("8 seconds"),
    Effect.orDie
  );

export const openEvents = Effect.fnUntraced(function* openEvents(
  query: string,
  token: string,
  headers: Readonly<Record<string, string>> = {}
) {
  const app = yield* TestApp;

  return yield* app.handle(
    new Request(`${PUBLIC_URL}/api/v1/events${query}`, {
      headers: {
        accept: "text/event-stream",
        authorization: `Bearer ${token}`,
        ...headers,
      },
    })
  );
});

export const serveApp = Effect.gen(function* serveApp() {
  const app = yield* TestApp;

  const context = yield* Layer.build(
    HttpServer.serve(
      Effect.gen(function* handle() {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const web = yield* HttpServerRequest.toWeb(request);

        return HttpServerResponse.fromWeb(yield* app.handle(web));
      }).pipe(Effect.orDie)
    ).pipe(
      Layer.provideMerge(
        BunHttpServer.layer({ hostname: "127.0.0.1", port: 0 })
      )
    )
  );

  return HttpServer.formatAddress(
    Context.get(context, HttpServer.HttpServer).address
  );
});

const FrameText = Schema.fromJsonString(
  Schema.Struct({ text: Schema.optional(Schema.String) })
);

export const textsOf = (frames: readonly Frame[]) =>
  frames.flatMap((frame) => {
    const { text } = Schema.decodeSync(FrameText)(frame.data);

    return text === undefined ? [] : [text];
  });

export const authContext = Effect.gen(function* readAuthContext() {
  const { instance } = yield* Auth;

  return yield* Effect.promise(() => instance.$context);
});

export const verifyEmail = (email: string) =>
  Effect.gen(function* markVerified() {
    const context = yield* authContext;

    const found = yield* Effect.promise(() =>
      context.internalAdapter.findUserByEmail(email)
    );

    const person =
      found ?? (yield* Effect.die(`no person registered as ${email}`));

    yield* Effect.promise(() =>
      context.internalAdapter.updateUser(person.user.id, {
        emailVerified: true,
      })
    );
  });
