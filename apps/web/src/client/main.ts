import { Router } from "@effect/ui";
import { BrowserHost, BrowserRouter } from "@effect/ui/html";
import { Clock, Effect, Layer, Option, Schema } from "effect";

import { AppRoute } from "../routes.ts";
import { App } from "./app/app.ts";
import { ThemeSchema } from "./app/model.ts";
import type { Theme } from "./app/model.ts";
import { BoardModeSchema } from "./board-client.ts";
import type { BoardMode } from "./board-client.ts";
import { demoClientLayer } from "./demo/demo-board.ts";
import { probeServer, remoteClientLayer } from "./remote/remote-board.ts";

import "../styles/tailwind.css";

const decodeTheme = Schema.decodeUnknownOption(ThemeSchema);

const savedTheme = Effect.sync(() => {
  try {
    return decodeTheme(localStorage.getItem("mighty-board.theme")).pipe(
      Option.getOrElse((): Theme => "system")
    );
  } catch {
    return "system" as const;
  }
});

const requestedMode = Schema.decodeUnknownOption(BoardModeSchema)(
  import.meta.env.VITE_BOARD_MODE
);

const chooseMode: Effect.Effect<BoardMode> = Option.match(requestedMode, {
  onNone: () =>
    probeServer.pipe(
      Effect.map((answered): BoardMode => (answered ? "remote" : "demo"))
    ),
  onSome: Effect.succeed,
});

const program = Effect.gen(function* start() {
  const mode = yield* chooseMode;
  const theme = yield* savedTheme;
  const root = document.querySelector<HTMLElement>("#app");

  if (root === null) {
    return yield* Effect.die(
      new Error(
        'Missing #app in index.html. Fix: keep `<div id="app">` in `apps/web/index.html`.'
      )
    );
  }

  if (theme !== "system") {
    document.documentElement.dataset.theme = theme;
  }

  root.dataset.mode = mode;

  const props = Effect.gen(function* props() {
    const route = yield* Router.currentRoute(AppRoute);
    const now = yield* Clock.currentTimeMillis;

    return { mode, now, route, theme };
  });

  const client =
    mode === "demo" ? demoClientLayer({ simulate: true }) : remoteClientLayer();

  return yield* Layer.launch(
    BrowserHost.mount(App, props, root).pipe(
      Layer.provide([BrowserRouter.layer({ routes: AppRoute }), client])
    )
  );
});

Effect.runFork(program);
