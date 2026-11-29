import { Schema } from "effect";

import { ProviderNameSchema } from "./provider-name.ts";

export class DeliveryFailed extends Schema.TaggedError<
  DeliveryFailed,
  { readonly brand: unique symbol }
>()("DeliveryFailed", {
  cause: Schema.optional(Schema.Defect()),
  platformError: Schema.String,
  provider: ProviderNameSchema,
  status: Schema.Finite,
}) {
  override get message() {
    return `Delivery to ${this.provider} failed with status ${this.status}: ${this.platformError}. The platform rejected or could not receive the message. Fix: check the \`${this.provider.toUpperCase()}_*\` token scopes and that the target channel or thread still exists.`;
  }
}
