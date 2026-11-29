import { Schema } from "effect";

export class AuthStartupError extends Schema.TaggedError<
  AuthStartupError,
  { readonly brand: unique symbol }
>()("AuthStartupError", { message: Schema.String }) {}
