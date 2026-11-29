import { Board, CurrentActor } from "@mighty-board/board";
import type {
  BoardEvent,
  EventFilter,
  MessageView,
  ThreadView,
} from "@mighty-board/board";
import { McpResourceNotFound } from "@mighty-board/capability/mcp-server";
import type {
  McpResourceContents,
  McpResourceDescriptor,
  McpResourceTemplate,
  McpResources,
} from "@mighty-board/capability/mcp-server";
import { Effect, Option, Stream } from "effect";

export const CHANNELS_URI = "board://channels";

export const TASKS_URI = "board://tasks";

const CHANNEL_PREFIX = `${CHANNELS_URI}/`;

const THREAD_PREFIX = "board://threads/";

const TASK_PREFIX = `${TASKS_URI}/`;

const JSON_MIME = "application/json";

const SUBSCRIPTION_WAIT_SECONDS = 25;

const THREAD_PAGE_LIMIT = 50;

export const channelUri = (path: string) =>
  `${CHANNEL_PREFIX}${encodeURI(path)}`;

export const threadUri = (id: string) => `${THREAD_PREFIX}${id}`;

export const taskUri = (id: string) => `${TASK_PREFIX}${id}`;

export const resourceTemplates: readonly McpResourceTemplate[] = [
  {
    description:
      "The latest threads in one channel or channel prefix, newest first.",
    mimeType: JSON_MIME,
    name: "channel-threads",
    title: "Channel threads",
    uriTemplate: `${CHANNEL_PREFIX}{+path}`,
  },
  {
    description: "One thread: the root message, its replies and task state.",
    mimeType: JSON_MIME,
    name: "thread",
    title: "Thread",
    uriTemplate: `${THREAD_PREFIX}{id}`,
  },
  {
    description: "One task: its message and queue state.",
    mimeType: JSON_MIME,
    name: "task",
    title: "Task",
    uriTemplate: `${TASK_PREFIX}{id}`,
  },
];

type Target =
  | { readonly kind: "channels" }
  | { readonly kind: "channel"; readonly path: string }
  | { readonly kind: "thread"; readonly id: string }
  | { readonly kind: "tasks" }
  | { readonly kind: "task"; readonly id: string };

const decoded = (raw: string): string | undefined => {
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
};

const targetOf = (uri: string): Target | undefined => {
  if (uri === CHANNELS_URI) {
    return { kind: "channels" };
  }

  if (uri === TASKS_URI) {
    return { kind: "tasks" };
  }

  const rest = (prefix: string) =>
    uri.startsWith(prefix) ? decoded(uri.slice(prefix.length)) : undefined;

  const path = rest(CHANNEL_PREFIX);
  const thread = rest(THREAD_PREFIX);
  const task = rest(TASK_PREFIX);

  if (path !== undefined && path !== "") {
    return { kind: "channel", path };
  }

  if (thread !== undefined && thread !== "") {
    return { id: thread, kind: "thread" };
  }

  if (task !== undefined && task !== "") {
    return { id: task, kind: "task" };
  }

  return undefined;
};

const json = (uri: string, text: string): readonly McpResourceContents[] => [
  { mimeType: JSON_MIME, text, uri },
];

const messageIn = (thread: ThreadView, id: string): MessageView | undefined =>
  [thread.root, ...thread.replies].find((message) => message.id === id);

const notFound = (uri: string) => new McpResourceNotFound({ uri });

const read = (uri: string) =>
  Effect.gen(function* readResource() {
    const board = yield* Board;
    const caller = yield* CurrentActor;
    const target = targetOf(uri);

    if (target === undefined) {
      return yield* notFound(uri);
    }

    const missing = () => notFound(uri);

    switch (target.kind) {
      case "channels": {
        const channels = yield* board
          .channelList(caller)
          .pipe(Effect.mapError(missing));

        return json(uri, JSON.stringify({ channels }));
      }

      case "channel": {
        const page = yield* board
          .threads(caller, {
            filter: { channel: target.path },
            limit: THREAD_PAGE_LIMIT,
          })
          .pipe(Effect.mapError(missing));

        return json(uri, JSON.stringify({ channel: target.path, ...page }));
      }

      case "thread": {
        const thread = yield* board
          .thread(caller, { id: target.id })
          .pipe(Effect.mapError(missing));

        return json(uri, JSON.stringify(thread));
      }

      case "tasks": {
        const page = yield* board
          .taskList(caller, { state: "open" })
          .pipe(Effect.mapError(missing));

        return json(uri, JSON.stringify(page));
      }

      case "task": {
        const thread = yield* board
          .thread(caller, { id: target.id })
          .pipe(Effect.mapError(missing));

        const message = messageIn(thread, target.id);

        if (message?.task === undefined || message.task === null) {
          return yield* notFound(uri);
        }

        return json(uri, JSON.stringify({ message, task: message.task }));
      }

      default: {
        return yield* notFound(uri);
      }
    }
  });

