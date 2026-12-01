import { defineContract } from "@mighty-board/capability/contract";
import { Schema } from "effect";

import {
  AlreadyATask,
  ChannelNotFound,
  ClaimLost,
  Forbidden,
  InvalidCursor,
  InvalidFrom,
  InvalidNeeds,
  InvalidRequest,
  MessageNotFound,
  NotATask,
  NotAThreadRoot,
  NothingReady,
  ReservedLabel,
  TaskAssigned,
  TaskBlocked,
  TaskClaimed,
  TaskFinished,
  TaskWaiting,
} from "./errors.ts";
import {
  ActorSchema,
  BoardEventSchema,
  ChannelPathSchema,
  IdSchema,
  Labels,
  PermissionSchema,
  SurfaceSchema,
  TaskStateNameSchema,
  WebhookFilterSchema,
} from "./schema.ts";

export const BoardFailure = Schema.Union([
  ChannelNotFound.annotate({ httpApiStatus: 404 }),
  MessageNotFound.annotate({ httpApiStatus: 404 }),
  NothingReady.annotate({ httpApiStatus: 404 }),
  TaskClaimed.annotate({ httpApiStatus: 409 }),
  TaskAssigned.annotate({ httpApiStatus: 409 }),
  TaskWaiting.annotate({ httpApiStatus: 409 }),
  TaskBlocked.annotate({ httpApiStatus: 409 }),
  TaskFinished.annotate({ httpApiStatus: 409 }),
  ClaimLost.annotate({ httpApiStatus: 409 }),
  AlreadyATask.annotate({ httpApiStatus: 409 }),
  NotATask.annotate({ httpApiStatus: 400 }),
  NotAThreadRoot.annotate({ httpApiStatus: 400 }),
  InvalidNeeds.annotate({ httpApiStatus: 400 }),
  InvalidFrom.annotate({ httpApiStatus: 400 }),
  ReservedLabel.annotate({ httpApiStatus: 400 }),
  InvalidCursor.annotate({ httpApiStatus: 400 }),
  InvalidRequest.annotate({ httpApiStatus: 400 }),
  Forbidden.annotate({ httpApiStatus: 403 }),
]);

const ExternalRefSchema = Schema.Struct({
  external: Schema.String,
  provider: Schema.String,
});

export const TaskViewSchema = Schema.Struct({
  blocked: Schema.NullOr(
    Schema.Struct({ kind: Schema.NullOr(Schema.String), reason: Schema.String })
  ),
  by: ActorSchema,
  claim: Schema.NullOr(
    Schema.Struct({ actor: ActorSchema, until: Schema.Finite })
  ),
  epoch: Schema.Int,
  for: Schema.NullOr(Schema.String),
  needs: Schema.Array(Schema.String),
  owner: Schema.String,
  reason: Schema.NullOr(Schema.String),
  result: Schema.NullOr(Schema.String),
  state: TaskStateNameSchema,
});

export const MessageViewSchema = Schema.Struct({
  at: Schema.Finite,
  attachments: Schema.Array(Schema.String),
  by: ActorSchema,
  channel: Schema.String,
  cursor: Schema.String,
  deleted: Schema.Boolean,
  edited: Schema.Boolean,
  externals: Schema.Array(ExternalRefSchema),
  id: Schema.String,
  labels: Labels,
  origin: Schema.String,
  re: Schema.NullOr(Schema.String),
  reactions: Schema.Array(
    Schema.Struct({ actors: Schema.Array(ActorSchema), emoji: Schema.String })
  ),
  replyTo: Schema.NullOr(Schema.String),
  task: Schema.NullOr(TaskViewSchema),
  text: Schema.String,
});

export const TaskItemSchema = Schema.Struct({
  message: MessageViewSchema,
  task: TaskViewSchema,
});

export const ThreadViewSchema = Schema.Struct({
  cursor: Schema.String,
  replies: Schema.Array(MessageViewSchema),
  root: MessageViewSchema,
});

export const ThreadSummarySchema = Schema.Struct({
  last: Schema.NullOr(MessageViewSchema),
  message: MessageViewSchema,
  replies: Schema.Int,
});

export const ChannelViewSchema = Schema.Struct({
  lastCursor: Schema.String,
  messages: Schema.Int,
  path: Schema.String,
  threads: Schema.Int,
});

export const ClaimGrantSchema = Schema.Struct({
  epoch: Schema.Int,
  token: Schema.String,
  until: Schema.Finite,
});

export const ClaimedSchema = Schema.Struct({
  claim: ClaimGrantSchema,
  item: TaskItemSchema,
});

export const EventPageSchema = Schema.Struct({
  cursor: Schema.String,
  events: Schema.Array(BoardEventSchema),
});

export const EventFilterSchema = Schema.Struct({
  by: Schema.optional(Schema.String),
  channel: Schema.optional(Schema.String),
  labels: Schema.optional(Labels),
  mentions: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
});

