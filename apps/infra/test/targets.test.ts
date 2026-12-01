import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

it.effect("exposes the Cloudflare target as an Alchemy stack", () =>
  Effect.gen(function* loadTarget() {
    const cloudflare = yield* Effect.promise(
      () => import("../targets/cloudflare.ts")
    );

    expect(cloudflare.default).toBeDefined();
  })
);
