import { Schema } from "effect";

export class AttachmentStoreError extends Schema.TaggedError<
  AttachmentStoreError,
  { readonly brand: unique symbol }
>()("AttachmentStoreError", {
  message: Schema.String,
  operation: Schema.Literals(["put", "get", "head"]),
}) {}
