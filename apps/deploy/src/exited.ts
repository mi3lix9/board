import { Runtime, Schema } from "effect";

export class Exited extends Schema.TaggedError<
  Exited,
  { readonly brand: unique symbol }
>()("Exited", {
  code: Schema.Int,
}) {
  override readonly [Runtime.errorExitCode] = this.code;

  override readonly [Runtime.errorReported] = false;
}
