import { Schema } from "effect";

export class TokenNotFound extends Schema.TaggedError<
  TokenNotFound,
  { readonly brand: unique symbol }
>()("TokenNotFound", { message: Schema.String, tokenId: Schema.String }) {}
