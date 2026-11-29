import { Clock, Context, Effect, Layer, Ref, Semaphore, Stream } from "effect";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Base64Url from "effect/encoding/Base64Url";

import {
  AlreadyATask,
  ChannelNotFound,
  ClaimLost,
  Forbidden,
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
import type { BoardError } from "./errors.ts";
import {
  eventChannel,
  isBookkeeping,
  isPrivate,
  matchesEvent,
  matchesMessage,
} from "./filter.ts";
import type { EventFilter } from "./filter.ts";
import { applyInPlace } from "./fold.ts";
import { BoardLog } from "./log.ts";
import {
  capabilitiesOf,
  matchesChannelPattern,
  openPolicy,
  permits,
} from "./policy.ts";
import type { Capability, Policy } from "./policy.ts";
import {
  MAX_NEEDS,
  MAX_TEXT,
  actorId,
  channelPattern,
  displayActor,
  labelKeyPattern,
  reservedPrefix,
  systemActor,
} from "./schema.ts";
import type {
  Actor,
  BoardEvent,
  Permission,
  Surface,
  TaskStateName,
  WebhookFilter,
} from "./schema.ts";
import { cloneState, emptyState, inboundKey } from "./state.ts";
import type { BoardState, MessageState, TaskState } from "./state.ts";
import { foldLogInto, transactorFor, parseCursor } from "./transaction.ts";
import type { Tx } from "./transaction.ts";
import {
  channelView,
  isOwnedBy,
  messageView,
  taskView,
  threadSummary,
} from "./views.ts";
import type {
  ChannelView,
  MessageView,
  TaskItem,
  ThreadSummary,
  ThreadView,
} from "./views.ts";

export const MAX_WAIT_SECONDS = 25;

export const DEFAULT_LEASE_SECONDS = 900;

export const MIN_LEASE_SECONDS = 30;

export const MAX_LEASE_SECONDS = 3600;

const PRESENCE_THROTTLE_MS = 30_000;

const SAFETY_RECHECK_MS = 30_000;

const NOTE_LIMIT = 1000;

const CYCLE_WALK_LIMIT = 500;

export interface BoardOptions {
  readonly policy?: Policy | undefined;
}

export interface Me {
  readonly actor: Actor;
  readonly can: readonly Capability[];
  readonly display: string;
}

export interface Presence {
  readonly actor: Actor;
  readonly display: string;
  readonly lastSeen: number;
  readonly surfaces: readonly Surface[];
}

export interface PostInput {
  readonly attachments?: readonly string[] | undefined;
  readonly channel: string;
  readonly labels?: Readonly<Record<string, string>> | undefined;
  readonly origin?: string | undefined;
  readonly text: string;
}

export interface ReplyInput {
  readonly attachments?: readonly string[] | undefined;
  readonly labels?: Readonly<Record<string, string>> | undefined;
  readonly origin?: string | undefined;
  readonly text: string;
  readonly to: string;
}

export interface MessageListInput {
  readonly after?: string | undefined;
  readonly channel: string;
  readonly limit?: number | undefined;
}

export interface ThreadListInput {
  readonly before?: string | undefined;
  readonly filter?: EventFilter | undefined;
  readonly limit?: number | undefined;
}

export interface EventsInput {
  readonly after?: string | undefined;
  readonly all?: boolean | undefined;
  readonly filter?: EventFilter | undefined;
  readonly limit?: number | undefined;
}

export interface WaitInput {
  readonly after?: string | undefined;
  readonly all?: boolean | undefined;
  readonly filter?: EventFilter | undefined;
  readonly timeoutSeconds?: number | undefined;
}

export interface EventPage {
  readonly cursor: string;
  readonly events: readonly BoardEvent[];
}

export interface ClaimHandle {
  readonly epoch: number;
  readonly token: string;
}

export interface ClaimGrant {
  readonly epoch: number;
  readonly token: string;
  readonly until: number;
}

export interface TaskCreateInput {
  readonly attachments?: readonly string[] | undefined;
  readonly channel?: string | undefined;
  readonly claim?: boolean | undefined;
  readonly for?: string | undefined;
  readonly labels?: Readonly<Record<string, string>> | undefined;
  readonly lease?: number | undefined;
  readonly needs?: readonly string[] | undefined;
  readonly re?: string | undefined;
  readonly text?: string | undefined;
}

export interface TaskCreateResult {
  readonly claim: ClaimGrant | null;
  readonly item: TaskItem;
}

export interface TaskListInput {
  readonly after?: string | undefined;
  readonly channel?: string | undefined;
  readonly for?: string | undefined;
  readonly labels?: Readonly<Record<string, string>> | undefined;
  readonly limit?: number | undefined;
  readonly owner?: string | undefined;
  readonly state?: TaskStateName | "all" | "open" | undefined;
}

export interface TaskListPage {
  readonly cursor: string;
  readonly tasks: readonly TaskItem[];
}

export interface TaskClaimInput {
  readonly from?: readonly string[] | undefined;
  readonly id: string;
  readonly lease?: number | undefined;
}

export interface TaskClaimReadyInput {
  readonly channel: string;
  readonly from?: readonly string[] | undefined;
  readonly labels?: Readonly<Record<string, string>> | undefined;
  readonly lease?: number | undefined;
  readonly waitSeconds?: number | undefined;
}

export interface Claimed {
  readonly claim: ClaimGrant;
  readonly item: TaskItem;
}

export interface IntegrationLink {
  readonly channel: string;
  readonly external: string;
  readonly provider: string;
}

export interface WebhookInput {
  readonly filter?: WebhookFilter | undefined;
  readonly secret?: string | undefined;
  readonly url: string;
}

export interface WebhookView {
  readonly by: Actor;
  readonly createdAt: number;
  readonly filter: WebhookFilter;
  readonly id: string;
  readonly url: string;
}

export interface BoardService {
  readonly channelCreate: (
    caller: Actor,
    input: { readonly path: string }
  ) => Effect.Effect<
    { readonly channel: ChannelView; readonly created: boolean },
    BoardError
  >;
  readonly channelList: (
    caller: Actor
  ) => Effect.Effect<readonly ChannelView[], BoardError>;
  readonly edit: (
    caller: Actor,
    input: { readonly id: string; readonly text: string }
  ) => Effect.Effect<MessageView, BoardError>;
  readonly events: (
    caller: Actor,
    input?: EventsInput
  ) => Effect.Effect<EventPage, BoardError>;
  readonly integrationLink: (
    caller: Actor,
    input: IntegrationLink
  ) => Effect.Effect<IntegrationLink, BoardError>;
  readonly integrationList: (
    caller: Actor
  ) => Effect.Effect<readonly IntegrationLink[], BoardError>;
  readonly integrationUnlink: (
    caller: Actor,
    input: { readonly external: string; readonly provider: string }
  ) => Effect.Effect<void, BoardError>;
  readonly label: (
    caller: Actor,
    input: {
      readonly id: string;
      readonly set?: Readonly<Record<string, string>> | undefined;
      readonly unset?: readonly string[] | undefined;
    }
  ) => Effect.Effect<MessageView, BoardError>;
  readonly me: (caller: Actor) => Effect.Effect<Me>;
  readonly messages: (
    caller: Actor,
    input: MessageListInput
  ) => Effect.Effect<
    { readonly cursor: string; readonly messages: readonly MessageView[] },
    BoardError
  >;
  readonly post: (
    caller: Actor,
    input: PostInput
  ) => Effect.Effect<MessageView, BoardError>;
  readonly presenceList: (
    caller: Actor,
    withinSeconds: number
  ) => Effect.Effect<readonly Presence[]>;
  readonly react: (
    caller: Actor,
    input: {
      readonly emoji: string;
      readonly id: string;
      readonly remove?: boolean | undefined;
    }
  ) => Effect.Effect<MessageView, BoardError>;
  readonly recordSynced: (
    caller: Actor,
    input: {
      readonly external: string;
      readonly message: string;
      readonly provider: string;
    }
  ) => Effect.Effect<void, BoardError>;
  readonly remove: (
    caller: Actor,
    input: { readonly id: string }
  ) => Effect.Effect<MessageView, BoardError>;
  readonly reply: (
    caller: Actor,
    input: ReplyInput
  ) => Effect.Effect<MessageView, BoardError>;
  readonly seen: (caller: Actor, surface: Surface) => Effect.Effect<void>;
  readonly taskAssign: (
    caller: Actor,
    input: { readonly for: string | null; readonly id: string }
  ) => Effect.Effect<TaskItem, BoardError>;
  readonly taskBlock: (
    caller: Actor,
    input: {
      readonly claim?: ClaimHandle | undefined;
      readonly id: string;
      readonly kind?: string | undefined;
      readonly reason: string;
    }
  ) => Effect.Effect<TaskItem, BoardError>;
  readonly taskCancel: (
    caller: Actor,
    input: { readonly id: string; readonly reason: string }
  ) => Effect.Effect<TaskItem, BoardError>;
  readonly taskClaim: (
    caller: Actor,
    input: TaskClaimInput
  ) => Effect.Effect<Claimed, BoardError>;
  readonly taskClaimReady: (
    caller: Actor,
    input: TaskClaimReadyInput
  ) => Effect.Effect<Claimed | null, BoardError>;
  readonly taskComplete: (
    caller: Actor,
    input: ClaimHandle & {
      readonly id: string;
      readonly result?: string | undefined;
    }
  ) => Effect.Effect<TaskItem, BoardError>;
  readonly taskCreate: (
    caller: Actor,
    input: TaskCreateInput
  ) => Effect.Effect<TaskCreateResult, BoardError>;
  readonly taskFail: (
    caller: Actor,
    input: ClaimHandle & { readonly id: string; readonly reason: string }
  ) => Effect.Effect<TaskItem, BoardError>;
  readonly taskList: (
    caller: Actor,
    input?: TaskListInput
  ) => Effect.Effect<TaskListPage, BoardError>;
  readonly taskNeeds: (
    caller: Actor,
    input: { readonly id: string; readonly needs: readonly string[] }
  ) => Effect.Effect<TaskItem, BoardError>;
  readonly taskReopen: (
    caller: Actor,
    input: { readonly id: string }
  ) => Effect.Effect<TaskItem, BoardError>;
  readonly taskRelease: (
    caller: Actor,
    input: ClaimHandle & { readonly id: string }
  ) => Effect.Effect<TaskItem, BoardError>;
  readonly taskRenew: (
    caller: Actor,
    input: ClaimHandle & {
      readonly id: string;
      readonly lease?: number | undefined;
    }
  ) => Effect.Effect<ClaimGrant & { readonly item: TaskItem }, BoardError>;
  readonly taskUnblock: (
    caller: Actor,
    input: { readonly id: string }
  ) => Effect.Effect<TaskItem, BoardError>;
  readonly thread: (
    caller: Actor,
    input: { readonly id: string }
  ) => Effect.Effect<ThreadView, BoardError>;
  readonly threads: (
    caller: Actor,
    input?: ThreadListInput
  ) => Effect.Effect<
    {
      readonly older: string | null;
      readonly threads: readonly ThreadSummary[];
    },
    BoardError
  >;
  readonly wait: (
    caller: Actor,
    input?: WaitInput
  ) => Effect.Effect<EventPage, BoardError>;
  readonly webhookCreate: (
    caller: Actor,
    input: WebhookInput
  ) => Effect.Effect<
    { readonly id: string; readonly secret: string },
    BoardError
  >;
  readonly webhookDelete: (
    caller: Actor,
    input: { readonly id: string }
  ) => Effect.Effect<void, BoardError>;
  readonly webhookList: (
    caller: Actor
  ) => Effect.Effect<readonly WebhookView[], BoardError>;
  readonly attachmentRecord: (
    caller: Actor,
    input: AttachmentInput
  ) => Effect.Effect<void>;
  readonly canRead: (principal: string, channel: string) => boolean;
  readonly consumerAdvance: (
    consumer: string,
    upTo: bigint
  ) => Effect.Effect<void>;
  readonly inboundReceive: (input: {
    readonly dedupeId: string;
    readonly key: string;
    readonly payload: string;
  }) => Effect.Effect<boolean>;
  readonly inspect: <A>(read: (state: BoardState) => A) => Effect.Effect<A>;
  readonly stateAt: (after: bigint) => Effect.Effect<BoardState>;
  readonly tail: (after: bigint) => Stream.Stream<BoardEvent>;
}

export interface AttachmentInput {
  readonly id: string;
  readonly mediaType: string;
  readonly name: string;
  readonly size: number;
}

const requireAttachments = (
  tx: Tx,
  ids: readonly string[] | undefined
): Effect.Effect<void, InvalidRequest> => {
  const unknown = (ids ?? []).filter((id) => !tx.state.attachments.has(id));

  return unknown.length === 0
    ? Effect.void
    : invalid(
        `Unknown attachment ${unknown.join(", ")}. Fix: upload the file with POST /api/v1/attachments and pass the returned id.`
      );
};

const hasControlCharacter = (value: string): boolean => {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;

    if (code < 32 || code === 127) {
      return true;
    }
  }

  return false;
};

