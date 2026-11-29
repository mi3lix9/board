#!/usr/bin/env bun

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Approval } from "@mighty-board/capability";
import { Effect, Layer } from "effect";

import { RemoteBoard } from "./board-command.js";
import { runCommand } from "./command.js";

const program = runCommand(process.argv.slice(2)).pipe(
  Effect.provide(
    Layer.mergeAll(BunServices.layer, RemoteBoard.layer, Approval.denyAll)
  )
);

BunRuntime.runMain(program);
