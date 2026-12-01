import { Schema } from "effect";

import { ProviderNameSchema } from "./provider-name.ts";

export class UnsupportedEvent extends Schema.TaggedError<
  UnsupportedEvent,
  { readonly brand: unique symbol }
>()("UnsupportedEvent", {
  detail: Schema.String,
  provider: ProviderNameSchema,
}) {
  override get message() {
    return `The ${this.provider} event is not synced (${this.detail}). The board mirrors only messages, edits, deletes and reactions. Fix: acknowledge it with a 200 and ignore it, or subscribe the app to supported event types only.`;
  }
}
