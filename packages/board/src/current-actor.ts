import { Context } from "effect";

import type { Actor } from "./schema.ts";

export class CurrentActor extends Context.Service<CurrentActor, Actor>()(
  "@mighty-board/board/CurrentActor"
) {}
