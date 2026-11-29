import { Schema } from "effect";

export class Challenge extends Schema.TaggedClass<
  Challenge,
  { readonly brand: unique symbol }
>()("Challenge", {
  body: Schema.String,
  contentType: Schema.String,
}) {}
