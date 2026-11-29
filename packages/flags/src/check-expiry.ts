import { BunRuntime } from "@effect/platform-bun";
import { eventFlags } from "@mighty-board/core/flags";

import { checkFlagExpiry } from "./expiry.ts";

BunRuntime.runMain(checkFlagExpiry(eventFlags));
