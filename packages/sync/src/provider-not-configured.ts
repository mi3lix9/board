import { Schema } from "effect";

import { ProviderNameSchema } from "./provider-name.ts";

export class ProviderNotConfigured extends Schema.TaggedError<
  ProviderNotConfigured,
  { readonly brand: unique symbol }
>()("ProviderNotConfigured", {
  cause: Schema.optional(Schema.Defect()),
  provider: ProviderNameSchema,
  variable: Schema.String,
}) {
  override get message() {
    return `The ${this.provider} integration is not configured. The variable ${this.variable} is not set. Fix: set \`${this.variable}\` in the server environment and restart.`;
  }
}
