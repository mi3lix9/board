import { Schema } from "effect";

import { ProviderNameSchema } from "./provider-name.ts";

export class SignatureInvalid extends Schema.TaggedError<
  SignatureInvalid,
  { readonly brand: unique symbol }
>()("SignatureInvalid", {
  cause: Schema.optional(Schema.Defect()),
  provider: ProviderNameSchema,
  reason: Schema.Literals(["missing", "mismatch", "malformed"]),
}) {
  override get message() {
    return `The ${this.provider} webhook signature is ${this.reason}. The request was not signed with the configured secret. Fix: copy the signing secret from the ${this.provider} app settings into its \`${this.provider.toUpperCase()}_*\` secret variable.`;
  }
}
