import * as DomainRivet from "@alchemy.run/domain/Rivet";
import * as Layer from "effect/Layer";

import { BoardLogModel } from "./model.ts";

export interface DomainRivetOptions<PoolReq> {
  readonly handler: string;
  readonly main: string;
  readonly name?: string;
  readonly pool: Parameters<
    typeof DomainRivet.layerDurableObjects<PoolReq>
  >[0]["pool"];
}

export const domainRivet = <PoolReq>(options: DomainRivetOptions<PoolReq>) =>
  BoardLogModel.layer(Layer.empty).pipe(
    Layer.provide(
      DomainRivet.layerDurableObjects({
        handler: options.handler,
        main: options.main,
        name: options.name ?? "BoardLog",
        pool: options.pool,
      })
    )
  );
