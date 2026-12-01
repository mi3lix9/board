import { actorId } from "./schema.ts";
import type { Actor, TaskStateName } from "./schema.ts";
import type {
  BoardState,
  ChannelState,
  ExternalRef,
  MessageState,
  TaskState,
  ThreadState,
} from "./state.ts";

export interface TaskView {
  readonly blocked: {
    readonly kind: string | null;
    readonly reason: string;
  } | null;
  readonly by: Actor;
  readonly claim: { readonly actor: Actor; readonly until: number } | null;
  readonly epoch: number;
  readonly for: string | null;
  readonly needs: readonly string[];
  readonly owner: string;
  readonly reason: string | null;
  readonly result: string | null;
  readonly state: TaskStateName;
}

export interface ReactionView {
  readonly actors: readonly Actor[];
  readonly emoji: string;
}

export interface MessageView {
  readonly attachments: readonly string[];
  readonly at: number;
  readonly by: Actor;
  readonly channel: string;
  readonly cursor: string;
  readonly deleted: boolean;
  readonly edited: boolean;
  readonly externals: readonly ExternalRef[];
  readonly id: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly origin: string;
  readonly re: string | null;
  readonly reactions: readonly ReactionView[];
  readonly replyTo: string | null;
  readonly task: TaskView | null;
  readonly text: string;
}

export interface ThreadSummary {
  readonly last: MessageView | null;
  readonly message: MessageView;
  readonly replies: number;
}

export interface ThreadView {
  readonly cursor: string;
  readonly replies: readonly MessageView[];
  readonly root: MessageView;
}

export interface ChannelView {
  readonly lastCursor: string;
  readonly messages: number;
  readonly path: string;
  readonly threads: number;
}

export interface TaskItem {
  readonly message: MessageView;
  readonly task: TaskView;
}

export const taskView = (task: TaskState): TaskView => ({
  blocked: task.blocked,
  by: task.by,
  claim:
    task.claim === null
      ? null
      : { actor: task.claim.actor, until: task.claim.until },
  epoch: task.epoch,
  for: task.for,
  needs: task.needs,
  owner: task.owner,
  reason: task.reason,
  result: task.result,
  state: task.state,
});

export const messageView = (
  state: BoardState,
  message: MessageState
): MessageView => {
  const task = state.tasks.get(message.id);

  return {
    attachments: message.attachments,
    at: message.at,
    by: message.by,
    channel: message.channel,
    cursor: message.seq.toString(),
    deleted: message.deleted,
    edited: message.edited,
    externals: [...message.externals],
    id: message.id,
    labels: Object.fromEntries(message.labels),
    origin: message.origin,
    re: message.re,
    reactions: [...message.reactions].map(([emoji, actors]) => ({
      actors: [...actors.values()],
      emoji,
    })),
    replyTo: message.replyTo,
    task: task === undefined ? null : taskView(task),
    text: message.text,
  };
};

export const channelView = (channel: ChannelState): ChannelView => ({
  lastCursor: channel.lastSeq.toString(),
  messages: channel.messages,
  path: channel.path,
  threads: channel.threads,
});

export const threadSummary = (
  state: BoardState,
  thread: ThreadState
): ThreadSummary | undefined => {
  const root = state.messages.get(thread.root);

  if (root === undefined) {
    return undefined;
  }

  const lastId = thread.replies.at(-1);
  const last = lastId === undefined ? undefined : state.messages.get(lastId);

  return {
    last: last === undefined ? null : messageView(state, last),
    message: messageView(state, root),
    replies: thread.replies.length,
  };
};

export const isOwnedBy = (message: MessageState, actor: Actor): boolean =>
  message.by.principal === actor.principal &&
  (actor.profile === undefined ||
    (message.by.profile !== undefined &&
      actorId(message.by) === actorId(actor)));
