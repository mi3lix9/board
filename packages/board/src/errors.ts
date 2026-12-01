/* oxlint-disable max-classes-per-file -- Each stable error code is its own Schema.TaggedError class; the set is one catalogue read together. */
import { Schema } from "effect";

const fields = { message: Schema.String };

export class ChannelNotFound extends Schema.TaggedError<
  ChannelNotFound,
  { readonly brand: unique symbol }
>()("channel_not_found", fields) {}

export class MessageNotFound extends Schema.TaggedError<
  MessageNotFound,
  { readonly brand: unique symbol }
>()("message_not_found", fields) {}

export class NotATask extends Schema.TaggedError<
  NotATask,
  { readonly brand: unique symbol }
>()("not_a_task", fields) {}

export class NotAThreadRoot extends Schema.TaggedError<
  NotAThreadRoot,
  { readonly brand: unique symbol }
>()("not_a_thread_root", fields) {}

export class AlreadyATask extends Schema.TaggedError<
  AlreadyATask,
  { readonly brand: unique symbol }
>()("already_a_task", fields) {}

export class TaskClaimed extends Schema.TaggedError<
  TaskClaimed,
  { readonly brand: unique symbol }
>()("task_claimed", fields) {}

export class TaskAssigned extends Schema.TaggedError<
  TaskAssigned,
  { readonly brand: unique symbol }
>()("task_assigned", fields) {}

export class TaskWaiting extends Schema.TaggedError<
  TaskWaiting,
  { readonly brand: unique symbol }
>()("task_waiting", fields) {}

export class TaskBlocked extends Schema.TaggedError<
  TaskBlocked,
  { readonly brand: unique symbol }
>()("task_blocked", fields) {}

export class TaskFinished extends Schema.TaggedError<
  TaskFinished,
  { readonly brand: unique symbol }
>()("task_finished", fields) {}

export class ClaimLost extends Schema.TaggedError<
  ClaimLost,
  { readonly brand: unique symbol }
>()("claim_lost", fields) {}

export class InvalidNeeds extends Schema.TaggedError<
  InvalidNeeds,
  { readonly brand: unique symbol }
>()("invalid_needs", fields) {}

export class InvalidFrom extends Schema.TaggedError<
  InvalidFrom,
  { readonly brand: unique symbol }
>()("invalid_from", fields) {}

export class ReservedLabel extends Schema.TaggedError<
  ReservedLabel,
  { readonly brand: unique symbol }
>()("reserved_label", fields) {}

export class Forbidden extends Schema.TaggedError<
  Forbidden,
  { readonly brand: unique symbol }
>()("forbidden", fields) {}

export class InvalidCursor extends Schema.TaggedError<
  InvalidCursor,
  { readonly brand: unique symbol }
>()("invalid_cursor", fields) {}

export class InvalidRequest extends Schema.TaggedError<
  InvalidRequest,
  { readonly brand: unique symbol }
>()("invalid_request", fields) {}

export class NothingReady extends Schema.TaggedError<
  NothingReady,
  { readonly brand: unique symbol }
>()("nothing_ready", fields) {}

export type BoardError =
  | AlreadyATask
  | ChannelNotFound
  | ClaimLost
  | Forbidden
  | InvalidCursor
  | InvalidFrom
  | InvalidNeeds
  | InvalidRequest
  | MessageNotFound
  | NotATask
  | NotAThreadRoot
  | NothingReady
  | ReservedLabel
  | TaskAssigned
  | TaskBlocked
  | TaskClaimed
  | TaskFinished
  | TaskWaiting;

export type BoardErrorCode = BoardError["_tag"];
