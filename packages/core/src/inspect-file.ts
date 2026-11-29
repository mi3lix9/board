import { implement } from "@mighty-board/capability/implement";

import { inspectFileContract } from "./contracts.js";
import { flagCapabilities } from "./flag-capabilities.js";
import { runInspectMachine } from "./inspect-machine.js";

export const inspectFile = implement(inspectFileContract, ({ path }) =>
  runInspectMachine(path)
);

export const capabilities = [inspectFile, ...flagCapabilities] as const;
