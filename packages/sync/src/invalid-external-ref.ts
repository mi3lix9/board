import { Schema } from "effect";

export class InvalidExternalRef extends Schema.TaggedError<
  InvalidExternalRef,
  { readonly brand: unique symbol }
>()("InvalidExternalRef", {
  value: Schema.String,
}) {
  override get message() {
    return `The external reference "${this.value}" is invalid. A reference reads \`<key>:<channel>[:<thread>[:<message>]]\` with a known provider key. Fix: build it with \`formatExternalRef\`.`;
  }
}
