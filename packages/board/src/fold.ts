import { Match } from "effect";

import { actorId, taskLabel } from "./schema.ts";
import type { BoardEvent, EventType } from "./schema.ts";
import {
  cloneState,
  emptyState,
  externalKey,
  inboundKey,
  linkKey,
} from "./state.ts";
import type {
  BoardState,
  ChannelState,
  MessageState,
  TaskState,
} from "./state.ts";

type Of<T extends EventType> = Extract<BoardEvent, { readonly type: T }>;

const ensureChannel = (
  state: BoardState,
  path: string,
  seq: bigint
): ChannelState => {
  const existing = state.channels.get(path);

  if (existing !== undefined) {
    return existing;
  }

  const created: ChannelState = {
    createdSeq: seq,
    lastSeq: seq,
    messages: 0,
    path,
    threads: 0,
  };

  state.channels.set(path, created);

  return created;
};

const touch = (state: BoardState, messageId: string, seq: bigint): void => {
  const message = state.messages.get(messageId);

  if (message === undefined) {
    return;
  }

  const channel = state.channels.get(message.channel);

  if (channel !== undefined) {
    channel.lastSeq = seq;
  }

  const thread = state.threads.get(message.re ?? message.id);

  if (thread !== undefined) {
    thread.lastSeq = seq;
  }
};

const liveMessage = (
  state: BoardState,
  id: string
): MessageState | undefined => {
  const message = state.messages.get(id);

  return message === undefined || message.deleted ? undefined : message;
};

const isFinished = (task: TaskState): boolean =>
  task.state === "completed" ||
  task.state === "failed" ||
  task.state === "canceled";

const settle = (task: TaskState): void => {
  task.state = task.needs.length > 0 ? "waiting" : "ready";
};

const moveTask = (
  state: BoardState,
  task: TaskState,
  messageId: string,
  seq: bigint
): void => {
  const message = state.messages.get(task.id);

  if (message !== undefined && !message.deleted) {
    message.labels.set(taskLabel, task.state);
  }

  touch(state, messageId, seq);
};

const heldAt = (
  state: BoardState,
  id: string,
  epoch: number
): TaskState | undefined => {
  const task = state.tasks.get(id);

  return task !== undefined && task.state === "claimed" && task.epoch === epoch
    ? task
    : undefined;
};

const onChannelCreated = (state: BoardState, event: Of<"channel.created">) => {
  ensureChannel(state, event.path, event.seq);
};

const onMessagePosted = (state: BoardState, event: Of<"message.posted">) => {
  if (state.messages.has(event.message)) {
    return;
  }

  const root = event.re === null ? undefined : state.messages.get(event.re);

  if (event.re !== null && (root === undefined || root.re !== null)) {
    return;
  }

  for (const id of event.attachments) {
    state.attachments.get(id)?.carriers.push(event.message);
  }

  const channel = ensureChannel(state, event.channel, event.seq);
  state.messages.set(event.message, {
    attachments: event.attachments,
    at: event.at,
    by: event.by,
    channel: event.channel,
    deleted: false,
    edited: false,
    externals: [],
    id: event.message,
    labels: new Map(Object.entries(event.labels)),
    origin: event.origin,
    reactions: new Map(),
    re: event.re,
    replyTo: event.replyTo,
    seq: event.seq,
    text: event.text,
  });
  channel.messages += 1;

  if (event.re === null) {
    channel.threads += 1;
    state.threads.set(event.message, {
      lastSeq: event.seq,
      replies: [],
      root: event.message,
    });
  } else {
    state.threads.get(event.re)?.replies.push(event.message);
  }

  touch(state, event.message, event.seq);
};

const onMessageEdited = (state: BoardState, event: Of<"message.edited">) => {
  const message = liveMessage(state, event.message);

  if (message !== undefined) {
    message.text = event.text;
    message.edited = true;
    touch(state, event.message, event.seq);
  }
};

