import * as Cloudflare from "@alchemy.run/cloudflare";
import { turboCache } from "@mighty-board/turbo-cache";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

import { mightyBoardState } from "./src/state-store.js";

export default Alchemy.Stack(
  "MightyBoard",
  { providers: Cloudflare.providers(), state: mightyBoardState() },
  Effect.asVoid(turboCache)
);
