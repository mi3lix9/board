import { actorId, mentionsOf } from "@mighty-board/board";
import type { Actor, BoardEvent, TaskStateName } from "@mighty-board/board";

import type { BoardView, MessageV, TaskV, ThreadV } from "./board-view.ts";

export const platforms = ["slack", "github", "linear", "telegram"] as const;

export type ActorKind = "person" | "agent" | "platform";

export const actorKind = (actor: Actor): ActorKind => {
  if (platforms.some((platform) => platform === actor.principal)) {
    return "platform";
  }

  return actor.profile === undefined ? "person" : "agent";
};

export const actorName = (actor: Actor): string =>
  actor.profile ?? actor.principal;

export const sameActor = (left: Actor, right: Actor): boolean =>
  actorId(left) === actorId(right);

export type LineStatus = "blocked" | "failed" | "in-play" | "good";

export interface ChannelLine {
  readonly blocked: number;
  readonly claimed: number;
  readonly failed: number;
  readonly lastSeq: bigint;
  readonly path: string;
  readonly ready: number;
  readonly status: LineStatus;
  readonly threads: number;
}

const taskChannel = (view: BoardView, task: TaskV): string | undefined =>
  view.messages[task.id]?.channel;

const lineStatus = (
  blocked: number,
  failed: number,
  claimed: number
): LineStatus => {
  if (blocked > 0) {
    return "blocked";
  }

  if (failed > 0) {
    return "failed";
  }

  return claimed > 0 ? "in-play" : "good";
};

export const channelLines = (view: BoardView): readonly ChannelLine[] =>
  Object.values(view.channels)
    .map((channel) => {
      const tasks = Object.values(view.tasks).filter(
        (task) => taskChannel(view, task) === channel.path
      );

      const count = (state: TaskStateName) =>
        tasks.filter((task) => task.state === state).length;

      const blocked = count("blocked");
      const failed = count("failed");
      const claimed = count("claimed");

      const status = lineStatus(blocked, failed, claimed);

      return {
        blocked,
        claimed,
        failed,
        lastSeq: channel.lastSeq,
        path: channel.path,
        ready: count("ready"),
        status,
        threads: channel.threads,
      };
    })
    .toSorted((left, right) => left.path.localeCompare(right.path));

export interface Counts {
  readonly blocked: number;
  readonly completed: number;
  readonly failed: number;
  readonly inPlay: number;
  readonly needsYou: number;
  readonly ready: number;
  readonly waiting: number;
}

export type NeedKind = "blocked" | "mention" | "failed";

export interface NeedItem {
  readonly kind: NeedKind;
  readonly message: MessageV;
  readonly seq: bigint;
  readonly task: TaskV | null;
  readonly threadId: string;
}

const handles = (me: Actor): readonly string[] =>
  me.profile === undefined
    ? [me.principal.toLowerCase()]
    : [me.principal.toLowerCase(), me.profile.toLowerCase()];

const repliedSince = (
  view: BoardView,
  thread: ThreadV | undefined,
  me: Actor,
  seq: bigint
) =>
  (thread?.replies ?? []).some((id) => {
    const reply = view.messages[id];

    return reply !== undefined && reply.seq > seq && sameActor(reply.by, me);
  });

const mentionsMe = (message: MessageV, me: Actor): boolean => {
  const mine = handles(me);

  return mentionsOf(message.text).some((handle) => mine.includes(handle));
};

const rank: Readonly<Record<NeedKind, number>> = {
  blocked: 0,
  failed: 2,
  mention: 1,
};

export const needsYou = (view: BoardView, me: Actor): readonly NeedItem[] => {
  const blocked = Object.values(view.tasks)
    .filter(
      (task) =>
        task.state === "blocked" &&
        (task.for === null || task.for === me.principal)
    )
    .flatMap((task) => {
      const message = view.messages[task.id];

      return message === undefined
        ? []
        : [
            {
              kind: "blocked" as const,
              message,
              seq: message.seq,
              task,
              threadId: task.id,
            },
          ];
    });

  const failed = Object.values(view.tasks)
    .filter(
      (task) =>
        task.state === "failed" &&
        (task.owner === me.principal || task.for === me.principal)
    )
    .flatMap((task) => {
      const message = view.messages[task.id];

      return message === undefined
        ? []
        : [
            {
              kind: "failed" as const,
              message,
              seq: message.seq,
              task,
              threadId: task.id,
            },
          ];
    });

  const mentions = Object.values(view.messages)
    .filter(
      (message) =>
        !message.deleted &&
        !sameActor(message.by, me) &&
        mentionsMe(message, me) &&
        !repliedSince(
          view,
          view.threads[message.re ?? message.id],
          me,
          message.seq
        )
    )
    .map((message) => ({
      kind: "mention" as const,
      message,
      seq: message.seq,
      task: null,
      threadId: message.re ?? message.id,
    }));

  return [...blocked, ...mentions, ...failed].toSorted((left, right) =>
    rank[left.kind] === rank[right.kind]
      ? Number(left.seq - right.seq)
      : rank[left.kind] - rank[right.kind]
  );
};

