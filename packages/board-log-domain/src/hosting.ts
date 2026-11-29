import * as Domain from "@alchemy.run/domain";
import * as Layer from "effect/Layer";

import { BoardLogModel } from "./model.ts";

export const domainInMemory = () =>
  BoardLogModel.layer(Layer.empty).pipe(Layer.provide(Domain.InMemory));
