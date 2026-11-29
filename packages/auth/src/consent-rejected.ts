import { Schema } from "effect";

export class ConsentRejected extends Schema.TaggedError<
  ConsentRejected,
  { readonly brand: unique symbol }
>()("ConsentRejected", { message: Schema.String }) {}
