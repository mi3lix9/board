import { Effect, Schema } from "effect";

import { Failure } from "./result.js";
import { Shell } from "./shell.js";
import type { Captured } from "./shell.js";
import { State } from "./state.js";

const PublisherSchema = Schema.Struct({ PublishedPort: Schema.Int });

const ServiceRowSchema = Schema.Struct({
  Health: Schema.optional(Schema.String),
  Publishers: Schema.optional(Schema.NullOr(Schema.Array(PublisherSchema))),
  Service: Schema.String,
  State: Schema.String,
});

export interface ServiceStatus {
  readonly name: string;
  readonly state: string;
  readonly health: string;
  readonly ports: readonly number[];
}

const decodeRow = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ServiceRowSchema)
);

const decodeRows = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(ServiceRowSchema))
);

const toStatus = (row: typeof ServiceRowSchema.Type): ServiceStatus => ({
  health: row.Health ?? "",
  name: row.Service,
  ports: (row.Publishers ?? []).map((publisher) => publisher.PublishedPort),
  state: row.State,
});

export const parseServices = (output: string) =>
  Effect.forEach(
    output.split("\n").filter((line) => line.trim() !== ""),
    (line) =>
      line.trimStart().startsWith("[")
        ? decodeRows(line).pipe(Effect.map((rows) => rows.map(toStatus)))
        : decodeRow(line).pipe(Effect.map((row) => [toStatus(row)]))
  ).pipe(
    Effect.map((groups) => groups.flat()),
    Effect.mapError(
      (cause) =>
        new Failure({
          cause,
          fix: "`docker compose ps`",
          message: `Could not read the compose service list. ${cause.message}.`,
        })
    )
  );

const LOGS_FIX = "`docker compose logs server`";

export const compose = Effect.fn("compose")(function* compose(
  args: readonly string[],
  what: string,
  fix?: string
): Effect.fn.Return<Captured, Failure, Shell | State> {
  const shell = yield* Shell;
  const state = yield* State;

  return yield* shell.succeed("docker", ["compose", ...args], {
    cwd: state.root,
    fix: fix ?? LOGS_FIX,
    what,
  });
});

export const services = Effect.gen(function* listServices() {
  const captured = yield* compose(
    ["ps", "--all", "--format", "json"],
    "Listing compose services",
    "`docker compose ps`"
  );

  return yield* parseServices(captured.stdout);
});

export const assertServerHealthy = Effect.gen(function* checkServer() {
  const found = yield* services;
  const server = found.find((service) => service.name === "server");

  if (server?.state === "running" && server.health === "healthy") {
    return found;
  }

  return yield* new Failure({
    fix: LOGS_FIX,
    message: `The server is ${server === undefined ? "not created" : `${server.state} (${server.health === "" ? "no healthcheck" : server.health})`}. It must be healthy before the board is usable.`,
  });
});

export const removeInactive = (
  inactive: readonly { readonly profile: string; readonly service: string }[]
) =>
  inactive.length === 0
    ? Effect.void
    : compose(
        [
          ...inactive.flatMap(({ profile }) => ["--profile", profile]),
          "rm",
          "-sf",
          ...inactive.map(({ service }) => service),
        ],
        "Removing services the chosen reach no longer uses",
        "`docker compose ps`"
      ).pipe(Effect.asVoid);

export const bringUp = (build: boolean) =>
  compose(
    [
      "up",
      "-d",
      ...(build ? ["--build"] : []),
      "--wait",
      "--wait-timeout",
      "300",
    ],
    "docker compose up"
  ).pipe(Effect.andThen(assertServerHealthy));
