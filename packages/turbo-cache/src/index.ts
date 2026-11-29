import { turboCache as cartridge } from "alchemy-turbo-cache";

export const turboCache = cartridge({
  main: import.meta.url,
  readers: ["mighty-board"],
  resourceNamePrefix: "TurboCache",
  retainStages: ["prod"],
  retentionDays: 7,
  teams: ["mighty-board"],
});

export default turboCache;
