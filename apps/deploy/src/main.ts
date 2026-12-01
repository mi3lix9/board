#!/usr/bin/env bun

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Effect, Layer } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { runCommand } from "./commands.js";
import { Shell } from "./shell.js";
import { State } from "./state.js";

const base = Layer.mergeAll(BunServices.layer, SecureRandom.layerWebCrypto);

const services = Layer.mergeAll(Shell.layer, State.layer).pipe(
  Layer.provideMerge(base)
);

BunRuntime.runMain(
  runCommand(process.argv.slice(2)).pipe(Effect.provide(services))
);