const onMessageDeleted = (state: BoardState, event: Of<"message.deleted">) => {
  const message = liveMessage(state, event.message);

  if (message === undefined) {
    return;
  }

  message.deleted = true;
  message.text = "";
  message.labels.clear();

  const channel = state.channels.get(message.channel);

  if (channel !== undefined) {
    channel.messages -= 1;
  }

  touch(state, event.message, event.seq);
};

const onReactionAdded = (state: BoardState, event: Of<"reaction.added">) => {
  const message = liveMessage(state, event.message);

  if (message === undefined) {
    return;
  }

  const actors =
    message.reactions.get(event.emoji) ?? new Map<string, typeof event.by>();

  actors.set(actorId(event.by), event.by);
  message.reactions.set(event.emoji, actors);
  touch(state, event.message, event.seq);
};

const onReactionRemoved = (
  state: BoardState,
  event: Of<"reaction.removed">
) => {
  const message = liveMessage(state, event.message);
  const actors = message?.reactions.get(event.emoji);

  if (message === undefined || actors === undefined) {
    return;
  }

  actors.delete(actorId(event.by));

  if (actors.size === 0) {
    message.reactions.delete(event.emoji);
  }

  touch(state, event.message, event.seq);
};

const onLabelSet = (state: BoardState, event: Of<"label.set">) => {
  const message = liveMessage(state, event.message);

  if (message !== undefined) {
    message.labels.set(event.key, event.value);
    touch(state, event.message, event.seq);
  }
};

const onLabelUnset = (state: BoardState, event: Of<"label.unset">) => {
  const message = liveMessage(state, event.message);

  if (message !== undefined) {
    message.labels.delete(event.key);
    touch(state, event.message, event.seq);
  }
};

const onActorSeen = (state: BoardState, event: Of<"actor.seen">) => {
  const key = actorId(event.by);

  const known = state.actors.get(key) ?? {
    actor: event.by,
    lastSeen: event.at,
    surfaces: new Set<typeof event.surface>(),
  };

  known.lastSeen = event.at;
  known.surfaces.add(event.surface);
  state.actors.set(key, known);
};

const onMessageSynced = (state: BoardState, event: Of<"message.synced">) => {
  const message = state.messages.get(event.message);

  if (message === undefined) {
    return;
  }

  message.externals.push({
    external: event.external,
    provider: event.provider,
  });
  state.externals.set(
    externalKey(event.provider, event.external),
    event.message
  );
};

const onWebhookCreated = (state: BoardState, event: Of<"webhook.created">) => {
  state.webhooks.set(event.webhook, {
    by: event.by,
    createdAt: event.at,
    createdSeq: event.seq,
    filter: event.filter,
    id: event.webhook,
    secret: event.secret,
    url: event.url,
  });
};

const onAttachmentUploaded = (
  state: BoardState,
  event: Of<"attachment.uploaded">
) => {
  if (state.attachments.has(event.attachment)) {
    return;
  }

  state.attachments.set(event.attachment, {
    by: event.by,
    carriers: [],
    id: event.attachment,
    mediaType: event.mediaType,
    name: event.name,
    size: event.size,
    uploadedAt: event.at,
  });
};

const onConsumerAdvanced = (
  state: BoardState,
  event: Of<"consumer.advanced">
) => {
  const known = state.cursors.get(event.consumer) ?? 0n;

  const upTo = BigInt(event.upTo);

  if (upTo > known) {
    state.cursors.set(event.consumer, upTo);
  }
};

const onIntegrationLinked = (
  state: BoardState,
  event: Of<"integration.linked">
) => {
  ensureChannel(state, event.channel, event.seq);
  state.links.set(linkKey(event.provider, event.external), {
    channel: event.channel,
    external: event.external,
    provider: event.provider,
  });
};

const onIntegrationUnlinked = (
  state: BoardState,
  event: Of<"integration.unlinked">
) => {
  state.links.delete(linkKey(event.provider, event.external));
};

const onTaskCreated = (state: BoardState, event: Of<"task.created">) => {
  const root = liveMessage(state, event.message);

  if (
    root === undefined ||
    root.re !== null ||
    state.tasks.has(event.message)
  ) {
    return;
  }

  const task: TaskState = {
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
  };

  settle(task);
  state.tasks.set(event.message, task);
  moveTask(state, task, event.message, event.seq);
};