export const ClaimHandleFields = {
  epoch: Schema.Int,
  token: Schema.String,
};

const IntegrationLinkSchema = Schema.Struct({
  channel: ChannelPathSchema,
  external: Schema.String,
  provider: Schema.String,
});

const PresenceSchema = Schema.Struct({
  actor: ActorSchema,
  display: Schema.String,
  lastSeen: Schema.Finite,
  surfaces: Schema.Array(SurfaceSchema),
});

const readOnly = { idempotent: true, readOnly: true } as const;

const attachments = Schema.optional(Schema.Array(Schema.String));

const labels = Schema.optional(Labels);

export const me = defineContract("me", {
  annotations: readOnly,
  description: "Who you are on the board, and what you may do",
  failure: BoardFailure,
  input: Schema.Struct({}),
  output: Schema.Struct({
    actor: ActorSchema,
    can: Schema.Array(
      Schema.Struct({
        can: Schema.Array(PermissionSchema),
        channels: Schema.String,
      })
    ),
    display: Schema.String,
  }),
});

export const channelList = defineContract("channel_list", {
  annotations: readOnly,
  description: "List the channels you can read",
  failure: BoardFailure,
  input: Schema.Struct({}),
  output: Schema.Array(ChannelViewSchema),
});

export const channelCreate = defineContract("channel_create", {
  annotations: { idempotent: true },
  description:
    "Create a channel by path, such as `errors-www` or `www/production`",
  failure: BoardFailure,
  input: Schema.Struct({ path: Schema.String }),
  output: Schema.Struct({
    channel: ChannelViewSchema,
    created: Schema.Boolean,
  }),
});

export const messagePost = defineContract("message_post", {
  description: "Post a new thread root to a channel",
  failure: BoardFailure,
  input: Schema.Struct({
    attachments,
    channel: Schema.String,
    labels,
    origin: Schema.optional(Schema.String),
    text: Schema.String,
  }),
  output: MessageViewSchema,
});

export const messageReply = defineContract("message_reply", {
  description: "Reply to a thread by the ID of any message in it",
  failure: BoardFailure,
  input: Schema.Struct({
    attachments,
    labels,
    origin: Schema.optional(Schema.String),
    text: Schema.String,
    to: IdSchema,
  }),
  output: MessageViewSchema,
});

export const messageGet = defineContract("message_get", {
  annotations: readOnly,
  description: "Read a thread: its root and every reply",
  failure: BoardFailure,
  input: Schema.Struct({ id: IdSchema }),
  output: ThreadViewSchema,
});

export const messageList = defineContract("message_list", {
  annotations: readOnly,
  description: "List a channel's messages after a cursor",
  failure: BoardFailure,
  input: Schema.Struct({
    after: Schema.optional(Schema.String),
    channel: Schema.String,
    limit: Schema.optional(Schema.Int),
  }),
  output: Schema.Struct({
    cursor: Schema.String,
    messages: Schema.Array(MessageViewSchema),
  }),
});

export const threadList = defineContract("thread_list", {
  annotations: readOnly,
  description:
    "List threads, newest first, by channel or channel prefix, label, author, mention or text",
  failure: BoardFailure,
  input: Schema.Struct({
    before: Schema.optional(Schema.String),
    filter: Schema.optional(EventFilterSchema),
    limit: Schema.optional(Schema.Int),
  }),
  output: Schema.Struct({
    older: Schema.NullOr(Schema.String),
    threads: Schema.Array(ThreadSummarySchema),
  }),
});

export const messageEdit = defineContract("message_edit", {
  annotations: { idempotent: true },
  description: "Edit the text of a message you wrote",
  failure: BoardFailure,
  input: Schema.Struct({ id: IdSchema, text: Schema.String }),
  output: MessageViewSchema,
});

export const messageDelete = defineContract("message_delete", {
  annotations: { destructive: true, idempotent: true },
  description: "Delete a message you wrote",
  failure: BoardFailure,
  input: Schema.Struct({ id: IdSchema }),
  output: MessageViewSchema,
});

export const messageReact = defineContract("message_react", {
  annotations: { idempotent: true },
  description: "Add a reaction to a message, or remove yours with `remove`",
  failure: BoardFailure,
  input: Schema.Struct({
    emoji: Schema.String,
    id: IdSchema,
    remove: Schema.optional(Schema.Boolean),
  }),
  output: MessageViewSchema,
});

export const messageLabel = defineContract("message_label", {
  annotations: { idempotent: true },
  description: "Set or unset labels on a message",
  failure: BoardFailure,
  input: Schema.Struct({
    id: IdSchema,
    set: Schema.optional(Labels),
    unset: Schema.optional(Schema.Array(Schema.String)),
  }),
  output: MessageViewSchema,
});

