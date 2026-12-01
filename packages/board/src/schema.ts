import { Schema } from "effect";

export const MAX_TEXT = 10_000;

export const MAX_NEEDS = 20;

export const IdSchema = Schema.String.check(Schema.isMinLength(1));

export type Id = typeof IdSchema.Type;

export const channelPattern =
  /^[a-z0-9][a-z0-9_-]*(?:\/[a-z0-9][a-z0-9_-]*)*$/u;

export const ChannelPathSchema = Schema.String.check(
  Schema.isPattern(channelPattern),
  Schema.isMaxLength(2048)
);

export type ChannelPath = typeof ChannelPathSchema.Type;

export const labelKeyPattern = /^[a-z0-9][a-z0-9_.-]*$/u;

export const reservedPrefix = "board.";

export const taskLabel = "board.task";

export const ActorSchema = Schema.Struct({
  principal: Schema.String.check(Schema.isMinLength(1)),
  profile: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
});

export type Actor = typeof ActorSchema.Type;

export const actorId = (actor: Actor): string =>
  actor.profile === undefined
    ? actor.principal
    : `${actor.principal}+${actor.profile}`;

export const displayActor = (actor: Actor): string =>
  actor.profile === undefined
    ? actor.principal
    : `${actor.profile} via ${actor.principal}`;

export const systemActor: Actor = { principal: "system" };

export const SurfaceSchema = Schema.Literals([
  "ui",
  "mcp",
  "api",
  "cli",
  "sync",
]);

export type Surface = typeof SurfaceSchema.Type;

export const PermissionSchema = Schema.Literals([
  "read",
  "post",
  "react",
  "label",
  "manage",
]);

export type Permission = typeof PermissionSchema.Type;

export const TaskStateNameSchema = Schema.Literals([
  "waiting",
  "ready",
  "claimed",
  "blocked",
  "completed",
  "failed",
  "canceled",
]);

export type TaskStateName = typeof TaskStateNameSchema.Type;

export const Labels = Schema.Record(Schema.String, Schema.String);

const base = {
  at: Schema.Finite,
  by: ActorSchema,
  id: IdSchema,
  seq: Schema.BigInt,
};

const task = { message: IdSchema };

const epoch = { ...task, epoch: Schema.Int };

export const ChannelCreatedEvent = Schema.Struct({
  ...base,
  path: ChannelPathSchema,
  type: Schema.Literal("channel.created"),
});

export const MessagePostedEvent = Schema.Struct({
  ...base,
  attachments: Schema.Array(Schema.String),
  channel: ChannelPathSchema,
  labels: Labels,
  message: IdSchema,
  origin: Schema.String,
  re: Schema.NullOr(IdSchema),
  replyTo: Schema.NullOr(IdSchema),
  text: Schema.String,
  type: Schema.Literal("message.posted"),
});

export const MessageEditedEvent = Schema.Struct({
  ...base,
  ...task,
  text: Schema.String,
  type: Schema.Literal("message.edited"),
});

export const MessageDeletedEvent = Schema.Struct({
  ...base,
  ...task,
  type: Schema.Literal("message.deleted"),
});

export const ReactionAddedEvent = Schema.Struct({
  ...base,
  ...task,
  emoji: Schema.String,
  type: Schema.Literal("reaction.added"),
});

export const ReactionRemovedEvent = Schema.Struct({
  ...base,
  ...task,
  emoji: Schema.String,
  type: Schema.Literal("reaction.removed"),
});

export const LabelSetEvent = Schema.Struct({
  ...base,
  ...task,
  key: Schema.String,
  type: Schema.Literal("label.set"),
  value: Schema.String,
});

export const LabelUnsetEvent = Schema.Struct({
  ...base,
  ...task,
  key: Schema.String,
  type: Schema.Literal("label.unset"),
});

export const ActorSeenEvent = Schema.Struct({
  ...base,
  surface: SurfaceSchema,
  type: Schema.Literal("actor.seen"),
});

export const TaskCreatedEvent = Schema.Struct({
  ...base,
  ...task,
  for: Schema.NullOr(Schema.String),
  needs: Schema.Array(IdSchema),
  type: Schema.Literal("task.created"),
});

export const TaskAssignedEvent = Schema.Struct({
  ...base,
  ...task,
  for: Schema.NullOr(Schema.String),
  type: Schema.Literal("task.assigned"),
});

export const TaskNeedsChangedEvent = Schema.Struct({
  ...base,
  ...task,
  needs: Schema.Array(IdSchema),
  type: Schema.Literal("task.needs_changed"),
});

export const TaskReadyEvent = Schema.Struct({
  ...base,
  ...task,
  type: Schema.Literal("task.ready"),
});

export const TaskClaimedEvent = Schema.Struct({
  ...base,
  ...epoch,
  tokenHash: Schema.String,
  type: Schema.Literal("task.claimed"),
  until: Schema.Finite,
});

export const TaskRenewedEvent = Schema.Struct({
  ...base,
  ...epoch,
  type: Schema.Literal("task.renewed"),
  until: Schema.Finite,
});