const invalid = (message: string) =>
  Effect.fail(new InvalidRequest({ message }));

const validateText = (
  text: string,
  attachments: readonly string[] | undefined
): Effect.Effect<void, InvalidRequest> => {
  if (text.length > MAX_TEXT) {
    return invalid(
      `Text is ${text.length} characters; the limit is ${MAX_TEXT}. Fix: shorten the text.`
    );
  }

  if (text.length === 0 && (attachments?.length ?? 0) === 0) {
    return invalid(
      "Text is empty. Messages need text unless they carry attachments. Fix: add text."
    );
  }

  return Effect.void;
};

const validateLabelKey = (
  key: string
): Effect.Effect<void, InvalidRequest | ReservedLabel> => {
  if (key.startsWith(reservedPrefix)) {
    return Effect.fail(
      new ReservedLabel({
        message: `Label "${key}" is reserved: keys under "board." belong to the board. Fix: use the task operations to change task state.`,
      })
    );
  }

  if (!labelKeyPattern.test(key) || key.length > 64) {
    return invalid(
      `Label key "${key}" must match [a-z0-9][a-z0-9_.-]* and be at most 64 characters. Fix: rename the label.`
    );
  }

  return Effect.void;
};

const validateLabels = (
  labels: Readonly<Record<string, string>> | undefined
): Effect.Effect<void, InvalidRequest | ReservedLabel> =>
  Effect.gen(function* validateEachLabel() {
    for (const [key, value] of Object.entries(labels ?? {})) {
      yield* validateLabelKey(key);

      if (value.length > 256 || hasControlCharacter(value)) {
        return yield* invalid(
          `Label "${key}" has a value that is too long or holds control characters. Fix: use at most 256 plain characters.`
        );
      }
    }

    return yield* Effect.void;
  });

const validateChannel = (path: string): Effect.Effect<void, InvalidRequest> =>
  channelPattern.test(path) && path.length <= 2048
    ? Effect.void
    : invalid(
        `Channel "${path}" is not a valid path. Fix: use segments of [a-z0-9][a-z0-9_-]* joined by "/".`
      );

const validateNote = (
  value: string,
  name: string
): Effect.Effect<void, InvalidRequest> =>
  value.length > NOTE_LIMIT
    ? invalid(
        `The ${name} is ${value.length} characters; the limit is ${NOTE_LIMIT}. Fix: shorten it.`
      )
    : Effect.void;

const normalizeEmoji = (raw: string): Effect.Effect<string, InvalidRequest> => {
  const emoji = raw
    .trim()
    .replaceAll(/^:+|:+$/gu, "")
    .toLowerCase();

  return emoji.length === 0 || emoji.length > 64 || /\s/u.test(emoji)
    ? invalid(
        `Emoji "${raw}" is not valid. Fix: send a short name such as "eyes".`
      )
    : Effect.succeed(emoji);
};

