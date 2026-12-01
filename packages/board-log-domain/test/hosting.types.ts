import * as RivetDocker from "@alchemy.run/rivet/Docker";

import { domainCloudflare } from "../src/cloudflare.ts";
import { domainRivet } from "../src/rivet.ts";

export const rivetLayer = domainRivet({
  handler: "BoardLogRivet",
  main: import.meta.url,
  pool: RivetDocker.SwarmPool("Default", { replicas: 1 }),
});

export const cloudflareLayer = domainCloudflare();
