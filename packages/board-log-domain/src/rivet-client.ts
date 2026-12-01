import * as DomainRivet from "@alchemy.run/domain/Rivet";
import { PoolHost } from "@alchemy.run/rivet/Host";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Effect, Layer } from "effect";

import { BoardLogModel } from "./model.ts";

export const RIVET_OBJECT_NAME = "BoardLog";

export type RivetClientEnvironment = Readonly<
  Record<string, string | undefined>
>;

const poolIsDeployTimeOnly = Layer.succeed(PoolHost, {
  deployCrate: () => Effect.die(poolRefusal),
  deployExternal: () => Effect.die(poolRefusal),
});

const poolRefusal =
  "A gateway reached the Rivet pool declaration. The pool is deployed by whoever hosts the Rivet engine, not by the gateway. Fix: deploy the pool with your own Alchemy stack and start the gateway with `BOARD_LOG=rivet`.";

const gatewayContext = (environment: RivetClientEnvironment) =>
  Layer.succeed(RuntimeContext, {
    Type: "Docker.Service",
    env: {},
    // SAFETY: Rivet reads back strings it bound as environment values, and the stack binds only strings.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the key's value type is chosen by the caller of `get`
    get: (key: string) => Effect.succeed(environment[key] as never),
    id: "BoardGateway",
    set: (key: string) => Effect.succeed(key),
  });

export const domainRivetClient = (environment: RivetClientEnvironment) => {
  const model = BoardLogModel.layer(Layer.empty).pipe(
    Layer.provide(
      DomainRivet.layerDurableObjects({
        handler: "BoardLogRivet",
        main: "rivet-client",
        name: RIVET_OBJECT_NAME,
        pool: poolIsDeployTimeOnly,
      })
    )
  );

  const provided = Layer.provide(model, gatewayContext(environment));

  // SAFETY: at runtime the class phase never runs, so the Rivet provider collection the Layer names in its type is never consulted.
  // @effect-diagnostics-next-line unsafeEffectTypeAssertion:off -- at runtime the class phase never runs, so the provider collection is never consulted
  return provided as Layer.Layer<Layer.Success<typeof model>>; // oxlint-disable-line typescript/no-unsafe-type-assertion -- erases the provider requirement the runtime never uses
};
