import { PersonIdSchema } from "@mighty-board/database";
import { Effect, Layer, Schema } from "effect";
import * as RpcMiddleware from "effect/rpc/RpcMiddleware";

import { CurrentPerson } from "./current-person.js";
import { PrincipalResolver } from "./principal-resolver.js";
import { Unauthenticated } from "./unauthenticated.js";

export class CurrentPersonMiddleware extends RpcMiddleware.Service<
  CurrentPersonMiddleware,
  { provides: CurrentPerson }
>()("@mighty-board/auth/CurrentPersonMiddleware", {
  error: Unauthenticated,
}) {}

export const CurrentPersonMiddlewareLayer = Layer.effect(
  CurrentPersonMiddleware,
  Effect.gen(function* makeCurrentPersonMiddleware() {
    const resolver = yield* PrincipalResolver;

    return (effect, options) =>
      resolver.resolve(new Headers({ ...options.headers })).pipe(
        Effect.flatMap((principal) =>
          Schema.decodeEffect(PersonIdSchema)(
            principal.id.slice("user:".length)
          ).pipe(
            Effect.mapError(
              () =>
                // oxlint-disable-next-line anti-slop-effect/require-cause-when-narrowing -- Only Unauthenticated crosses the auth wire; identifiers and parse details remain private.
                new Unauthenticated({
                  message: "The session has no valid person id",
                })
            )
          )
        ),
        Effect.flatMap((personId) =>
          Effect.provideService(effect, CurrentPerson, personId)
        )
      );
  })
);