const onTaskAssigned = (state: BoardState, event: Of<"task.assigned">) => {
  const task = state.tasks.get(event.message);

  if (task !== undefined && !isFinished(task) && task.claim === null) {
    task.for = event.for;
    touch(state, event.message, event.seq);
  }
};

const onTaskNeedsChanged = (
  state: BoardState,
  event: Of<"task.needs_changed">
) => {
  const task = state.tasks.get(event.message);

  const open =
    task?.state === "waiting" ||
    task?.state === "ready" ||
    task?.state === "blocked";

  if (task === undefined || !open || task.claim !== null) {
    return;
  }

  task.needs = event.needs;

  if (task.state !== "blocked") {
    settle(task);
  }

  moveTask(state, task, event.message, event.seq);
};

const onTaskReady = (state: BoardState, event: Of<"task.ready">) => {
  const task = state.tasks.get(event.message);

  if (task?.state === "waiting") {
    task.state = "ready";
    moveTask(state, task, event.message, event.seq);
  }
};

const onTaskClaimed = (state: BoardState, event: Of<"task.claimed">) => {
  const task = state.tasks.get(event.message);

  if (task?.state !== "ready" || event.epoch !== task.epoch + 1) {
    return;
  }

  task.state = "claimed";
  task.epoch = event.epoch;
  task.claim = {
    actor: event.by,
    tokenHash: event.tokenHash,
    until: event.until,
  };
  moveTask(state, task, event.message, event.seq);
};

const onTaskRenewed = (state: BoardState, event: Of<"task.renewed">) => {
  const task = heldAt(state, event.message, event.epoch);

  if (task?.claim) {
    task.claim.until = event.until;
    touch(state, event.message, event.seq);
  }
};

const releaseClaim = (
  state: BoardState,
  event: Of<"task.expired"> | Of<"task.released">
) => {
  const task = heldAt(state, event.message, event.epoch);

  if (task !== undefined) {
    task.state = "ready";
    task.claim = null;
    moveTask(state, task, event.message, event.seq);
  }
};

const onTaskCompleted = (state: BoardState, event: Of<"task.completed">) => {
  const task = heldAt(state, event.message, event.epoch);

  if (task !== undefined) {
    task.state = "completed";
    task.claim = null;
    task.result = event.result;
    moveTask(state, task, event.message, event.seq);
  }
};

const onTaskFailed = (state: BoardState, event: Of<"task.failed">) => {
  const task = heldAt(state, event.message, event.epoch);

  if (task !== undefined) {
    task.state = "failed";
    task.claim = null;
    task.reason = event.reason;
    moveTask(state, task, event.message, event.seq);
  }
};

const onTaskBlocked = (state: BoardState, event: Of<"task.blocked">) => {
  const task = state.tasks.get(event.message);

  if (task === undefined || isFinished(task) || task.state === "blocked") {
    return;
  }

  task.state = "blocked";
  task.claim = null;
  task.blocked = { kind: event.kind, reason: event.reason };
  moveTask(state, task, event.message, event.seq);
};

const onTaskUnblocked = (state: BoardState, event: Of<"task.unblocked">) => {
  const task = state.tasks.get(event.message);

  if (task?.state === "blocked") {
    task.blocked = null;
    settle(task);
    moveTask(state, task, event.message, event.seq);
  }
};

const onTaskCanceled = (state: BoardState, event: Of<"task.canceled">) => {
  const task = state.tasks.get(event.message);

  if (
    task === undefined ||
    task.state === "completed" ||
    task.state === "canceled"
  ) {
    return;
  }

  task.state = "canceled";
  task.claim = null;
  task.blocked = null;
  task.reason = event.reason;
  moveTask(state, task, event.message, event.seq);
};

const onTaskReopened = (state: BoardState, event: Of<"task.reopened">) => {
  const task = state.tasks.get(event.message);

  if (task?.state === "failed") {
    task.state = "ready";
    task.reason = null;
    moveTask(state, task, event.message, event.seq);
  }
};

