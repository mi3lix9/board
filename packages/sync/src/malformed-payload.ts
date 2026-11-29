import { Schema } from "effect";

import { ProviderNameSchema } from "./provider-name.ts";

export class MalformedPayload extends Schema.TaggedError<
  MalformedPayload,
  { readonly brand: unique symbol }
>()("MalformedPayload", {
  cause: Schema.optional(Schema.Defect()),
  detail: Schema.String,
  provider: ProviderNameSchema,
}) {
  override get message() {
    return `The ${this.provider} webhook body could not be read (${this.detail}). It is not the documented payload shape. Fix: point the platform webhook at \`/api/v1/integrations/${this.provider}/webhook\` and resend.`;
  }
}
