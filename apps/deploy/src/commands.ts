import { Console, Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import { Exited } from "./exited.js";
import { PartialAnswersSchema } from "./model.js";
import { Failure, toExitCode, toJsonLine, toLines } from "./result.js";
import type { Outcome } from "./result.js";
import * as workflows from "./workflows.js";

const json = Flag.Boolean("json").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Print one JSON line instead of readable text")
);

const emit = (command: string, asJson: boolean, outcome: Outcome) =>
  Console.log(
    asJson ? toJsonLine(command, outcome) : toLines(outcome).join("\n")
  ).pipe(
    Effect.andThen(
      toExitCode(outcome) === 0
        ? Effect.void
        : Effect.fail(new Exited({ code: toExitCode(outcome) }))
    )
  );

const present = <R>(
  command: string,
  asJson: boolean,
  outcome: Effect.Effect<Outcome, never, R>
) => outcome.pipe(Effect.flatMap((result) => emit(command, asJson, result)));

const setupCommand = Command.make(
  "setup",
  {
    admin: Flag.String("admin").pipe(Flag.optional),
    domain: Flag.String("domain").pipe(Flag.optional),
    google: Flag.Boolean("google").pipe(Flag.optional),
    googleDomain: Flag.String("google-domain").pipe(Flag.optional),
    json,
    reach: Flag.String("reach").pipe(Flag.optional),
  },
  (flags) =>
    present(
      "setup",
      flags.json,
      workflows.guard(
        Schema.decodeUnknownEffect(PartialAnswersSchema)({
          admin: Option.getOrUndefined(flags.admin),
          domain: Option.getOrUndefined(flags.domain),
          google: Option.getOrUndefined(flags.google),
          googleDomain: Option.getOrUndefined(flags.googleDomain),
          reach: Option.getOrUndefined(flags.reach),
        }).pipe(
          Effect.mapError(
            (cause) =>
              new Failure({
                cause,
                fix: "`./board setup --help`",
                message: `A setup flag has an invalid value. ${cause.message}.`,
              })
          ),
          Effect.flatMap((answers) =>
            workflows.setup({ answers, json: flags.json })
          )
        )
      )
    )
).pipe(Command.withDescription("Configure and start the board"));

const secretSetCommand = Command.make(
  "set",
  { json, name: Argument.String("name") },
  ({ json: asJson, name }) =>
    present("secret set", asJson, workflows.secretSet(name))
).pipe(
  Command.withDescription("Store a secret read from a hidden prompt or stdin")
);

const secretListCommand = Command.make("list", { json }, ({ json: asJson }) =>
  present("secret list", asJson, workflows.secretList)
).pipe(
  Command.withDescription("List the known secrets and whether each is set")
);

const secretCommand = Command.make("secret").pipe(
  Command.withDescription("Manage secrets"),
  Command.withSubcommands([secretSetCommand, secretListCommand])
);

const doctorCommand = Command.make("doctor", { json }, ({ json: asJson }) =>
  present("doctor", asJson, workflows.doctor)
).pipe(Command.withDescription("Check Docker, ports, DNS and secrets"));

const statusCommand = Command.make("status", { json }, ({ json: asJson }) =>
  present("status", asJson, workflows.status)
).pipe(Command.withDescription("Show services and URLs"));

const updateCommand = Command.make("update", { json }, ({ json: asJson }) =>
  present("update", asJson, workflows.update)
).pipe(Command.withDescription("Pull, rebuild and restart the board"));

const backupCommand = Command.make(
  "backup",
  {
    json,
    nightly: Flag.Boolean("nightly").pipe(Flag.optional),
  },
  ({ json: asJson, nightly }) =>
    present("backup", asJson, workflows.backup(nightly))
).pipe(Command.withDescription("Dump the database, or toggle nightly backups"));

export const rootCommand = Command.make("board").pipe(
  Command.withDescription("Install and operate a self-hosted mighty-board"),
  Command.withSubcommands([
    setupCommand,
    secretCommand,
    doctorCommand,
    statusCommand,
    updateCommand,
    backupCommand,
  ])
);

export const runCommand = Command.runWith(rootCommand, { version: "0.1.0" });
