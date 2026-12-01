import { Schema } from "effect";

import { ExternalRef } from "./external-ref.ts";

export class OutboundMessage extends Schema.Class<
  OutboundMessage,
  { readonly brand: unique symbol }
>("OutboundMessage")({
  author: Schema.String,
  replyTo: Schema.optional(ExternalRef),
  target: ExternalRef,
  text: Schema.String,
}) {}

export const attributed = (message: OutboundMessage): string =>
  `**${message.author}**\n\n${message.text}`;
