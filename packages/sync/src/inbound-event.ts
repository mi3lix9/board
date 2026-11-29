import { Schema } from "effect";

import { Author } from "./author.ts";
import { ExternalRef } from "./external-ref.ts";
import { ProviderKey, ProviderNameSchema } from "./provider-name.ts";

export const EventKindSchema = Schema.Literals([
  "message",
  "edit",
  "delete",
  "reaction",
]);

export type EventKind = typeof EventKindSchema.Type;

export class InboundEvent extends Schema.Class<
  InboundEvent,
  { readonly brand: unique symbol }
>("InboundEvent")({
  author: Author,
  channel: Schema.String,
  dedupeId: Schema.String,
  emoji: Schema.optional(Schema.String),
  key: ProviderKey,
  kind: EventKindSchema,
  messageId: Schema.String,
  occurredAt: Schema.Finite,
  provider: ProviderNameSchema,
  reactionRemoved: Schema.optional(Schema.Boolean),
  replyToExternal: Schema.optional(ExternalRef),
  text: Schema.String,
  thread: Schema.optional(Schema.String),
}) {}

export const eventRef = (event: InboundEvent): ExternalRef =>
  new ExternalRef({
    channel: event.channel,
    key: event.key,
    message: event.messageId,
    provider: event.provider,
    thread: event.thread ?? event.messageId,
  });
