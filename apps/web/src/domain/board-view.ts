import {
  ActorSchema,
  SurfaceSchema,
  TaskStateNameSchema,
  actorId,
  linkKey,
  taskLabel,
} from "@mighty-board/board";
import type {
  Actor,
  BoardEvent,
  BoardState,
  EventType,
} from "@mighty-board/board";
import { Match, Schema } from "effect";

export const ReactionVSchema = Schema.Struct({
  actors: Schema.Array(ActorSchema),
  emoji: Schema.String,
});

export type ReactionV = typeof ReactionVSchema.Type;

export const ExternalVSchema = Schema.Struct({
  external: Schema.String,
  provider: Schema.String,
});

export const MessageVSchema = Schema.Struct({
  at: Schema.Finite,
  attachments: Schema.Array(Schema.String),
  by: ActorSchema,
  channel: Schema.String,
  deleted: Schema.Boolean,
  edited: Schema.Boolean,
  externals: Schema.Array(ExternalVSchema),
  id: Schema.String,
  labels: Schema.Record(Schema.String, Schema.String),
  origin: Schema.String,
  re: Schema.NullOr(Schema.String),
  reactions: Schema.Array(ReactionVSchema),
  replyTo: Schema.NullOr(Schema.String),
  seq: Schema.BigInt,
  text: Schema.String,
});

export type MessageV = typeof MessageVSchema.Type;

export const ThreadVSchema = Schema.Struct({
  lastSeq: Schema.BigInt,
  replies: Schema.Array(Schema.String),
  root: Schema.String,
});

export type ThreadV = typeof ThreadVSchema.Type;

export const ChannelVSchema = Schema.Struct({
  createdSeq: Schema.BigInt,
  lastSeq: Schema.BigInt,
  messages: Schema.Finite,
  path: Schema.String,
  threads: Schema.Finite,
});

export type ChannelV = typeof ChannelVSchema.Type;

export const TaskVSchema = Schema.Struct({
  blocked: Schema.NullOr(
    Schema.Struct({ kind: Schema.NullOr(Schema.String), reason: Schema.String })
  ),
  by: ActorSchema,
  claim: Schema.NullOr(
    Schema.Struct({ actor: ActorSchema, until: Schema.Finite })
  ),
  createdSeq: Schema.BigInt,
  epoch: Schema.Finite,
  for: Schema.NullOr(Schema.String),
  id: Schema.String,
  needs: Schema.Array(Schema.String),
  owner: Schema.String,
  reason: Schema.NullOr(Schema.String),
  result: Schema.NullOr(Schema.String),
  state: TaskStateNameSchema,
});

export type TaskV = typeof TaskVSchema.Type;

export const ActorVSchema = Schema.Struct({
  actor: ActorSchema,
  lastSeen: Schema.Finite,
  surfaces: Schema.Array(SurfaceSchema),
});

export type ActorV = typeof ActorVSchema.Type;

export const LinkVSchema = Schema.Struct({
  channel: Schema.String,
  external: Schema.String,
  provider: Schema.String,
});

export const BoardViewSchema = Schema.Struct({
  actors: Schema.Record(Schema.String, ActorVSchema),
  channels: Schema.Record(Schema.String, ChannelVSchema),
  head: Schema.BigInt,
  links: Schema.Record(Schema.String, LinkVSchema),
  messages: Schema.Record(Schema.String, MessageVSchema),
  tasks: Schema.Record(Schema.String, TaskVSchema),
  threads: Schema.Record(Schema.String, ThreadVSchema),
});

export type BoardView = typeof BoardViewSchema.Type;

export const emptyView: BoardView = {
  actors: {},
  channels: {},
  head: 0n,
  links: {},
  messages: {},
  tasks: {},
  threads: {},
};

type Of<T extends EventType> = Extract<BoardEvent, { readonly type: T }>;

const omit = <A>(
  record: Readonly<Record<string, A>>,
  key: string
): Readonly<Record<string, A>> =>
  Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));

const withChannel = (view: BoardView, path: string, seq: bigint): BoardView =>
  view.channels[path] === undefined
    ? {
        ...view,
        channels: {
          ...view.channels,
          [path]: {
            createdSeq: seq,
            lastSeq: seq,
            messages: 0,
            path,
            threads: 0,
          },
        },
      }
    : view;

