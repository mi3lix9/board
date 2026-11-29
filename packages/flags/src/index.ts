export { defineFlag, Flags } from "@mighty-board/core/flags";

export type { Flag, FlagContext } from "@mighty-board/core/flags";

export {
  flagCapabilities,
  getFlag,
  listFlags,
} from "@mighty-board/core/flag-capabilities";

export {
  evaluateFlag,
  FlagRule,
  Percentage,
  subjectBucket,
} from "./evaluate.js";

export type { Rule } from "./evaluate.js";

export { checkFlagExpiry, ExpiredFlags } from "./expiry.js";