export const TaskReleasedEvent = Schema.Struct({
  ...base,
  ...epoch,
  type: Schema.Literal("task.released"),
});

export const TaskExpiredEvent = Schema.Struct({
  ...base,
  ...epoch,
  type: Schema.Literal("task.expired"),
});

export const TaskCompletedEvent = Schema.Struct({
  ...base,
  ...epoch,
  result: Schema.NullOr(Schema.String),
  type: Schema.Literal("task.completed"),
});

export const TaskFailedEvent = Schema.Struct({
  ...base,
  ...epoch,
  reason: Schema.String,
  type: Schema.Literal("task.failed"),
});

export const TaskBlockedEvent = Schema.Struct({
  ...base,
  ...task,
  kind: Schema.NullOr(Schema.String),
  reason: Schema.String,
  type: Schema.Literal("task.blocked"),
});

export const TaskUnblockedEvent = Schema.Struct({
  ...base,
  ...task,
  type: Schema.Literal("task.unblocked"),
});

export const TaskCanceledEvent = Schema.Struct({
  ...base,
  ...task,
  reason: Schema.String,
  type: Schema.Literal("task.canceled"),
});

export const TaskReopenedEvent = Schema.Struct({
  ...base,
  ...task,
  type: Schema.Literal("task.reopened"),
});

export const IntegrationLinkedEvent = Schema.Struct({
  ...base,
  channel: ChannelPathSchema,
  external: Schema.String,
  provider: Schema.String,
  type: Schema.Literal("integration.linked"),
});

export const IntegrationUnlinkedEvent = Schema.Struct({
  ...base,
  external: Schema.String,
  provider: Schema.String,
  type: Schema.Literal("integration.unlinked"),
});

export const MessageSyncedEvent = Schema.Struct({
  ...base,
  ...task,
  external: Schema.String,
  provider: Schema.String,
  type: Schema.Literal("message.synced"),
});

export const WebhookFilterSchema = Schema.Struct({
  channel: Schema.optionalKey(Schema.String),
  labels: Schema.optionalKey(Labels),
  types: Schema.optionalKey(Schema.Array(Schema.String)),
});

export type WebhookFilter = typeof WebhookFilterSchema.Type;

export const WebhookCreatedEvent = Schema.Struct({
  ...base,
  filter: WebhookFilterSchema,
  secret: Schema.String,
  type: Schema.Literal("webhook.created"),
  url: Schema.String,
  webhook: IdSchema,
});

export const WebhookDeletedEvent = Schema.Struct({
  ...base,
  type: Schema.Literal("webhook.deleted"),
  webhook: IdSchema,
});

export const ATTACHMENT_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/u;

export const AttachmentIdSchema = Schema.String.check(
  Schema.isPattern(ATTACHMENT_ID_PATTERN)
);

export const AttachmentUploadedEvent = Schema.Struct({
  ...base,
  attachment: AttachmentIdSchema,
  name: Schema.String,
  size: Schema.Int,
  type: Schema.Literal("attachment.uploaded"),
  mediaType: Schema.String,
});

export const ConsumerAdvancedEvent = Schema.Struct({
  ...base,
  consumer: Schema.String,
  type: Schema.Literal("consumer.advanced"),
  upTo: Schema.String.check(Schema.isPattern(/^[0-9]{1,30}$/u)),
});

export const InboundReceivedEvent = Schema.Struct({
  ...base,
  dedupeId: Schema.String,
  key: Schema.String,
  payload: Schema.String,
  type: Schema.Literal("inbound.received"),
});

export const BoardEventSchema = Schema.Union([
  ChannelCreatedEvent,
  MessagePostedEvent,
  MessageEditedEvent,
  MessageDeletedEvent,
  ReactionAddedEvent,
  ReactionRemovedEvent,
  LabelSetEvent,
  LabelUnsetEvent,
  ActorSeenEvent,
  TaskCreatedEvent,
  TaskAssignedEvent,
  TaskNeedsChangedEvent,
  TaskReadyEvent,
  TaskClaimedEvent,
  TaskRenewedEvent,
  TaskReleasedEvent,
  TaskExpiredEvent,
  TaskCompletedEvent,
  TaskFailedEvent,
  TaskBlockedEvent,
  TaskUnblockedEvent,
  TaskCanceledEvent,
  TaskReopenedEvent,
  IntegrationLinkedEvent,
  IntegrationUnlinkedEvent,
  MessageSyncedEvent,
  WebhookCreatedEvent,
  WebhookDeletedEvent,
  ConsumerAdvancedEvent,
  AttachmentUploadedEvent,
  InboundReceivedEvent,
]);

export type BoardEvent = typeof BoardEventSchema.Type;

export type EventType = BoardEvent["type"];

export type DraftEvent = BoardEvent extends infer E
  ? E extends BoardEvent
    ? Omit<E, "seq">
    : never
  : never;

export type EventPayload<T extends EventType> = Omit<
  Extract<BoardEvent, { readonly type: T }>,
  "at" | "by" | "id" | "seq" | "type"
>;
