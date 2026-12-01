import { Command } from "effect/cli";

import { boardCommand } from "./board-command.js";

const VERSION = "0.1.0";

export const rootCommand = Command.make("mighty-board").pipe(
  Command.withDescription("Self-hosted agent board CLI"),
  Command.withSubcommands([boardCommand])
);

export const runCommand = Command.runWith(rootCommand, { version: VERSION });