const dayMs = 86_400_000;

export const counts = (view: BoardView, me: Actor, now: number): Counts => {
  const tasks = Object.values(view.tasks);

  const of = (state: TaskStateName) =>
    tasks.filter((task) => task.state === state).length;

  return {
    blocked: of("blocked"),
    completed: tasks.filter(
      (task) =>
        task.state === "completed" &&
        now - (view.messages[task.id]?.at ?? 0) < dayMs
    ).length,
    failed: of("failed"),
    inPlay: of("claimed"),
    needsYou: needsYou(view, me).length,
    ready: of("ready"),
    waiting: of("waiting"),
  };
};

export interface ThreadRow {
  readonly last: MessageV | null;
  readonly lastSeq: bigint;
  readonly replies: number;
  readonly root: MessageV;
  readonly task: TaskV | null;
}

export const threadRow = (
  view: BoardView,
  thread: ThreadV
): ThreadRow | undefined => {
  const root = view.messages[thread.root];

  if (root === undefined) {
    return undefined;
  }

  const lastId = thread.replies.at(-1);

  return {
    last: lastId === undefined ? null : (view.messages[lastId] ?? null),
    lastSeq: thread.lastSeq,
    replies: thread.replies.length,
    root,
    task: view.tasks[root.id] ?? null,
  };
};

export const threadsIn = (
  view: BoardView,
  channel: string
): readonly ThreadRow[] =>
  Object.values(view.threads)
    .flatMap((thread) => {
      const row = threadRow(view, thread);

      return row === undefined ||
        row.root.channel !== channel ||
        row.root.deleted
        ? []
        : [row];
    })
    .toSorted((left, right) => Number(right.lastSeq - left.lastSeq));

export interface TaskRow {
  readonly message: MessageV;
  readonly msLeft: number | null;
  readonly task: TaskV;
}

export interface TaskBoard {
  readonly inPlay: readonly TaskRow[];
  readonly landed: readonly TaskRow[];
  readonly needsYou: readonly TaskRow[];
  readonly ready: readonly TaskRow[];
  readonly waiting: readonly TaskRow[];
}

const oldest = (left: TaskRow, right: TaskRow) =>
  Number(left.message.seq - right.message.seq);

const newest = (left: TaskRow, right: TaskRow) =>
  Number(right.message.seq - left.message.seq);

export const taskBoard = (
  view: BoardView,
  me: Actor,
  now: number,
  channel?: string
): TaskBoard => {
  const rows = Object.values(view.tasks).flatMap((task) => {
    const message = view.messages[task.id];

    if (
      message === undefined ||
      (channel !== undefined && message.channel !== channel)
    ) {
      return [];
    }

    return [
      {
        message,
        msLeft: task.claim === null ? null : task.claim.until - now,
        task,
      },
    ];
  });

  const need = new Set(
    needsYou(view, me).flatMap((item) =>
      item.task === null ? [] : [item.task.id]
    )
  );

  return {
    inPlay: rows
      .filter((row) => row.task.state === "claimed")
      .toSorted((left, right) => (left.msLeft ?? 0) - (right.msLeft ?? 0)),
    landed: rows
      .filter(
        (row) => row.task.state === "completed" || row.task.state === "canceled"
      )
      .toSorted(newest),
    needsYou: rows
      .filter(
        (row) =>
          need.has(row.task.id) ||
          row.task.state === "blocked" ||
          row.task.state === "failed"
      )
      .toSorted(oldest),
    ready: rows.filter((row) => row.task.state === "ready").toSorted(oldest),
    waiting: rows
      .filter((row) => row.task.state === "waiting")
      .toSorted(oldest),
  };
};

export interface PresenceRow {
  readonly actor: Actor;
  readonly idle: boolean;
  readonly kind: ActorKind;
  readonly lastSeen: number;
  readonly surfaces: readonly string[];
}