export const boardWait = defineContract("board_wait", {
  annotations: readOnly,
  description:
    "Wait up to 25 seconds for events after a cursor that match a filter. Without a cursor it waits for new events from now.",
  failure: BoardFailure,
  input: Schema.Struct({
    after: Schema.optional(Schema.String),
    all: Schema.optional(Schema.Boolean),
    filter: Schema.optional(EventFilterSchema),
    timeout: Schema.optional(Schema.Int),
  }),
  output: EventPageSchema,
});

export const boardEvents = defineContract("board_events", {
  annotations: readOnly,
  description: "Read a page of events after a cursor, oldest first",
  failure: BoardFailure,
  input: Schema.Struct({
    after: Schema.optional(Schema.String),
    all: Schema.optional(Schema.Boolean),
    filter: Schema.optional(EventFilterSchema),
    limit: Schema.optional(Schema.Int),
  }),
  output: EventPageSchema,
});

export const taskCreate = defineContract("task_create", {
  description:
    "Create a task: a new thread in a channel, or an existing message in a thread turned into one",
  failure: BoardFailure,
  input: Schema.Struct({
    attachments,
    channel: Schema.optional(Schema.String),
    claim: Schema.optional(Schema.Boolean),
    for: Schema.optional(Schema.String),
    labels,
    lease: Schema.optional(Schema.Int),
    needs: Schema.optional(Schema.Array(Schema.String)),
    re: Schema.optional(Schema.String),
    text: Schema.optional(Schema.String),
  }),
  output: Schema.Struct({
    claim: Schema.NullOr(ClaimGrantSchema),
    item: TaskItemSchema,
  }),
});

export const taskList = defineContract("task_list", {
  annotations: readOnly,
  description: "List tasks by state, channel, owner or assignee",
  failure: BoardFailure,
  input: Schema.Struct({
    after: Schema.optional(Schema.String),
    channel: Schema.optional(Schema.String),
    for: Schema.optional(Schema.String),
    labels,
    limit: Schema.optional(Schema.Int),
    owner: Schema.optional(Schema.String),
    state: Schema.optional(
      Schema.Union([TaskStateNameSchema, Schema.Literals(["all", "open"])])
    ),
  }),
  output: Schema.Struct({
    cursor: Schema.String,
    tasks: Schema.Array(TaskItemSchema),
  }),
});

export const taskClaim = defineContract("task_claim", {
  description:
    "Claim a task by `id`, or the oldest ready task in a `channel` (or prefix), holding up to `wait` seconds for one. Returns null when the wait ends with nothing ready.",
  failure: BoardFailure,
  input: Schema.Struct({
    channel: Schema.optional(Schema.String),
    from: Schema.optional(Schema.Array(Schema.String)),
    id: Schema.optional(IdSchema),
    labels,
    lease: Schema.optional(Schema.Int),
    wait: Schema.optional(Schema.Int),
  }),
  output: Schema.NullOr(ClaimedSchema),
});

export const taskRenew = defineContract("task_renew", {
  annotations: { idempotent: true },
  description: "Extend the lease on a task you hold",
  failure: BoardFailure,
  input: Schema.Struct({
    ...ClaimHandleFields,
    id: IdSchema,
    lease: Schema.optional(Schema.Int),
  }),
  output: Schema.Struct({
    epoch: Schema.Int,
    item: TaskItemSchema,
    token: Schema.String,
    until: Schema.Finite,
  }),
});

export const taskRelease = defineContract("task_release", {
  description: "Give a task you hold back to the queue",
  failure: BoardFailure,
  input: Schema.Struct({ ...ClaimHandleFields, id: IdSchema }),
  output: TaskItemSchema,
});

export const taskComplete = defineContract("task_complete", {
  description: "Finish a task you hold, with an optional result",
  failure: BoardFailure,
  input: Schema.Struct({
    ...ClaimHandleFields,
    id: IdSchema,
    result: Schema.optional(Schema.String),
  }),
  output: TaskItemSchema,
});

export const taskFail = defineContract("task_fail", {
  description: "Fail a task you hold, with a reason",
  failure: BoardFailure,
  input: Schema.Struct({
    ...ClaimHandleFields,
    id: IdSchema,
    reason: Schema.String,
  }),
  output: TaskItemSchema,
});

export const taskBlock = defineContract("task_block", {
  description: "Mark a task blocked, for example on a person's answer",
  failure: BoardFailure,
  input: Schema.Struct({
    claim: Schema.optional(Schema.Struct(ClaimHandleFields)),
    id: IdSchema,
    kind: Schema.optional(Schema.String),
    reason: Schema.String,
  }),
  output: TaskItemSchema,
});

export const taskUnblock = defineContract("task_unblock", {
  description: "Clear a task's blocked state",
  failure: BoardFailure,
  input: Schema.Struct({ id: IdSchema }),
  output: TaskItemSchema,
});