const stepFor = Match.type<BoardEvent>().pipe(
  Match.discriminatorsExhaustive("type")({
    "actor.seen": (seen) => (target: BoardState) => {
      onActorSeen(target, seen);
    },
    "consumer.advanced": (advanced) => (target: BoardState) => {
      onConsumerAdvanced(target, advanced);
    },
    "channel.created": (created) => (target: BoardState) => {
      onChannelCreated(target, created);
    },
    "inbound.received": (received) => (target: BoardState) => {
      target.inbound.add(inboundKey(received.key, received.dedupeId));
    },
    "integration.linked": (linked) => (target: BoardState) => {
      onIntegrationLinked(target, linked);
    },
    "integration.unlinked": (unlinked) => (target: BoardState) => {
      onIntegrationUnlinked(target, unlinked);
    },
    "label.set": (set) => (target: BoardState) => {
      onLabelSet(target, set);
    },
    "label.unset": (unset) => (target: BoardState) => {
      onLabelUnset(target, unset);
    },
    "message.deleted": (deleted) => (target: BoardState) => {
      onMessageDeleted(target, deleted);
    },
    "message.edited": (edited) => (target: BoardState) => {
      onMessageEdited(target, edited);
    },
    "message.posted": (posted) => (target: BoardState) => {
      onMessagePosted(target, posted);
    },
    "message.synced": (synced) => (target: BoardState) => {
      onMessageSynced(target, synced);
    },
    "reaction.added": (added) => (target: BoardState) => {
      onReactionAdded(target, added);
    },
    "reaction.removed": (removed) => (target: BoardState) => {
      onReactionRemoved(target, removed);
    },
    "task.assigned": (assigned) => (target: BoardState) => {
      onTaskAssigned(target, assigned);
    },
    "task.blocked": (blocked) => (target: BoardState) => {
      onTaskBlocked(target, blocked);
    },
    "task.canceled": (canceled) => (target: BoardState) => {
      onTaskCanceled(target, canceled);
    },
    "task.claimed": (claimed) => (target: BoardState) => {
      onTaskClaimed(target, claimed);
    },
    "task.completed": (completed) => (target: BoardState) => {
      onTaskCompleted(target, completed);
    },
    "task.created": (created) => (target: BoardState) => {
      onTaskCreated(target, created);
    },
    "task.expired": (expired) => (target: BoardState) => {
      releaseClaim(target, expired);
    },
    "task.failed": (failed) => (target: BoardState) => {
      onTaskFailed(target, failed);
    },
    "task.needs_changed": (changed) => (target: BoardState) => {
      onTaskNeedsChanged(target, changed);
    },
    "task.ready": (ready) => (target: BoardState) => {
      onTaskReady(target, ready);
    },
    "task.released": (released) => (target: BoardState) => {
      releaseClaim(target, released);
    },
    "task.renewed": (renewed) => (target: BoardState) => {
      onTaskRenewed(target, renewed);
    },
    "task.reopened": (reopened) => (target: BoardState) => {
      onTaskReopened(target, reopened);
    },
    "task.unblocked": (unblocked) => (target: BoardState) => {
      onTaskUnblocked(target, unblocked);
    },
    "attachment.uploaded": (uploaded) => (target: BoardState) => {
      onAttachmentUploaded(target, uploaded);
    },
    "webhook.created": (created) => (target: BoardState) => {
      onWebhookCreated(target, created);
    },
    "webhook.deleted": (deleted) => (target: BoardState) => {
      target.webhooks.delete(deleted.webhook);
    },
  })
);

export const applyInPlace = (state: BoardState, event: BoardEvent): void => {
  state.head = event.seq;
  stepFor(event)(state);
};

export const apply = (state: BoardState, event: BoardEvent): BoardState => {
  const next = cloneState(state);
  applyInPlace(next, event);

  return next;
};

export const fold = (events: Iterable<BoardEvent>): BoardState => {
  const state = emptyState();

  for (const event of events) {
    applyInPlace(state, event);
  }

  return state;
};
