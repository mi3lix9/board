import { expect, it } from "@effect/vitest";
import { Effect, Exit } from "effect";

import { assertSwarmActive } from "../src/swarm-check.ts";

it.effect("accepts an engine whose swarm is active", () =>
  Effect.gen(function* activeSwarm() {
    const exit = yield* Effect.exit(assertSwarmActive("active\n"));

    expect(Exit.isSuccess(exit)).toBe(true);
  })
);

it.effect.each(["inactive", "pending", "", "unreachable"])(
  "refuses swarm state %j with a fence message naming docker swarm init",
  (state) =>
    Effect.gen(function* inactiveSwarm() {
      const failure = yield* Effect.flip(assertSwarmActive(state));

      expect(failure.message).toMatch(
        /^[^.]+\. [^.]+\. Fix: `docker swarm init`\.$/u
      );
    })
);

it.effect("exposes both targets as Alchemy stacks", () =>
  Effect.gen(function* loadTargets() {
    const docker = yield* Effect.promise(
      () => import("../targets/docker-rivet.ts")
    );

    const cloudflare = yield* Effect.promise(
      () => import("../targets/cloudflare.ts")
    );

    expect(docker.default).toBeDefined();
    expect(cloudflare.default).toBeDefined();
  })
);