const touch = (view: BoardView, messageId: string, seq: bigint): BoardView => {
  const message = view.messages[messageId];

  if (message === undefined) {
    return view;
  }

  const channel = view.channels[message.channel];
  const threadId = message.re ?? message.id;
  const thread = view.threads[threadId];

  return {
    ...view,
    channels:
      channel === undefined
        ? view.channels
        : { ...view.channels, [channel.path]: { ...channel, lastSeq: seq } },
    threads:
      thread === undefined
        ? view.threads
        : { ...view.threads, [threadId]: { ...thread, lastSeq: seq } },
  };
};

const liveMessage = (view: BoardView, id: string): MessageV | undefined => {
  const message = view.messages[id];

  return message === undefined || message.deleted ? undefined : message;
};

const putMessage = (view: BoardView, message: MessageV): BoardView => ({
  ...view,
  messages: { ...view.messages, [message.id]: message },
});

const putTask = (view: BoardView, task: TaskV): BoardView => ({
  ...view,
  tasks: { ...view.tasks, [task.id]: task },
});

const isFinished = (task: TaskV): boolean =>
  task.state === "completed" ||
  task.state === "failed" ||
  task.state === "canceled";

const settled = (task: TaskV): TaskV => ({
  ...task,
  state: task.needs.length > 0 ? "waiting" : "ready",
});

const moveTask = (view: BoardView, task: TaskV, seq: bigint): BoardView => {
  const withTask = putTask(view, task);
  const message = withTask.messages[task.id];

  const labelled =
    message === undefined || message.deleted
      ? withTask
      : putMessage(withTask, {
          ...message,
          labels: { ...message.labels, [taskLabel]: task.state },
        });

  return touch(labelled, task.id, seq);
};

const heldAt = (
  view: BoardView,
  id: string,
  epoch: number
): TaskV | undefined => {
  const task = view.tasks[id];

  return task !== undefined && task.state === "claimed" && task.epoch === epoch
    ? task
    : undefined;
};

const threadsAfterPost = (
  threads: BoardView["threads"],
  message: MessageV,
  seq: bigint
): BoardView["threads"] => {
  if (message.re === null) {
    return {
      ...threads,
      [message.id]: { lastSeq: seq, replies: [], root: message.id },
    };
  }

  const thread = threads[message.re];

  return thread === undefined
    ? threads
    : {
        ...threads,
        [message.re]: { ...thread, replies: [...thread.replies, message.id] },
      };
};

const onPosted = (view: BoardView, event: Of<"message.posted">): BoardView => {
  if (view.messages[event.message] !== undefined) {
    return view;
  }

  const root = event.re === null ? undefined : view.messages[event.re];

  if (event.re !== null && (root === undefined || root.re !== null)) {
    return view;
  }

  const withChannelView = withChannel(view, event.channel, event.seq);
  const channel = withChannelView.channels[event.channel];

  if (channel === undefined) {
    return view;
  }

  const message: MessageV = {
    at: event.at,
    attachments: event.attachments,
    by: event.by,
    channel: event.channel,
    deleted: false,
    edited: false,
    externals: [],
    id: event.message,
    labels: event.labels,
    origin: event.origin,
    re: event.re,
    reactions: [],
    replyTo: event.replyTo,
    seq: event.seq,
    text: event.text,
  };

  const isRoot = event.re === null;

  const next: BoardView = {
    ...withChannelView,
    channels: {
      ...withChannelView.channels,
      [channel.path]: {
        ...channel,
        messages: channel.messages + 1,
        threads: channel.threads + (isRoot ? 1 : 0),
      },
    },
    messages: { ...withChannelView.messages, [message.id]: message },
    threads: threadsAfterPost(withChannelView.threads, message, event.seq),
  };

  return touch(next, message.id, event.seq);
};

const onDeleted = (
  view: BoardView,
  event: Of<"message.deleted">
): BoardView => {
  const message = liveMessage(view, event.message);

  if (message === undefined) {
    return view;
  }

  const withMessage = putMessage(view, {
    ...message,
    deleted: true,
    labels: {},
    text: "",
  });

  const channel = withMessage.channels[message.channel];

  return touch(
    channel === undefined
      ? withMessage
      : {
          ...withMessage,
          channels: {
            ...withMessage.channels,
            [channel.path]: { ...channel, messages: channel.messages - 1 },
          },
        },
    event.message,
    event.seq
  );
};

