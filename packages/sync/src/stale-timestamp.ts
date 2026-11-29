import { Schema } from "effect";

import { ProviderNameSchema } from "./provider-name.ts";

export class StaleTimestamp extends Schema.TaggedError<
  StaleTimestamp,
  { readonly brand: unique symbol }
>()("StaleTimestamp", {
  ageSeconds: Schema.Finite,
  maxAgeSeconds: Schema.Finite,
  provider: ProviderNameSchema,
}) {
  override get message() {
    return `The ${this.provider} webhook is ${this.ageSeconds}s old, beyond the ${this.maxAgeSeconds}s tolerance. Old requests could be replays. Fix: check the host clock with \`timedatectl\` and ask the platform to resend the event.`;
  }
}
