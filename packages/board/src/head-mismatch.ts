import { Schema } from "effect";

export class HeadMismatch extends Schema.TaggedError<
  HeadMismatch,
  { readonly brand: unique symbol }
>()("head_mismatch", { actual: Schema.BigInt, expected: Schema.BigInt }) {}
