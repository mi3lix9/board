import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Layer from "effect/Layer";

import { BoardLogModel } from "./model.ts";

export const domainCloudflare = () =>
  BoardLogModel.layer(Layer.empty).pipe(
    Layer.provide(DomainCloudflare.layerDurableObjects())
  );