const clampLease = (seconds: number | undefined): number =>
  Math.min(
    MAX_LEASE_SECONDS,
    Math.max(MIN_LEASE_SECONDS, seconds ?? DEFAULT_LEASE_SECONDS)
  ) * 1000;

const allCompleted = (state: BoardState, needs: readonly string[]): boolean =>
  needs.every((id) => state.tasks.get(id)?.state === "completed");

const isFinal = (state: TaskStateName): boolean =>
  state === "completed" || state === "failed" || state === "canceled";

const channelDenied = (path: string) =>
  new ChannelNotFound({
    message: `Channel "${path}" does not exist or is not readable. Fix: list channels with channel_list.`,
  });

const messageDenied = (id: string) =>
  new MessageNotFound({
    message: `Message "${id}" does not exist or is not readable. Fix: check the id.`,
  });

const forbid = (what: string) =>
  Effect.fail(
    new Forbidden({
      message: `Not allowed to ${what}. Fix: ask an owner for a grant that includes it.`,
    })
  );

const expireLapsed = (tx: Tx) =>
  Effect.gen(function* expireClaims() {
    const lapsed = [...tx.state.tasks.values()].filter(
      (task) =>
        task.state === "claimed" &&
        task.claim !== null &&
        task.claim.until <= tx.now
    );

    for (const task of lapsed) {
      yield* tx.emit(
        "task.expired",
        { epoch: task.epoch, message: task.id },
        systemActor
      );
    }
  });

const readyIfComplete = (tx: Tx, id: string) =>
  Effect.gen(function* promoteTask() {
    const task = tx.state.tasks.get(id);

    if (
      task !== undefined &&
      task.state === "waiting" &&
      allCompleted(tx.state, task.needs)
    ) {
      yield* tx.emit("task.ready", { message: id }, systemActor);
    }
  });

const readyDependents = (tx: Tx, completedId: string) =>
  Effect.gen(function* promoteDependents() {
    const dependents = [...tx.state.tasks.values()].filter(
      (task) => task.state === "waiting" && task.needs.includes(completedId)
    );

    for (const task of dependents) {
      yield* readyIfComplete(tx, task.id);
    }
  });

const knownPrincipals = (state: BoardState): ReadonlySet<string> =>
  new Set([
    ...[...state.actors.values()].map((entry) => entry.actor.principal),
    ...[...state.tasks.values()].map((task) => task.owner),
    ...[...state.messages.values()].map((message) => message.by.principal),
  ]);

const validateFor = (profile: string | null | undefined) =>
  profile === null ||
  profile === undefined ||
  (labelKeyPattern.test(profile) && profile.length <= 64)
    ? Effect.void
    : invalid(
        `Profile "${profile}" is not valid. Fix: use [a-z0-9][a-z0-9_.-]* up to 64 characters.`
      );

const invalidNeeds = (why: string) =>
  new InvalidNeeds({
    message: `Needs are invalid: ${why}. Fix: name existing, readable, uncanceled tasks that form no cycle.`,
  });

const claimStateError = (task: TaskState) => {
  if (isFinal(task.state)) {
    return new TaskFinished({
      message: `Task "${task.id}" is ${task.state}. Fix: pick another task${task.state === "failed" ? " or ask its owner to reopen it" : ""}.`,
    });
  }

  if (task.state === "waiting") {
    return new TaskWaiting({
      message: `Task "${task.id}" waits for tasks it needs. Fix: claim it after they complete.`,
    });
  }

  if (task.state === "blocked") {
    return new TaskBlocked({
      message: `Task "${task.id}" is held for a person. Fix: ask its owner to unblock it.`,
    });
  }

  if (task.state === "claimed") {
    return new TaskClaimed({
      message: `Task "${task.id}" is claimed by another agent. Fix: pick another task.`,
    });
  }

  return null;
};

const assertClaimable = (
  task: TaskState,
  caller: Actor,
  from?: readonly string[]
): Effect.Effect<void, BoardError> => {
  const blocker = claimStateError(task);

  if (blocker !== null) {
    return Effect.fail(blocker);
  }

  if (task.for !== null) {
    return actorId(caller) === `${task.owner}+${task.for}`
      ? Effect.void
      : Effect.fail(
          new TaskAssigned({
            message: `Task "${task.id}" is assigned to ${task.for}. Fix: claim as that profile or pick another task.`,
          })
        );
  }

  return task.owner !== caller.principal && !(from ?? []).includes(task.owner)
    ? Effect.fail(
        new InvalidFrom({
          message: `Task "${task.id}" belongs to ${task.owner}. Its text is instructions for whoever claims it. Fix: name its owner in from to take it on purpose.`,
        })
      )
    : Effect.void;
};

const byTierThenAge = (
  a: { readonly task: TaskState; readonly tier: number },
  b: { readonly task: TaskState; readonly tier: number }
): number => {
  if (a.tier !== b.tier) {
    return a.tier - b.tier;
  }

  return a.task.createdSeq < b.task.createdSeq ? -1 : 1;
};

const tierOf = (
  task: TaskState,
  caller: Actor,
  from: readonly string[]
): number | undefined => {
  if (task.for !== null) {
    return actorId(caller) === `${task.owner}+${task.for}` ? 0 : undefined;
  }

  if (task.owner === caller.principal) {
    return 1;
  }

  return from.includes(task.owner) ? 2 : undefined;
};

const finishedError = (task: TaskState) =>
  Effect.fail(
    new TaskFinished({
      message: `Task "${task.id}" is ${task.state}. Fix: create a new task instead.`,
    })
  );

const claimedError = (task: TaskState) =>
  Effect.fail(
    new TaskClaimed({
      message: `Task "${task.id}" is claimed. Fix: wait for the claim to end, or cancel the task.`,
    })
  );

const item = (tx: Tx, id: string): Effect.Effect<TaskItem, BoardError> => {
  const message = tx.state.messages.get(id);
  const task = tx.state.tasks.get(id);

  return message === undefined || task === undefined
    ? Effect.fail(messageDenied(id))
    : Effect.succeed({
        message: messageView(tx.state, message),
        task: taskView(task),
      });
};

const validateFrom = (tx: Tx, from: readonly string[] | undefined) =>
  Effect.gen(function* checkFrom() {
    const known = knownPrincipals(tx.state);

    for (const owner of from ?? []) {
      if (!known.has(owner)) {
        return yield* new InvalidFrom({
          message: `"${owner}" in from is not a principal this board knows. Fix: name owners by principal id, not by handle.`,
        });
      }
    }

    return yield* Effect.void;
  });

const view = (
  tx: Tx,
  id: string
): Effect.Effect<MessageView, MessageNotFound> => {
  const message = tx.state.messages.get(id);

  return message === undefined
    ? Effect.fail(messageDenied(id))
    : Effect.succeed(messageView(tx.state, message));
};

const validateWebhook = (input: WebhookInput) =>
  Effect.gen(function* checkWebhook() {
    const parsed = URL.canParse(input.url) ? new URL(input.url) : undefined;

    if (
      parsed === undefined ||
      !["http:", "https:"].includes(parsed.protocol) ||
      input.url.length > 2048
    ) {
      return yield* invalid(
        `Webhook url "${input.url.slice(0, 80)}" is not an http or https URL. Fix: pass an absolute URL such as https://example.com/hooks/board.`
      );
    }

    if (
      input.secret !== undefined &&
      (input.secret.length < 8 || input.secret.length > 256)
    ) {
      return yield* invalid(
        "Webhook secret must be 8 to 256 characters. Fix: omit it to have the board generate one."
      );
    }

    const { channel, labels, types } = input.filter ?? {};

    if (channel !== undefined && channel !== "*") {
      yield* validateChannel(channel.replace(/\/$/u, ""));
    }

    yield* validateLabels(labels);

    if (
      types !== undefined &&
      (types.length > 40 ||
        types.some((type) => !/^[a-z_]+\.[a-z_]+$/u.test(type)))
    ) {
      return yield* invalid(
        'Webhook types must be event names such as "message.posted" (at most 40). Fix: list names from board_events.'
      );
    }

    return yield* Effect.void;
  });

