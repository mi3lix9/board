import { Schema } from "effect";

export class BoardApiError extends Schema.TaggedError<
  BoardApiError,
  { readonly brand: unique symbol }
>()("BoardApiError", {
  code: Schema.String,
  message: Schema.String,
  status: Schema.Int,
}) {}

export const ErrorEnvelope = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.Struct({ code: Schema.String, message: Schema.String }),
  })
);
