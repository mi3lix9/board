import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as Schema from "effect/Schema";

export const SWARM_FIX = "docker swarm init";

export class SwarmInactive extends Schema.TaggedError<
  SwarmInactive,
  { readonly brand: unique symbol }
>()("SwarmInactive", { message: Schema.String, state: Schema.String }) {}

export const swarmInactiveMessage = (state: string) =>
  `The Docker engine is not in swarm mode (it reported "${state}"). The board's services run as swarm services. Fix: \`${SWARM_FIX}\`.`;

export const assertSwarmActive = (reported: string) => {
  const state = reported.trim() === "" ? "unknown" : reported.trim();

  return state === "active"
    ? Effect.void
    : Effect.fail(
        new SwarmInactive({ message: swarmInactiveMessage(state), state })
      );
};

export const requireSwarm = Effect.gen(function* requireSwarm() {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const reported = yield* spawner
    .string(
      ChildProcess.make("docker", [
        "info",
        "--format",
        "{{.Swarm.LocalNodeState}}",
      ])
    )
    .pipe(Effect.orElseSucceed(() => "unreachable"));

  yield* assertSwarmActive(reported);
});

if (import.meta.main) {
  BunRuntime.runMain(
    requireSwarm.pipe(
      Effect.catchTag("SwarmInactive", (inactive) =>
        Console.error(inactive.message).pipe(
          Effect.andThen(Effect.sync(() => process.exit(1)))
        )
      ),
      Effect.provide(BunServices.layer)
    )
  );
}