const onReactionAdded = (
  view: BoardView,
  event: Of<"reaction.added">
): BoardView => {
  const message = liveMessage(view, event.message);

  if (message === undefined) {
    return view;
  }

  const id = actorId(event.by);

  const existing = message.reactions.find(
    (reaction) => reaction.emoji === event.emoji
  );

  const actors = (existing?.actors ?? []).some((actor) => actorId(actor) === id)
    ? (existing?.actors ?? []).map((actor) =>
        actorId(actor) === id ? event.by : actor
      )
    : [...(existing?.actors ?? []), event.by];

  const reactions =
    existing === undefined
      ? [...message.reactions, { actors, emoji: event.emoji }]
      : message.reactions.map((reaction) =>
          reaction.emoji === event.emoji
            ? { actors, emoji: event.emoji }
            : reaction
        );

  return touch(
    putMessage(view, { ...message, reactions }),
    event.message,
    event.seq
  );
};

const onReactionRemoved = (
  view: BoardView,
  event: Of<"reaction.removed">
): BoardView => {
  const message = liveMessage(view, event.message);

  const existing = message?.reactions.find(
    (reaction) => reaction.emoji === event.emoji
  );

  if (message === undefined || existing === undefined) {
    return view;
  }

  const id = actorId(event.by);
  const actors = existing.actors.filter((actor) => actorId(actor) !== id);

  const reactions =
    actors.length === 0
      ? message.reactions.filter((reaction) => reaction.emoji !== event.emoji)
      : message.reactions.map((reaction) =>
          reaction.emoji === event.emoji
            ? { actors, emoji: event.emoji }
            : reaction
        );

  return touch(
    putMessage(view, { ...message, reactions }),
    event.message,
    event.seq
  );
};

const editMessage = (
  view: BoardView,
  id: string,
  seq: bigint,
  change: (message: MessageV) => MessageV
): BoardView => {
  const message = liveMessage(view, id);

  return message === undefined
    ? view
    : touch(putMessage(view, change(message)), id, seq);
};

const onActorSeen = (view: BoardView, event: Of<"actor.seen">): BoardView => {
  const key = actorId(event.by);
  const known = view.actors[key];
  const surfaces = known === undefined ? [] : known.surfaces;

  return {
    ...view,
    actors: {
      ...view.actors,
      [key]: {
        actor: known?.actor ?? event.by,
        lastSeen: event.at,
        surfaces: surfaces.includes(event.surface)
          ? surfaces
          : [...surfaces, event.surface],
      },
    },
  };
};

const onTaskCreated = (
  view: BoardView,
  event: Of<"task.created">
): BoardView => {
  const root = liveMessage(view, event.message);

  if (
    root === undefined ||
    root.re !== null ||
    view.tasks[event.message] !== undefined
  ) {
    return view;
  }

  return moveTask(
    view,
    settled({
      blocked: null,
      by: event.by,
      claim: null,
      createdSeq: event.seq,
      epoch: 0,
      for: event.for,
      id: event.message,
      needs: event.needs,
      owner: event.by.principal,
      reason: null,
      result: null,
      state: "ready",
    }),
    event.seq
  );
};

const onTaskAssigned = (
  view: BoardView,
  event: Of<"task.assigned">
): BoardView => {
  const task = view.tasks[event.message];

  return task !== undefined && !isFinished(task) && task.claim === null
    ? touch(
        putTask(view, { ...task, for: event.for }),
        event.message,
        event.seq
      )
    : view;
};

const onNeedsChanged = (
  view: BoardView,
  event: Of<"task.needs_changed">
): BoardView => {
  const task = view.tasks[event.message];

  const open =
    task?.state === "waiting" ||
    task?.state === "ready" ||
    task?.state === "blocked";

  if (task === undefined || !open || task.claim !== null) {
    return view;
  }

  const changed = { ...task, needs: event.needs };

  return moveTask(
    view,
    changed.state === "blocked" ? changed : settled(changed),
    event.seq
  );
};

const releaseClaim = (
  view: BoardView,
  event: Of<"task.expired"> | Of<"task.released">
) => {
  const task = heldAt(view, event.message, event.epoch);

  return task === undefined
    ? view
    : moveTask(view, { ...task, claim: null, state: "ready" }, event.seq);
};

