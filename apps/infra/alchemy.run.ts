import * as Cloudflare from "@alchemy.run/cloudflare";
import { turboCache } from "@mighty-board/turbo-cache";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

import { ratstackState } from "./src/state-store.js";

export default Alchemy.Stack(
  "RatStack",
  { providers: Cloudflare.providers(), state: ratstackState() },
  Effect.asVoid(turboCache)
);
