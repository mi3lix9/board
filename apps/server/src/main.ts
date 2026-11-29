#!/usr/bin/env bun

import { BunHttpServer, BunRuntime, BunServices } from "@effect/platform-bun";
import {
  AuthConfig,
  authLive,
  authLiveWith,
  signupConfig,
} from "@mighty-board/auth";
import { Board } from "@mighty-board/board";
import { Console, Effect, Layer } from "effect";
import { FetchHttpClient, HttpServer } from "effect/http";

import { AccessControl } from "./access.ts";
import { composeApp } from "./app.ts";
import { boardLogLayer } from "./board-log.ts";
import { ServerConfig } from "./config.ts";
import { cryptoLayer } from "./crypto.ts";
import { DEV_SECRET, seedDemo } from "./dev.ts";
import { integrationSettings } from "./integrations/settings.ts";
import { Sync } from "./integrations/sync.ts";
import { webHandler } from "./web-handler.ts";

const infrastructure = Layer.unwrap(
  Effect.gen(function* selectInfrastructure() {
    const config = yield* ServerConfig;

    const auth = config.dev
      ? authLiveWith(
          AuthConfig.settings({
            database: config.database,
            publicUrl: config.publicUrl,
            secret: DEV_SECRET,
            signup: yield* signupConfig("open"),
          })
        )
      : authLive;

    const settings = yield* integrationSettings(config.publicUrl);

    return Sync.layer(settings).pipe(
      Layer.provide(FetchHttpClient.layer),
      Layer.provideMerge(
        Layer.unwrap(
          Effect.gen(function* selectBoard() {
            const access = yield* AccessControl;

            return Board.layer({ policy: access.policy }).pipe(
              Layer.provide(
                boardLogLayer({
                  boardId: config.boardId,
                  database: config.database,
                  kind: config.boardLog,
                })
              )
            );
          })
        ).pipe(Layer.provideMerge(AccessControl.layer))
      ),
      Layer.provideMerge(auth)
    );
  })
).pipe(
  Layer.provideMerge(cryptoLayer),
  Layer.provideMerge(ServerConfig.layer),
  Layer.provideMerge(BunServices.layer)
);

const serve = Effect.gen(function* serveBoard() {
  const config = yield* ServerConfig;
  const app = yield* composeApp(config);

  if (config.dev) {
    const demo = yield* seedDemo(config.publicUrl);

    yield* Console.log(
      [
        "mighty-board dev mode (local only)",
        `  url:      ${config.publicUrl}`,
        `  person:   ${demo.email} / ${demo.password}`,
        `  token:    ${demo.token}`,
        `  try:      curl -s ${config.publicUrl}/api/v1/me -X POST -H 'content-type: application/json' -H 'authorization: Bearer ${demo.token}' -d '{}'`,
      ].join("\n")
    );
  }

  const handler = webHandler(app);

  yield* Console.log(
    `mighty-board listening on http://${config.host}:${String(config.port)}`
  );

  return yield* Layer.launch(
    HttpServer.serve(handler).pipe(
      Layer.provide(
        BunHttpServer.layer({ hostname: config.host, port: config.port })
      )
    )
  );
});

BunRuntime.runMain(serve.pipe(Effect.scoped, Effect.provide(infrastructure)));