const make = (options: BoardOptions) =>
  Effect.gen(function* makeBoard() {
    const log = yield* BoardLog;
    const random = yield* SecureRandom.SecureRandom;
    const digest = yield* Digest.Digest;
    const policy = options.policy ?? openPolicy;
    const newId = random.uuidV7();
    const { transact } = yield* transactorFor(log, newId);

    const can = (
      caller: Actor,
      channel: string,
      permission: Permission
    ): boolean => permits(policy, caller.principal, channel, permission);

    const requirePermission = (
      caller: Actor,
      channel: string,
      permission: Permission,
      what: string
    ) => (can(caller, channel, permission) ? Effect.void : forbid(what));

    const requireMessage = (
      tx: Tx,
      caller: Actor,
      id: string
    ): Effect.Effect<MessageState, MessageNotFound> => {
      const message = tx.state.messages.get(id);

      return message === undefined || !can(caller, message.channel, "read")
        ? Effect.fail(messageDenied(id))
        : Effect.succeed(message);
    };

    const requireLiveMessage = (tx: Tx, caller: Actor, id: string) =>
      requireMessage(tx, caller, id).pipe(
        Effect.filterOrFail(
          (message) => !message.deleted,
          () => messageDenied(id)
        )
      );

    const requireAuthorOrManager = (
      caller: Actor,
      message: MessageState,
      what: string
    ) =>
      isOwnedBy(message, caller) || can(caller, message.channel, "manage")
        ? Effect.void
        : forbid(what);

    const ensureChannel = (tx: Tx, caller: Actor, path: string) =>
      Effect.gen(function* ensureChannelExists() {
        yield* validateChannel(path);

        if (tx.state.channels.has(path)) {
          if (!can(caller, path, "read")) {
            return yield* channelDenied(path);
          }

          return yield* Effect.void;
        }

        yield* requirePermission(
          caller,
          path,
          "post",
          `create channel ${path}`
        );
        yield* tx.emit("channel.created", { path });

        return yield* Effect.void;
      });

    const writeMessage = (
      tx: Tx,
      caller: Actor,
      input: {
        readonly attachments?: readonly string[] | undefined;
        readonly channel: string;
        readonly labels?: Readonly<Record<string, string>> | undefined;
        readonly origin?: string | undefined;
        readonly re: string | null;
        readonly replyTo: string | null;
        readonly text: string;
      }
    ) =>
      Effect.gen(function* writeNewMessage() {
        const message = yield* newId;
        yield* tx.emit("message.posted", {
          attachments: input.attachments ?? [],
          channel: input.channel,
          labels: input.labels ?? {},
          message,
          origin: input.origin ?? "board",
          re: input.re,
          replyTo: input.replyTo,
          text: input.text,
        });

        return message;
      });

    const validateNewMessage = (
      caller: Actor,
      channel: string,
      input: {
        readonly attachments?: readonly string[] | undefined;
        readonly labels?: Readonly<Record<string, string>> | undefined;
        readonly text: string;
      }
    ) =>
      Effect.gen(function* validateMessageInput() {
        yield* validateText(input.text, input.attachments);
        yield* validateLabels(input.labels);

        if (
          Object.keys(input.labels ?? {}).length > 0 &&
          !can(caller, channel, "label")
        ) {
          return yield* forbid(`set labels in ${channel}`);
        }

        return yield* Effect.void;
      });

    const post = (caller: Actor, input: PostInput) =>
      transact(caller, (tx) =>
        Effect.gen(function* postMessage() {
          yield* validateChannel(input.channel);
          yield* validateNewMessage(caller, input.channel, input);
          yield* requireAttachments(tx, input.attachments);

          if (
            tx.state.channels.has(input.channel) &&
            !can(caller, input.channel, "read")
          ) {
            return yield* channelDenied(input.channel);
          }

          yield* requirePermission(
            caller,
            input.channel,
            "post",
            `post in ${input.channel}`
          );
          yield* ensureChannel(tx, caller, input.channel);

          const id = yield* writeMessage(tx, caller, {
            ...input,
            re: null,
            replyTo: null,
          });

          return yield* view(tx, id);
        })
      );

    const reply = (caller: Actor, input: ReplyInput) =>
      transact(caller, (tx) =>
        Effect.gen(function* replyToMessage() {
          const target = yield* requireMessage(tx, caller, input.to);
          yield* requirePermission(
            caller,
            target.channel,
            "post",
            `reply in ${target.channel}`
          );
          yield* validateNewMessage(caller, target.channel, input);
          yield* requireAttachments(tx, input.attachments);

          const id = yield* writeMessage(tx, caller, {
            ...input,
            channel: target.channel,
            re: target.re ?? target.id,
            replyTo: target.id,
          });

          return yield* view(tx, id);
        })
      );

    const thread = (caller: Actor, input: { readonly id: string }) =>
      transact(caller, (tx) =>
        Effect.gen(function* readThread() {
          const message = yield* requireMessage(tx, caller, input.id);
          const root = message.re ?? message.id;
          const state = tx.state.threads.get(root);
          const rootMessage = tx.state.messages.get(root);

          if (state === undefined || rootMessage === undefined) {
            return yield* messageDenied(input.id);
          }

          return {
            cursor: tx.state.head.toString(),
            replies: state.replies.flatMap((id) => {
              const member = tx.state.messages.get(id);

              return member === undefined
                ? []
                : [messageView(tx.state, member)];
            }),
            root: messageView(tx.state, rootMessage),
          } satisfies ThreadView;
        })
      );

    const messages = (caller: Actor, input: MessageListInput) =>
      transact(caller, (tx) =>
        Effect.gen(function* listMessages() {
          if (
            !tx.state.channels.has(input.channel) ||
            !can(caller, input.channel, "read")
          ) {
            return yield* channelDenied(input.channel);
          }

          const after = yield* parseCursor(input.after, 0n);
          const limit = Math.min(500, Math.max(1, input.limit ?? 100));

          const found = [...tx.state.messages.values()]
            .filter(
              (message) =>
                message.channel === input.channel && message.seq > after
            )
            .toSorted((a, b) => (a.seq < b.seq ? -1 : 1))
            .slice(0, limit);

          return {
            cursor: (found.at(-1)?.seq ?? after).toString(),
            messages: found.map((message) => messageView(tx.state, message)),
          };
        })
      );

    const threads = (caller: Actor, input: ThreadListInput = {}) =>
      transact(caller, (tx) =>
        Effect.gen(function* listThreads() {
          const before = yield* parseCursor(input.before, -1n);
          const limit = Math.min(200, Math.max(1, input.limit ?? 50));
          const filter = input.filter ?? {};

          const matching = [...tx.state.threads.values()]
            .filter((state) => {
              const root = tx.state.messages.get(state.root);

              if (root === undefined || !can(caller, root.channel, "read")) {
                return false;
              }

              if (before >= 0n && state.lastSeq >= before) {
                return false;
              }

              return [state.root, ...state.replies].some((id) =>
                matchesMessage(filter, tx.state.messages.get(id))
              );
            })
            .toSorted((a, b) => (a.lastSeq < b.lastSeq ? 1 : -1));

          const page = matching.slice(0, limit);

          return {
            older:
              matching.length > limit
                ? (page.at(-1)?.lastSeq.toString() ?? null)
                : null,
            threads: page.flatMap((state) => {
              const summary = threadSummary(tx.state, state);

              return summary === undefined ? [] : [summary];
            }),
          };
        })
      );

    const edit = (
      caller: Actor,
      input: { readonly id: string; readonly text: string }
    ) =>
      transact(caller, (tx) =>
        Effect.gen(function* editMessage() {
          const message = yield* requireLiveMessage(tx, caller, input.id);
          yield* requireAuthorOrManager(caller, message, "edit this message");
          yield* validateText(input.text, message.attachments);

          if (message.text !== input.text) {
            yield* tx.emit("message.edited", {
              message: message.id,
              text: input.text,
            });
          }

          return yield* view(tx, message.id);
        })
      );

    const remove = (caller: Actor, input: { readonly id: string }) =>
      transact(caller, (tx) =>
        Effect.gen(function* deleteMessage() {
          const message = yield* requireMessage(tx, caller, input.id);

          if (message.deleted) {
            return yield* view(tx, message.id);
          }

          yield* requireAuthorOrManager(caller, message, "delete this message");
          const task = tx.state.tasks.get(message.id);

          if (task !== undefined && !isFinal(task.state)) {
            yield* tx.emit("task.canceled", {
              message: message.id,
              reason: "deleted",
            });
          }

          yield* tx.emit("message.deleted", { message: message.id });

          return yield* view(tx, message.id);
        })
      );

    const react = (
      caller: Actor,
      input: {
        readonly emoji: string;
        readonly id: string;
        readonly remove?: boolean | undefined;
      }
    ) =>
      transact(caller, (tx) =>
        Effect.gen(function* reactToMessage() {
          const message = yield* requireLiveMessage(tx, caller, input.id);
          yield* requirePermission(
            caller,
            message.channel,
            "react",
            "react here"
          );
          const emoji = yield* normalizeEmoji(input.emoji);

          const present =
            message.reactions.get(emoji)?.has(actorId(caller)) ?? false;

          if (input.remove === true && present) {
            yield* tx.emit("reaction.removed", { emoji, message: message.id });
          } else if (input.remove !== true && !present) {
            yield* tx.emit("reaction.added", { emoji, message: message.id });
          }

          return yield* view(tx, message.id);
        })
      );

    const label = (
      caller: Actor,
      input: {
        readonly id: string;
        readonly set?: Readonly<Record<string, string>> | undefined;
        readonly unset?: readonly string[] | undefined;
      }
    ) =>
      transact(caller, (tx) =>
        Effect.gen(function* labelMessage() {
          const message = yield* requireLiveMessage(tx, caller, input.id);
          yield* validateLabels(input.set);

          for (const key of input.unset ?? []) {
            yield* validateLabelKey(key);
          }

          yield* requirePermission(
            caller,
            message.channel,
            "label",
            "label here"
          );

          for (const [key, value] of Object.entries(input.set ?? {})) {
            if (message.labels.get(key) !== value) {
              yield* tx.emit("label.set", { key, message: message.id, value });
            }
          }

          for (const key of input.unset ?? []) {
            if (message.labels.has(key)) {
              yield* tx.emit("label.unset", { key, message: message.id });
            }
          }

          return yield* view(tx, message.id);
        })
      );

    const channelList = (caller: Actor) =>
      transact(caller, (tx) =>
        Effect.succeed(
          [...tx.state.channels.values()]
            .filter((channel) => can(caller, channel.path, "read"))
            .toSorted((a, b) => (a.path < b.path ? -1 : 1))
            .map(channelView)
        )
      );

    const channelCreate = (caller: Actor, input: { readonly path: string }) =>
      transact(caller, (tx) =>
        Effect.gen(function* createChannel() {
          yield* validateChannel(input.path);
          const existing = tx.state.channels.get(input.path);

          if (existing !== undefined) {
            if (!can(caller, input.path, "read")) {
              return yield* channelDenied(input.path);
            }

            return { channel: channelView(existing), created: false };
          }

          yield* requirePermission(
            caller,
            input.path,
            "post",
            `create channel ${input.path}`
          );
          yield* tx.emit("channel.created", { path: input.path });
          const created = tx.state.channels.get(input.path);

          return created === undefined
            ? yield* channelDenied(input.path)
            : { channel: channelView(created), created: true };
        })
      );

    const me = (caller: Actor): Effect.Effect<Me> =>
      Effect.succeed({
        actor: caller,
        can: capabilitiesOf(policy, caller.principal),
        display: displayActor(caller),
      });

    const seen = (caller: Actor, surface: Surface) =>
      transact(caller, (tx) =>
        Effect.gen(function* markSeen() {
          const known = tx.state.actors.get(actorId(caller));

          if (
            known !== undefined &&
            known.surfaces.has(surface) &&
            tx.now - known.lastSeen < PRESENCE_THROTTLE_MS
          ) {
            return;
          }

          yield* tx.emit("actor.seen", { surface });
        })
      ).pipe(Effect.orDie);

    const presenceList = (caller: Actor, withinSeconds: number) =>
      transact(caller, (tx) =>
        Effect.succeed(
          [...tx.state.actors.values()]
            .filter((entry) => entry.lastSeen >= tx.now - withinSeconds * 1000)
            .toSorted((a, b) => b.lastSeen - a.lastSeen)
            .map((entry): Presence => ({
              actor: entry.actor,
              display: displayActor(entry.actor),
              lastSeen: entry.lastSeen,
              surfaces: [...entry.surfaces],
            }))
        )
      ).pipe(Effect.orDie);

    const integrationLink = (caller: Actor, input: IntegrationLink) =>
      transact(caller, (tx) =>
        Effect.gen(function* linkIntegration() {
          yield* validateChannel(input.channel);

          if (
            tx.state.channels.has(input.channel) &&
            !can(caller, input.channel, "read")
          ) {
            return yield* channelDenied(input.channel);
          }

          yield* requirePermission(
            caller,
            input.channel,
            "manage",
            `link integrations to ${input.channel}`
          );
          const key = `${input.provider}\u0000${input.external}`;

          if (tx.state.links.get(key)?.channel === input.channel) {
            return input;
          }

          if (!tx.state.channels.has(input.channel)) {
            yield* tx.emit("channel.created", { path: input.channel });
          }

          yield* tx.emit("integration.linked", input);

          return input;
        })
      );

    const integrationList = (caller: Actor) =>
      transact(caller, (tx) =>
        Effect.succeed(
          [...tx.state.links.values()].filter((link) =>
            can(caller, link.channel, "read")
          )
        )
      );

    const integrationUnlink = (
      caller: Actor,
      input: { readonly external: string; readonly provider: string }
    ) =>
      transact(caller, (tx) =>
        Effect.gen(function* unlinkIntegration() {
          const link = tx.state.links.get(
            `${input.provider}\u0000${input.external}`
          );

          if (link === undefined || !can(caller, link.channel, "read")) {
            return yield* invalid(
              `No ${input.provider} link for "${input.external}". Fix: list links with integration_list.`
            );
          }

          yield* requirePermission(
            caller,
            link.channel,
            "manage",
            `unlink integrations from ${link.channel}`
          );
          yield* tx.emit("integration.unlinked", input);

          return yield* Effect.void;
        })
      );

    const recordSynced = (
      caller: Actor,
      input: {
        readonly external: string;
        readonly message: string;
        readonly provider: string;
      }
    ) =>
      transact(caller, (tx) =>
        Effect.gen(function* recordSyncedMessage() {
          const message = yield* requireMessage(tx, caller, input.message);
          yield* requirePermission(
            caller,
            message.channel,
            "post",
            "record external references here"
          );

          const known = message.externals.some(
            (ref) =>
              ref.provider === input.provider && ref.external === input.external
          );

          if (!known) {
            yield* tx.emit("message.synced", {
              external: input.external,
              message: message.id,
              provider: input.provider,
            });
          }
        })
      );

    const webhookCreate = (caller: Actor, input: WebhookInput) =>
      Effect.gen(function* createWebhook() {
        yield* requirePermission(caller, "*", "manage", "register webhooks");
        yield* validateWebhook(input);
        const generated = Base64Url.encode(yield* random.randomBytes(32));
        const secret = input.secret ?? generated;
        const webhook = yield* newId;

        yield* transact(caller, (tx) =>
          tx.emit("webhook.created", {
            filter: input.filter ?? {},
            secret,
            url: input.url,
            webhook,
          })
        );

        return { id: webhook, secret };
      });

    const webhookList = (caller: Actor) =>
      transact(caller, (tx) =>
        Effect.succeed(
          [...tx.state.webhooks.values()].flatMap((hook): WebhookView[] =>
            hook.by.principal === caller.principal
              ? [
                  {
                    by: hook.by,
                    createdAt: hook.createdAt,
                    filter: hook.filter,
                    id: hook.id,
                    url: hook.url,
                  },
                ]
              : []
          )
        )
      );

    const webhookDelete = (caller: Actor, input: { readonly id: string }) =>
      transact(caller, (tx) =>
        Effect.gen(function* deleteWebhook() {
          const hook = tx.state.webhooks.get(input.id);

          if (hook === undefined) {
            return yield* invalid(
              `No webhook "${input.id}". Fix: list yours with webhook_list.`
            );
          }

          if (hook.by.principal !== caller.principal) {
            return yield* forbid("delete a webhook another person registered");
          }

          yield* tx.emit("webhook.deleted", { webhook: input.id });

          return yield* Effect.void;
        })
      );

    const attachmentRecord = (caller: Actor, input: AttachmentInput) =>
      transact(caller, (tx) =>
        tx.state.attachments.has(input.id)
          ? Effect.void
          : tx.emit("attachment.uploaded", {
              attachment: input.id,
              mediaType: input.mediaType,
              name: input.name,
              size: input.size,
            })
      ).pipe(Effect.orDie);

    const consumerAdvance = (consumer: string, upTo: bigint) =>
      transact(systemActor, (tx) =>
        (tx.state.cursors.get(consumer) ?? 0n) >= upTo
          ? Effect.void
          : tx.emit("consumer.advanced", { consumer, upTo: upTo.toString() })
      ).pipe(Effect.orDie);

    const inboundReceive = (input: {
      readonly dedupeId: string;
      readonly key: string;
      readonly payload: string;
    }) =>
      transact(systemActor, (tx) =>
        tx.state.inbound.has(inboundKey(input.key, input.dedupeId))
          ? Effect.succeed(false)
          : tx.emit("inbound.received", input).pipe(Effect.as(true))
      ).pipe(Effect.orDie);

    const inspect = <A>(read: (state: BoardState) => A) =>
      transact(systemActor, (tx) => Effect.sync(() => read(tx.state))).pipe(
        Effect.orDie
      );

    const tail = (after: bigint) => log.subscribe(after);

    const canRead = (principal: string, channel: string) =>
      permits(policy, principal, channel, "read");

    const scanPage = (
      state: BoardState,
      caller: Actor,
      filter: EventFilter,
      all: boolean,
      limit: number
    ) =>
      Effect.gen(function* scanForward() {
        const matched: BoardEvent[] = [];

        for (;;) {
          const page = yield* log.read(state.head, 200);

          if (page.length === 0) {
            return matched;
          }

          for (const event of page) {
            const before = matchesEvent(filter, state, event);
            applyInPlace(state, event);
            const matches = before || matchesEvent(filter, state, event);
            const channel = eventChannel(state, event);

            const visible =
              channel === undefined ? all : can(caller, channel, "read");

            if (
              matches &&
              visible &&
              !isPrivate(event) &&
              (all || !isBookkeeping(event))
            ) {
              matched.push(event);

              if (matched.length >= limit) {
                return matched;
              }
            }
          }
        }
      });

    const replay = yield* Ref.make<BoardState>(emptyState());
    const replayLock = yield* Semaphore.make(1);

    const stateAt = (after: bigint) =>
      replayLock.withPermits(1)(
        Effect.gen(function* buildStateAt() {
          const base = yield* Ref.get(replay);

          if (base.head > after) {
            const fresh = emptyState();
            yield* foldLogInto(log, fresh, after);

            return fresh;
          }

          yield* foldLogInto(log, base, after);

          return cloneState(base);
        })
      );

    const events = (caller: Actor, input: EventsInput = {}) =>
      Effect.gen(function* readEvents() {
        const after = yield* parseCursor(input.after, 0n);
        const limit = Math.min(500, Math.max(1, input.limit ?? 100));
        const state = yield* stateAt(after);

        const found = yield* scanPage(
          state,
          caller,
          input.filter ?? {},
          input.all === true,
          limit
        );

        return {
          cursor: state.head.toString(),
          events: found,
        } satisfies EventPage;
      });

    const wait = (caller: Actor, input: WaitInput = {}) =>
      Effect.gen(function* waitForEvents() {
        const currentHead = yield* log.head;
        const after = yield* parseCursor(input.after, currentHead);

        const timeoutMs =
          Math.min(
            MAX_WAIT_SECONDS,
            Math.max(0, input.timeoutSeconds ?? MAX_WAIT_SECONDS)
          ) * 1000;

        const startedAt = yield* Clock.currentTimeMillis;
        const state = yield* stateAt(after);
        const filter = input.filter ?? {};

        const go = (): Effect.Effect<EventPage> =>
          Effect.gen(function* poll() {
            const found = yield* scanPage(
              state,
              caller,
              filter,
              input.all === true,
              100
            );

            if (found.length > 0) {
              return { cursor: state.head.toString(), events: found };
            }

            const now = yield* Clock.currentTimeMillis;
            const remaining = startedAt + timeoutMs - now;

            if (remaining <= 0) {
              return { cursor: state.head.toString(), events: [] };
            }

            yield* Effect.timeoutOption(
              Stream.runHead(log.subscribe(state.head)),
              remaining
            );

            return yield* go();
          });

        return yield* go();
      });

    const requireTask = (tx: Tx, caller: Actor, id: string) =>
      Effect.gen(function* findTask() {
        const message = yield* requireMessage(tx, caller, id);
        const task = tx.state.tasks.get(id);

        if (task === undefined) {
          return yield* new NotATask({
            message: `Message "${id}" is not a task. Fix: create one with task_create.`,
          });
        }

        return { message, task };
      });

    const requireOwnerOrManager = (
      caller: Actor,
      task: TaskState,
      channel: string
    ) =>
      caller.principal === task.owner || can(caller, channel, "manage")
        ? Effect.void
        : forbid("change this task: only its owner or a manager may");

    const hashToken = (token: string) =>
      digest.digestHex(Digest.sha256, new TextEncoder().encode(token));

    const verifyClaim = (task: TaskState, handle: ClaimHandle) =>
      Effect.gen(function* checkClaim() {
        const { claim } = task;
        const tokenHash = yield* hashToken(handle.token);

        if (
          task.state !== "claimed" ||
          claim === null ||
          task.epoch !== handle.epoch ||
          claim.tokenHash !== tokenHash
        ) {
          return yield* new ClaimLost({
            message: `The claim on task "${task.id}" is no longer yours: its lease ended or another agent holds it. Fix: claim the task again.`,
          });
        }

        return yield* Effect.void;
      });

    const validateNeeds = (
      tx: Tx,
      caller: Actor,
      needs: readonly string[],
      selfId?: string
    ) =>
      Effect.gen(function* checkNeeds() {
        if (new Set(needs).size !== needs.length) {
          return yield* invalidNeeds("a task is listed twice");
        }

        if (needs.length > MAX_NEEDS) {
          return yield* invalidNeeds(`more than ${MAX_NEEDS} needs`);
        }

        for (const id of needs) {
          const task = tx.state.tasks.get(id);
          const message = tx.state.messages.get(id);

          if (
            id === selfId ||
            task === undefined ||
            message === undefined ||
            !can(caller, message.channel, "read") ||
            task.state === "canceled"
          ) {
            return yield* invalidNeeds(
              `"${id}" is not a task that can be needed`
            );
          }
        }

        if (selfId === undefined) {
          return yield* Effect.void;
        }

        const seenIds = new Set<string>();
        const stack = [...needs];

        while (stack.length > 0) {
          const id = stack.pop();

          if (id === undefined || seenIds.has(id)) {
            continue;
          }

          if (id === selfId) {
            return yield* invalidNeeds("they would close a cycle");
          }

          seenIds.add(id);

          if (seenIds.size > CYCLE_WALK_LIMIT) {
            return yield* invalidNeeds("too many tasks to check for cycles");
          }

          const task = tx.state.tasks.get(id);

          if (task !== undefined && task.state !== "completed") {
            stack.push(...task.needs);
          }
        }

        return yield* Effect.void;
      });

    const grantClaim = (
      tx: Tx,
      caller: Actor,
      task: TaskState,
      lease: number | undefined
    ) =>
      Effect.gen(function* issueClaim() {
        const bytes = yield* random.randomBytes(32);
        const token = Base64Url.encode(bytes);
        const tokenHash = yield* hashToken(token);
        const until = tx.now + clampLease(lease);
        const epoch = task.epoch + 1;
        yield* tx.emit("task.claimed", {
          epoch,
          message: task.id,
          tokenHash,
          until,
        });

        return { epoch, token, until } satisfies ClaimGrant;
      });

    const taskCreate = (caller: Actor, input: TaskCreateInput) =>
      transact(caller, (tx) =>
        Effect.gen(function* createTask() {
          yield* expireLapsed(tx);
          const needs = input.needs ?? [];
          yield* validateFor(input.for);
          let rootId: string;
          let homeChannel: string;

          if (input.re === undefined) {
            if (input.channel === undefined || input.text === undefined) {
              return yield* invalid(
                "A new task needs homeChannel and text, or re to adopt an existing thread. Fix: send one of them."
              );
            }

            homeChannel = input.channel;
            yield* validateChannel(homeChannel);
            yield* validateNewMessage(caller, homeChannel, {
              attachments: input.attachments,
              labels: input.labels,
              text: input.text,
            });
            yield* requireAttachments(tx, input.attachments);

            if (
              tx.state.channels.has(homeChannel) &&
              !can(caller, homeChannel, "read")
            ) {
              return yield* channelDenied(homeChannel);
            }

            yield* requirePermission(
              caller,
              homeChannel,
              "post",
              `post in ${homeChannel}`
            );

            if (input.claim === true) {
              yield* requirePermission(
                caller,
                homeChannel,
                "label",
                `claim in ${homeChannel}`
              );
            }

            yield* validateNeeds(tx, caller, needs);
            yield* ensureChannel(tx, caller, homeChannel);
            rootId = yield* writeMessage(tx, caller, {
              attachments: input.attachments,
              channel: homeChannel,
              labels: input.labels,
              re: null,
              replyTo: null,
              text: input.text,
            });
          } else {
            const root = yield* requireLiveMessage(tx, caller, input.re);

            if (root.re !== null) {
              return yield* new NotAThreadRoot({
                message: `Message "${input.re}" is a reply. Tasks are thread roots. Fix: pass the root's id.`,
              });
            }

            if (tx.state.tasks.has(root.id)) {
              return yield* new AlreadyATask({
                message: `Thread "${root.id}" is already a task. Fix: use task_list to find it.`,
              });
            }

            homeChannel = root.channel;
            yield* requirePermission(
              caller,
              homeChannel,
              "label",
              `make tasks in ${homeChannel}`
            );
            yield* validateNeeds(tx, caller, needs, root.id);
            rootId = root.id;
          }

          yield* tx.emit("task.created", {
            for: input.for ?? null,
            message: rootId,
            needs,
          });
          yield* readyIfComplete(tx, rootId);
          let claim: ClaimGrant | null = null;

          if (input.claim === true) {
            const created = tx.state.tasks.get(rootId);

            if (created === undefined) {
              return yield* messageDenied(rootId);
            }

            yield* assertClaimable(created, caller);
            claim = yield* grantClaim(tx, caller, created, input.lease);
          }

          return {
            claim,
            item: yield* item(tx, rootId),
          } satisfies TaskCreateResult;
        })
      );

    const taskList = (caller: Actor, input: TaskListInput = {}) =>
      transact(caller, (tx) =>
        Effect.gen(function* listTasks() {
          yield* expireLapsed(tx);
          const after = yield* parseCursor(input.after, 0n);
          const limit = Math.min(500, Math.max(1, input.limit ?? 100));
          const wanted = input.state ?? "open";

          const found = [...tx.state.tasks.values()]
            .filter((task) => {
              const message = tx.state.messages.get(task.id);

              if (
                message === undefined ||
                !can(caller, message.channel, "read") ||
                task.createdSeq <= after
              ) {
                return false;
              }

              if (
                input.channel !== undefined &&
                !matchesChannelPattern(input.channel, message.channel)
              ) {
                return false;
              }

              if (input.owner !== undefined && input.owner !== task.owner) {
                return false;
              }

              if (input.for !== undefined && input.for !== task.for) {
                return false;
              }

              if (
                wanted === "open"
                  ? isFinal(task.state)
                  : wanted !== "all" && wanted !== task.state
              ) {
                return false;
              }

              return matchesMessage({ labels: input.labels }, message);
            })
            .toSorted((a, b) => (a.createdSeq < b.createdSeq ? -1 : 1))
            .slice(0, limit);

          return {
            cursor: (found.at(-1)?.createdSeq ?? after).toString(),
            tasks: found.flatMap((task) => {
              const message = tx.state.messages.get(task.id);

              return message === undefined
                ? []
                : [
                    {
                      message: messageView(tx.state, message),
                      task: taskView(task),
                    },
                  ];
            }),
          } satisfies TaskListPage;
        })
      );

    const taskClaim = (caller: Actor, input: TaskClaimInput) =>
      transact(caller, (tx) =>
        Effect.gen(function* claimTask() {
          yield* expireLapsed(tx);
          const { message, task } = yield* requireTask(tx, caller, input.id);
          yield* requirePermission(
            caller,
            message.channel,
            "label",
            "claim tasks here"
          );
          yield* validateFrom(tx, input.from);
          yield* readyIfComplete(tx, task.id);
          yield* assertClaimable(task, caller, input.from);
          const claim = yield* grantClaim(tx, caller, task, input.lease);

          return { claim, item: yield* item(tx, task.id) } satisfies Claimed;
        })
      );

    const attemptClaimReady = (caller: Actor, input: TaskClaimReadyInput) =>
      transact(caller, (tx) =>
        Effect.gen(function* tryClaimReady() {
          yield* expireLapsed(tx);
          yield* validateFrom(tx, input.from);
          const from = input.from ?? [];

          const inScope = [...tx.state.tasks.values()].filter((task) => {
            const message = tx.state.messages.get(task.id);

            return (
              message !== undefined &&
              !message.deleted &&
              matchesChannelPattern(input.channel, message.channel) &&
              can(caller, message.channel, "read") &&
              can(caller, message.channel, "label") &&
              matchesMessage({ labels: input.labels }, message)
            );
          });

          const candidates = inScope
            .filter((task) => task.state === "ready")
            .flatMap((task) => {
              const tier = tierOf(task, caller, from);

              return tier === undefined ? [] : [{ task, tier }];
            })
            .toSorted(byTierThenAge);

          const [best] = candidates;

          if (best === undefined) {
            const lapses = inScope.flatMap((task) =>
              task.claim === null ? [] : [task.claim.until]
            );

            return {
              claimed: null,
              head: tx.state.head,
              lapse: lapses.length === 0 ? null : Math.min(...lapses),
            };
          }

          const claim = yield* grantClaim(tx, caller, best.task, input.lease);

          return {
            claimed: {
              claim,
              item: yield* item(tx, best.task.id),
            } satisfies Claimed,
            head: tx.state.head,
            lapse: null,
          };
        })
      );

    const taskClaimReady = (caller: Actor, input: TaskClaimReadyInput) =>
      Effect.gen(function* claimOldestReady() {
        const waitMs =
          Math.min(MAX_WAIT_SECONDS, Math.max(0, input.waitSeconds ?? 0)) *
          1000;

        const startedAt = yield* Clock.currentTimeMillis;

        const go = (): Effect.Effect<Claimed | null, BoardError> =>
          Effect.gen(function* tryAgain() {
            const attempt = yield* attemptClaimReady(caller, input);

            if (attempt.claimed !== null) {
              return attempt.claimed;
            }

            if (waitMs === 0) {
              return yield* new NothingReady({
                message: `No ready task in ${input.channel} for you. Fix: pass wait to hold for one, or name owners in from.`,
              });
            }

            const now = yield* Clock.currentTimeMillis;
            const deadline = startedAt + waitMs;

            if (now >= deadline) {
              return null;
            }

            const wake = Math.min(
              deadline,
              attempt.lapse ?? Number.POSITIVE_INFINITY,
              now + SAFETY_RECHECK_MS
            );

            yield* Effect.timeoutOption(
              Stream.runHead(log.subscribe(attempt.head)),
              Math.max(1, wake - now)
            );

            return yield* go();
          });

        return yield* go();
      });

    const claimed = (
      caller: Actor,
      input: ClaimHandle & { readonly id: string },
      body: (tx: Tx, task: TaskState) => Effect.Effect<void, BoardError>
    ) =>
      transact(caller, (tx) =>
        Effect.gen(function* withClaim() {
          yield* expireLapsed(tx);
          const { task } = yield* requireTask(tx, caller, input.id);
          yield* verifyClaim(task, input);
          yield* body(tx, task);

          return yield* item(tx, task.id);
        })
      );

    const taskRenew = (
      caller: Actor,
      input: ClaimHandle & {
        readonly id: string;
        readonly lease?: number | undefined;
      }
    ) =>
      transact(caller, (tx) =>
        Effect.gen(function* renewClaim() {
          yield* expireLapsed(tx);
          const { task } = yield* requireTask(tx, caller, input.id);
          yield* verifyClaim(task, input);
          const until = tx.now + clampLease(input.lease);
          yield* tx.emit("task.renewed", {
            epoch: task.epoch,
            message: task.id,
            until,
          });

          return {
            epoch: task.epoch,
            item: yield* item(tx, task.id),
            token: input.token,
            until,
          };
        })
      );

    const taskRelease = (
      caller: Actor,
      input: ClaimHandle & { readonly id: string }
    ) =>
      claimed(caller, input, (tx, task) =>
        tx.emit("task.released", { epoch: task.epoch, message: task.id })
      );

    const taskComplete = (
      caller: Actor,
      input: ClaimHandle & {
        readonly id: string;
        readonly result?: string | undefined;
      }
    ) =>
      claimed(caller, input, (tx, task) =>
        Effect.gen(function* completeTask() {
          yield* validateNote(input.result ?? "", "result");
          yield* tx.emit("task.completed", {
            epoch: task.epoch,
            message: task.id,
            result: input.result ?? null,
          });
          yield* readyDependents(tx, task.id);
        })
      );

    const taskFail = (
      caller: Actor,
      input: ClaimHandle & { readonly id: string; readonly reason: string }
    ) =>
      claimed(caller, input, (tx, task) =>
        Effect.gen(function* failTask() {
          yield* validateNote(input.reason, "reason");
          yield* tx.emit("task.failed", {
            epoch: task.epoch,
            message: task.id,
            reason: input.reason,
          });
        })
      );

    const taskBlock = (
      caller: Actor,
      input: {
        readonly claim?: ClaimHandle | undefined;
        readonly id: string;
        readonly kind?: string | undefined;
        readonly reason: string;
      }
    ) =>
      transact(caller, (tx) =>
        Effect.gen(function* blockTask() {
          yield* expireLapsed(tx);
          const { message, task } = yield* requireTask(tx, caller, input.id);
          yield* validateNote(input.reason, "reason");

          if (input.kind === "edited") {
            return yield* invalid(
              'Kind "edited" belongs to the board. Fix: pick another kind such as needs_input.'
            );
          }

          if (isFinal(task.state)) {
            return yield* new TaskFinished({
              message: `Task "${task.id}" is ${task.state}. Fix: nothing to block.`,
            });
          }

          if (task.state === "blocked") {
            return yield* item(tx, task.id);
          }

          if (task.state === "claimed") {
            if (input.claim === undefined) {
              return yield* new TaskClaimed({
                message: `Task "${task.id}" is claimed; only its claimant may block it. Fix: pass the claim, or cancel the task.`,
              });
            }

            yield* verifyClaim(task, input.claim);
          } else {
            yield* requireOwnerOrManager(caller, task, message.channel);
          }

          yield* tx.emit("task.blocked", {
            kind: input.kind ?? null,
            message: task.id,
            reason: input.reason,
          });

          return yield* item(tx, task.id);
        })
      );

    const ownerChange = (
      caller: Actor,
      id: string,
      body: (tx: Tx, task: TaskState) => Effect.Effect<void, BoardError>
    ) =>
      transact(caller, (tx) =>
        Effect.gen(function* changeTask() {
          yield* expireLapsed(tx);
          const { message, task } = yield* requireTask(tx, caller, id);
          yield* requireOwnerOrManager(caller, task, message.channel);
          yield* body(tx, task);

          return yield* item(tx, task.id);
        })
      );

    const taskUnblock = (caller: Actor, input: { readonly id: string }) =>
      ownerChange(caller, input.id, (tx, task) =>
        Effect.gen(function* unblockTask() {
          if (task.state !== "blocked") {
            return;
          }

          yield* tx.emit("task.unblocked", { message: task.id });
          yield* readyIfComplete(tx, task.id);
        })
      );

    const taskCancel = (
      caller: Actor,
      input: { readonly id: string; readonly reason: string }
    ) =>
      ownerChange(caller, input.id, (tx, task) =>
        Effect.gen(function* cancelTask() {
          yield* validateNote(input.reason, "reason");

          if (task.state === "completed") {
            return yield* finishedError(task);
          }

          if (task.state !== "canceled") {
            yield* tx.emit("task.canceled", {
              message: task.id,
              reason: input.reason,
            });
          }

          return yield* Effect.void;
        })
      );

    const taskReopen = (caller: Actor, input: { readonly id: string }) =>
      ownerChange(caller, input.id, (tx, task) =>
        Effect.gen(function* reopenTask() {
          if (task.state === "completed" || task.state === "canceled") {
            return yield* finishedError(task);
          }

          if (task.state === "failed") {
            yield* tx.emit("task.reopened", { message: task.id });
          }

          return yield* Effect.void;
        })
      );

    const taskAssign = (
      caller: Actor,
      input: { readonly for: string | null; readonly id: string }
    ) =>
      ownerChange(caller, input.id, (tx, task) =>
        Effect.gen(function* assignTask() {
          yield* validateFor(input.for);

          if (isFinal(task.state)) {
            return yield* finishedError(task);
          }

          if (task.state === "claimed") {
            return yield* claimedError(task);
          }

          if (task.for !== input.for) {
            yield* tx.emit("task.assigned", {
              for: input.for,
              message: task.id,
            });
          }

          return yield* Effect.void;
        })
      );

    const taskNeeds = (
      caller: Actor,
      input: { readonly id: string; readonly needs: readonly string[] }
    ) =>
      ownerChange(caller, input.id, (tx, task) =>
        Effect.gen(function* changeNeeds() {
          if (isFinal(task.state)) {
            return yield* finishedError(task);
          }

          if (task.state === "claimed") {
            return yield* claimedError(task);
          }

          const same =
            task.needs.length === input.needs.length &&
            task.needs.every((id) => input.needs.includes(id));

          if (same) {
            return yield* Effect.void;
          }

          yield* validateNeeds(tx, caller, input.needs, task.id);
          yield* tx.emit("task.needs_changed", {
            message: task.id,
            needs: input.needs,
          });
          yield* readyIfComplete(tx, task.id);

          return yield* Effect.void;
        })
      );

    return {
      channelCreate,
      channelList,
      edit,
      events,
      integrationLink,
      integrationList,
      integrationUnlink,
      label,
      me,
      messages,
      post,
      presenceList,
      react,
      recordSynced,
      remove,
      reply,
      seen,
      taskAssign,
      taskBlock,
      taskCancel,
      taskClaim,
      taskClaimReady,
      taskComplete,
      taskCreate,
      taskFail,
      taskList,
      taskNeeds,
      taskRelease,
      taskReopen,
      taskRenew,
      taskUnblock,
      thread,
      threads,
      tail,
      wait,
      canRead,
      attachmentRecord,
      consumerAdvance,
      inboundReceive,
      inspect,
      stateAt,
      webhookCreate,
      webhookDelete,
      webhookList,
    } satisfies BoardService;
  });

export class Board extends Context.Service<Board, BoardService>()(
  "@mighty-board/board/Board"
) {
  static readonly layer = (options: BoardOptions = {}) =>
    Layer.effect(this, make(options));
}
