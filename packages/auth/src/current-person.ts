import type { PersonId } from "@mighty-board/database";
import { Context } from "effect";

export class CurrentPerson extends Context.Service<CurrentPerson, PersonId>()(
  "@mighty-board/auth/CurrentPerson"
) {}