const list = () =>
  Effect.gen(function* listResources() {
    const board = yield* Board;
    const caller = yield* CurrentActor;

    const channels = yield* board
      .channelList(caller)
      .pipe(Effect.orElseSucceed(() => []));

    const fixed: readonly McpResourceDescriptor[] = [
      {
        description: "Every channel you can read, with thread counts.",
        mimeType: JSON_MIME,
        name: "channels",
        title: "Channels",
        uri: CHANNELS_URI,
      },
      {
        description: "Open tasks across the channels you can read.",
        mimeType: JSON_MIME,
        name: "tasks",
        title: "Open tasks",
        uri: TASKS_URI,
      },
    ];

    return [
      ...fixed,
      ...channels.map((channel): McpResourceDescriptor => ({
        description: `The latest threads in ${channel.path}.`,
        mimeType: JSON_MIME,
        name: `channel:${channel.path}`,
        title: channel.path,
        uri: channelUri(channel.path),
      })),
    ];
  });

const isTaskEvent = (event: BoardEvent) => event.type.startsWith("task.");

const threadIdsOf = (thread: ThreadView) =>
  new Set([thread.root.id, ...thread.replies.map((reply) => reply.id)]);

const noTicks: readonly undefined[] = [];

const oneTick: readonly undefined[] = [undefined];

interface Watch {
  readonly filter?: EventFilter;
  readonly initialIds?: ReadonlySet<string>;
  readonly touches: (event: BoardEvent, ids: ReadonlySet<string>) => boolean;
}

interface Position {
  readonly cursor: string;
  readonly ids: ReadonlySet<string>;
}

const subjectOf = (event: BoardEvent): string | undefined =>
  "message" in event ? event.message : undefined;

const relatedIds = (event: BoardEvent): readonly string[] =>
  event.type === "message.posted"
    ? [event.replyTo, event.re].flatMap((id) => (id === null ? [] : [id]))
    : [];

const watchStream = (
  watch: Watch
): Stream.Stream<void, never, Board | CurrentActor> =>
  Stream.unwrap(
    Effect.gen(function* watching() {
      const board = yield* Board;
      const caller = yield* CurrentActor;

      const anchor = yield* board
        .wait(caller, { timeoutSeconds: 0 })
        .pipe(Effect.option);

      if (Option.isNone(anchor)) {
        return Stream.empty;
      }

      return Stream.paginate(
        {
          cursor: anchor.value.cursor,
          ids: watch.initialIds ?? new Set<string>(),
        } satisfies Position,
        (position) =>
          board
            .wait(caller, {
              after: position.cursor,
              filter: watch.filter,
              timeoutSeconds: SUBSCRIPTION_WAIT_SECONDS,
            })
            .pipe(
              Effect.map((page) => {
                const ids = new Set(position.ids);
                let touched = false;

                for (const event of page.events) {
                  if (watch.touches(event, ids)) {
                    touched = true;
                    const subject = subjectOf(event);

                    if (subject !== undefined) {
                      ids.add(subject);
                    }
                  }
                }

                const ticks = touched ? oneTick : noTicks;
                const next: Position = { cursor: page.cursor, ids };

                return [ticks, Option.some(next)] as const;
              }),
              Effect.orElseSucceed(
                () => [noTicks, Option.none<Position>()] as const
              )
            )
      );
    })
  );

const watchOf = (target: Target) =>
  Effect.gen(function* watchTarget() {
    const board = yield* Board;
    const caller = yield* CurrentActor;

    switch (target.kind) {
      case "channels": {
        return {
          touches: (event: BoardEvent) =>
            event.type === "channel.created" || event.type === "message.posted",
        } satisfies Watch;
      }

      case "channel": {
        return {
          filter: { channel: target.path },
          touches: () => true,
        } satisfies Watch;
      }

      case "tasks": {
        return { touches: isTaskEvent } satisfies Watch;
      }

      case "task": {
        return {
          touches: (event: BoardEvent) =>
            isTaskEvent(event) && subjectOf(event) === target.id,
        } satisfies Watch;
      }

      case "thread": {
        const thread = yield* board.thread(caller, { id: target.id });

        return {
          filter: { channel: thread.root.channel },
          initialIds: threadIdsOf(thread),
          touches: (event: BoardEvent, ids: ReadonlySet<string>) => {
            const subject = subjectOf(event);

            return (
              (subject !== undefined && ids.has(subject)) ||
              relatedIds(event).some((id) => ids.has(id))
            );
          },
        } satisfies Watch;
      }

      default: {
        return yield* Effect.fail("unwatchable");
      }
    }
  });

const subscribe = (
  uri: string
): Stream.Stream<void, never, Board | CurrentActor> => {
  const target = targetOf(uri);

  return target === undefined
    ? Stream.empty
    : Stream.unwrap(
        watchOf(target).pipe(
          Effect.map(watchStream),
          Effect.orElseSucceed(() => Stream.empty)
        )
      );
};

export const boardResources: McpResources<Board | CurrentActor> = {
  list,
  read,
  subscribe,
  templates: resourceTemplates,
};
