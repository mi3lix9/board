import { Schema } from "effect";

export class Author extends Schema.Class<
  Author,
  { readonly brand: unique symbol }
>("Author")({
  id: Schema.String,
  isBot: Schema.Boolean,
  name: Schema.String,
}) {}