const onTaskClaimed = (
  view: BoardView,
  event: Of<"task.claimed">
): BoardView => {
  const task = view.tasks[event.message];

  if (task?.state !== "ready" || event.epoch !== task.epoch + 1) {
    return view;
  }

  return moveTask(
    view,
    {
      ...task,
      claim: { actor: event.by, until: event.until },
      epoch: event.epoch,
      state: "claimed",
    },
    event.seq
  );
};

const onTaskRenewed = (
  view: BoardView,
  event: Of<"task.renewed">
): BoardView => {
  const task = heldAt(view, event.message, event.epoch);

  return task?.claim
    ? touch(
        putTask(view, {
          ...task,
          claim: { ...task.claim, until: event.until },
        }),
        event.message,
        event.seq
      )
    : view;
};

const onTaskCompleted = (
  view: BoardView,
  event: Of<"task.completed">
): BoardView => {
  const task = heldAt(view, event.message, event.epoch);

  return task === undefined
    ? view
    : moveTask(
        view,
        { ...task, claim: null, result: event.result, state: "completed" },
        event.seq
      );
};

const onTaskFailed = (view: BoardView, event: Of<"task.failed">): BoardView => {
  const task = heldAt(view, event.message, event.epoch);

  return task === undefined
    ? view
    : moveTask(
        view,
        { ...task, claim: null, reason: event.reason, state: "failed" },
        event.seq
      );
};

const onTaskBlocked = (
  view: BoardView,
  event: Of<"task.blocked">
): BoardView => {
  const task = view.tasks[event.message];

  if (task === undefined || isFinished(task) || task.state === "blocked") {
    return view;
  }

  return moveTask(
    view,
    {
      ...task,
      blocked: { kind: event.kind, reason: event.reason },
      claim: null,
      state: "blocked",
    },
    event.seq
  );
};

const onTaskUnblocked = (
  view: BoardView,
  event: Of<"task.unblocked">
): BoardView => {
  const task = view.tasks[event.message];

  return task?.state === "blocked"
    ? moveTask(view, settled({ ...task, blocked: null }), event.seq)
    : view;
};

const onTaskCanceled = (
  view: BoardView,
  event: Of<"task.canceled">
): BoardView => {
  const task = view.tasks[event.message];

  if (
    task === undefined ||
    task.state === "completed" ||
    task.state === "canceled"
  ) {
    return view;
  }

  return moveTask(
    view,
    {
      ...task,
      blocked: null,
      claim: null,
      reason: event.reason,
      state: "canceled",
    },
    event.seq
  );
};

const onTaskReopened = (
  view: BoardView,
  event: Of<"task.reopened">
): BoardView => {
  const task = view.tasks[event.message];

  return task?.state === "failed"
    ? moveTask(view, { ...task, reason: null, state: "ready" }, event.seq)
    : view;
};

const onTaskReady = (view: BoardView, event: Of<"task.ready">): BoardView => {
  const task = view.tasks[event.message];

  return task?.state === "waiting"
    ? moveTask(view, { ...task, state: "ready" }, event.seq)
    : view;
};

