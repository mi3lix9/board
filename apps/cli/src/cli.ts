#!/usr/bin/env bun

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Approval } from "@mighty-board/capability";
import { FileInspector } from "@mighty-board/core";
import { FlagActor } from "@mighty-board/core/flag-control";
import { eventFlags, Flags } from "@mighty-board/core/flags";
import { Console, Effect, Layer } from "effect";

import { RemoteBoard } from "./board-command.js";
import { runCommand } from "./command.js";

const program = runCommand(process.argv.slice(2)).pipe(
  Effect.provideService(FlagActor, "local-cli"),
  // oxlint-disable-next-line promise/prefer-await-to-callbacks -- Oxlint mistakes this Effect handler for an async Promise callback.
  Effect.catchTag("FileStatsError", (error) =>
    Console.error(error.message).pipe(Effect.andThen(Effect.fail(error)))
  ),
  Effect.provide(
    Layer.mergeAll(
      Layer.provideMerge(FileInspector.layer, BunServices.layer),
      Flags.defaults(eventFlags),
      RemoteBoard.layer,
      Approval.denyAll
    )
  )
);

BunRuntime.runMain(program);