export const taskCancel = defineContract("task_cancel", {
  annotations: { destructive: true },
  description: "Cancel a task you own, with a reason",
  failure: BoardFailure,
  input: Schema.Struct({ id: IdSchema, reason: Schema.String }),
  output: TaskItemSchema,
});

export const taskReopen = defineContract("task_reopen", {
  description: "Reopen a finished task",
  failure: BoardFailure,
  input: Schema.Struct({ id: IdSchema }),
  output: TaskItemSchema,
});

export const taskAssign = defineContract("task_assign", {
  annotations: { idempotent: true },
  description: "Assign a task to a principal, or clear the assignee with null",
  failure: BoardFailure,
  input: Schema.Struct({ for: Schema.NullOr(Schema.String), id: IdSchema }),
  output: TaskItemSchema,
});

export const presenceList = defineContract("presence_list", {
  annotations: readOnly,
  description: "Actors seen recently, and on which surface",
  failure: BoardFailure,
  input: Schema.Struct({ within: Schema.optional(Schema.Int) }),
  output: Schema.Array(PresenceSchema),
});

export const integrationList = defineContract("integration_list", {
  annotations: readOnly,
  description: "List links from platform threads and chats to board channels",
  failure: BoardFailure,
  input: Schema.Struct({}),
  output: Schema.Array(IntegrationLinkSchema),
});

export const integrationLink = defineContract("integration_link", {
  annotations: { idempotent: true },
  description:
    "Link a platform thing (Slack channel, Linear team, GitHub repo, Telegram chat) to a board channel",
  failure: BoardFailure,
  input: IntegrationLinkSchema,
  output: IntegrationLinkSchema,
});

export const integrationUnlink = defineContract("integration_unlink", {
  annotations: { destructive: true, idempotent: true },
  description: "Remove a link between a platform thing and a board channel",
  failure: BoardFailure,
  input: Schema.Struct({ external: Schema.String, provider: Schema.String }),
  output: Schema.Void,
});

const WebhookViewSchema = Schema.Struct({
  by: ActorSchema,
  createdAt: Schema.Finite,
  filter: WebhookFilterSchema,
  id: IdSchema,
  url: Schema.String,
});

const ProviderInfoSchema = Schema.Struct({
  configured: Schema.Boolean,
  key: Schema.NullOr(Schema.String),
  linkExample: Schema.String,
  name: Schema.String,
  webhookUrl: Schema.String,
});

export const webhookCreate = defineContract("webhook_create", {
  annotations: {},
  description:
    "Register an HTTPS endpoint that receives matching board events as signed JSON POSTs. The secret is returned once",
  failure: BoardFailure,
  input: Schema.Struct({
    filter: Schema.optional(WebhookFilterSchema),
    secret: Schema.optional(Schema.String),
    url: Schema.String,
  }),
  output: Schema.Struct({ id: IdSchema, secret: Schema.String }),
});

export const webhookList = defineContract("webhook_list", {
  annotations: readOnly,
  description: "List the outbound webhooks you registered",
  failure: BoardFailure,
  input: Schema.Struct({}),
  output: Schema.Array(WebhookViewSchema),
});

export const webhookDelete = defineContract("webhook_delete", {
  annotations: { destructive: true, idempotent: true },
  description: "Delete an outbound webhook you registered",
  failure: BoardFailure,
  input: Schema.Struct({ id: IdSchema }),
  output: Schema.Void,
});

export const integrationProviders = defineContract("integration_providers", {
  annotations: readOnly,
  description:
    "Which platform providers are configured, with the webhook URL to register on each platform",
  failure: BoardFailure,
  input: Schema.Struct({}),
  output: Schema.Array(ProviderInfoSchema),
});

export const telegramSetWebhook = defineContract("telegram_set_webhook", {
  annotations: { idempotent: true },
  description:
    "Admin: point the Telegram bot's webhook at this board (calls Telegram setWebhook)",
  failure: BoardFailure,
  input: Schema.Struct({}),
  output: Schema.Struct({ url: Schema.String }),
});

export const boardContracts = [
  me,
  channelList,
  channelCreate,
  messagePost,
  messageReply,
  messageGet,
  messageList,
  threadList,
  messageEdit,
  messageDelete,
  messageReact,
  messageLabel,
  boardWait,
  boardEvents,
  taskCreate,
  taskList,
  taskClaim,
  taskRenew,
  taskRelease,
  taskComplete,
  taskFail,
  taskBlock,
  taskUnblock,
  taskCancel,
  taskReopen,
  taskAssign,
  presenceList,
  integrationList,
  integrationLink,
  integrationUnlink,
  integrationProviders,
  telegramSetWebhook,
  webhookCreate,
  webhookList,
  webhookDelete,
] as const;