const step = (view: BoardView) =>
  Match.type<BoardEvent>().pipe(
    Match.discriminatorsExhaustive("type")({
      "actor.seen": (event) => onActorSeen(view, event),
      "channel.created": (event) => withChannel(view, event.path, event.seq),
      "consumer.advanced": () => view,
      "integration.linked": (event) => ({
        ...withChannel(view, event.channel, event.seq),
        links: {
          ...view.links,
          [linkKey(event.provider, event.external)]: {
            channel: event.channel,
            external: event.external,
            provider: event.provider,
          },
        },
      }),
      "integration.unlinked": (event) => ({
        ...view,
        links: omit(view.links, linkKey(event.provider, event.external)),
      }),
      "label.set": (event) =>
        editMessage(view, event.message, event.seq, (message) => ({
          ...message,
          labels: { ...message.labels, [event.key]: event.value },
        })),
      "label.unset": (event) =>
        editMessage(view, event.message, event.seq, (message) => ({
          ...message,
          labels: omit(message.labels, event.key),
        })),
      "message.deleted": (event) => onDeleted(view, event),
      "message.edited": (event) =>
        editMessage(view, event.message, event.seq, (message) => ({
          ...message,
          edited: true,
          text: event.text,
        })),
      "message.posted": (event) => onPosted(view, event),
      "message.synced": (event) => {
        const message = view.messages[event.message];

        return message === undefined
          ? view
          : putMessage(view, {
              ...message,
              externals: [
                ...message.externals,
                { external: event.external, provider: event.provider },
              ],
            });
      },
      "reaction.added": (event) => onReactionAdded(view, event),
      "reaction.removed": (event) => onReactionRemoved(view, event),
      "task.assigned": (event) => onTaskAssigned(view, event),
      "task.blocked": (event) => onTaskBlocked(view, event),
      "task.canceled": (event) => onTaskCanceled(view, event),
      "task.claimed": (event) => onTaskClaimed(view, event),
      "task.completed": (event) => onTaskCompleted(view, event),
      "task.created": (event) => onTaskCreated(view, event),
      "task.expired": (event) => releaseClaim(view, event),
      "task.failed": (event) => onTaskFailed(view, event),
      "task.needs_changed": (event) => onNeedsChanged(view, event),
      "task.ready": (event) => onTaskReady(view, event),
      "task.released": (event) => releaseClaim(view, event),
      "task.renewed": (event) => onTaskRenewed(view, event),
      "task.reopened": (event) => onTaskReopened(view, event),
      "task.unblocked": (event) => onTaskUnblocked(view, event),
      "attachment.uploaded": () => view,
      "inbound.received": () => view,
      "webhook.created": () => view,
      "webhook.deleted": () => view,
    })
  );

export const applyEvent = (view: BoardView, event: BoardEvent): BoardView =>
  event.seq <= view.head ? view : { ...step(view)(event), head: event.seq };

export const applyEvents = (
  view: BoardView,
  events: Iterable<BoardEvent>
): BoardView => {
  let next = view;

  for (const event of events) {
    next = applyEvent(next, event);
  }

  return next;
};

const actorRecord = (actors: ReadonlyMap<string, Actor>): readonly Actor[] => [
  ...actors.values(),
];

export const viewOfState = (state: BoardState): BoardView => ({
  actors: Object.fromEntries(
    [...state.actors].map(([key, known]) => [
      key,
      {
        actor: known.actor,
        lastSeen: known.lastSeen,
        surfaces: [...known.surfaces],
      },
    ])
  ),
  channels: Object.fromEntries(
    [...state.channels].map(([key, channel]) => [
      key,
      {
        createdSeq: channel.createdSeq,
        lastSeq: channel.lastSeq,
        messages: channel.messages,
        path: channel.path,
        threads: channel.threads,
      },
    ])
  ),
  head: state.head,
  links: Object.fromEntries(
    [...state.links].map(([key, link]) => [
      key,
      {
        channel: link.channel,
        external: link.external,
        provider: link.provider,
      },
    ])
  ),
  messages: Object.fromEntries(
    [...state.messages].map(([key, message]) => [
      key,
      {
        at: message.at,
        attachments: message.attachments,
        by: message.by,
        channel: message.channel,
        deleted: message.deleted,
        edited: message.edited,
        externals: [...message.externals],
        id: message.id,
        labels: Object.fromEntries(message.labels),
        origin: message.origin,
        re: message.re,
        reactions: [...message.reactions].map(([emoji, actors]) => ({
          actors: actorRecord(actors),
          emoji,
        })),
        replyTo: message.replyTo,
        seq: message.seq,
        text: message.text,
      },
    ])
  ),
  tasks: Object.fromEntries(
    [...state.tasks].map(([key, task]) => [
      key,
      {
        blocked: task.blocked,
        by: task.by,
        claim:
          task.claim === null
            ? null
            : { actor: task.claim.actor, until: task.claim.until },
        createdSeq: task.createdSeq,
        epoch: task.epoch,
        for: task.for,
        id: task.id,
        needs: task.needs,
        owner: task.owner,
        reason: task.reason,
        result: task.result,
        state: task.state,
      },
    ])
  ),
  threads: Object.fromEntries(
    [...state.threads].map(([key, thread]) => [
      key,
      {
        lastSeq: thread.lastSeq,
        replies: [...thread.replies],
        root: thread.root,
      },
    ])
  ),
});
