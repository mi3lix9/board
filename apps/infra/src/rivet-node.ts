import * as RivetDocker from "@alchemy.run/rivet/Docker";
import { domainRivet } from "@mighty-board/board-log-domain/rivet";
import * as Layer from "effect/Layer";

export const ControlPlane = RivetDocker.SwarmControlPlane("Rivet");

export const POOL_NAME = "mighty-board";

export const Pool = RivetDocker.SwarmPool("Default", {
  name: POOL_NAME,
  replicas: 1,
}).pipe(Layer.provide(ControlPlane));

export const BoardLogRivet = domainRivet({
  handler: "BoardLogRivet",
  main: import.meta.url,
  pool: Pool,
});