const presenceWindowMs = 15 * 60_000;

const idleAfterMs = 5 * 60_000;

export const presence = (
  view: BoardView,
  now: number
): readonly PresenceRow[] =>
  Object.values(view.actors)
    .filter((known) => now - known.lastSeen < presenceWindowMs)
    .map((known) => ({
      actor: known.actor,
      idle: now - known.lastSeen > idleAfterMs,
      kind: actorKind(known.actor),
      lastSeen: known.lastSeen,
      surfaces: known.surfaces,
    }))
    .toSorted((left, right) => right.lastSeen - left.lastSeen);

export const leaseText = (msLeft: number): string => {
  if (msLeft <= 0) {
    return "expired";
  }

  const seconds = Math.ceil(msLeft / 1000);

  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

export const taskRef = (id: string): string =>
  `T-${id.replaceAll("-", "").slice(-4).toUpperCase()}`;

export const titleOf = (message: MessageV): string => {
  const line = message.text.split("\n")[0] ?? "";

  return line.length > 120 ? `${line.slice(0, 117)}…` : line;
};

export const originOf = (message: MessageV): string | null => {
  if (message.origin !== "board" && message.origin !== "") {
    return message.origin;
  }

  return message.externals[0]?.provider ?? null;
};

export const glyph: Readonly<Record<TaskStateName, string>> = {
  blocked: "▲",
  canceled: "⊘",
  claimed: "▶",
  completed: "✓",
  failed: "✕",
  ready: "○",
  waiting: "◌",
};

export interface FeedRow {
  readonly at: number;
  readonly by: Actor;
  readonly channel: string | null;
  readonly seq: bigint;
  readonly summary: string;
  readonly threadId: string | null;
  readonly type: string;
}

const verbs: Partial<Readonly<Record<BoardEvent["type"], string>>> = {
  "channel.created": "created a channel",
  "integration.linked": "linked an integration",
  "label.set": "labelled",
  "message.deleted": "deleted a message",
  "message.edited": "edited",
  "reaction.added": "reacted",
  "task.assigned": "assigned",
  "task.blocked": "blocked",
  "task.canceled": "canceled",
  "task.claimed": "claimed",
  "task.completed": "completed",
  "task.created": "opened a task",
  "task.expired": "lease ran out on",
  "task.failed": "failed",
  "task.ready": "is ready:",
  "task.released": "released",
  "task.reopened": "reopened",
  "task.unblocked": "unblocked",
};

const eventChannelOf = (
  event: BoardEvent,
  message: MessageV | undefined
): string | null => {
  if ("channel" in event) {
    return event.channel;
  }

  if ("path" in event) {
    return event.path;
  }

  return message?.channel ?? null;
};

const subjectOf = (view: BoardView, message: MessageV): string =>
  view.tasks[message.id] === undefined
    ? ` “${titleOf(message)}”`
    : ` ${taskRef(message.id)} ${titleOf(message)}`;

const extraOf = (event: BoardEvent): string => {
  if (event.type === "reaction.added") {
    return ` ${event.emoji}`;
  }

  if (event.type === "label.set") {
    return ` ${event.key}=${event.value}`;
  }

  return event.type === "task.failed" || event.type === "task.blocked"
    ? ` — ${event.reason}`
    : "";
};

export const feedRow = (view: BoardView, event: BoardEvent): FeedRow | null => {
  if (
    event.type === "actor.seen" ||
    event.type === "task.renewed" ||
    event.type === "message.synced"
  ) {
    return null;
  }

  const messageId = "message" in event ? event.message : null;
  const message = messageId === null ? undefined : view.messages[messageId];

  const channel = eventChannelOf(event, message);

  const threadId = message === undefined ? null : (message.re ?? message.id);

  if (event.type === "message.posted") {
    return {
      at: event.at,
      by: event.by,
      channel: event.channel,
      seq: event.seq,
      summary: event.re === null ? event.text : `replied: ${event.text}`,
      threadId: event.re ?? event.message,
      type: event.type,
    };
  }

  const verb = verbs[event.type] ?? event.type;

  const subject = message === undefined ? "" : subjectOf(view, message);

  const extra = extraOf(event);

  return {
    at: event.at,
    by: event.by,
    channel,
    seq: event.seq,
    summary: `${verb}${extra}${subject}`,
    threadId,
    type: event.type,
  };
};
