import { MAX_TEXT, externalKey, linkKey } from "@mighty-board/board";
import type {
  Actor,
  BoardEvent,
  BoardService,
  BoardState,
} from "@mighty-board/board";
import { formatExternalRef } from "@mighty-board/sync/external-ref";
import { InboundEvent } from "@mighty-board/sync/inbound-event";
import { Effect, Predicate, Ref, Schema, Stream } from "effect";
import type { Semaphore } from "effect";

import { progressFrom } from "./progress.ts";

export type InboundOutcome =
  | "deleted"
  | "duplicate"
  | "edited"
  | "posted"
  | "reacted"
  | "replied"
  | "unknown"
  | "unlinked";

const CONTROL = /\p{Cc}/gu;

const clip = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit - 1)}…` : text;

export const platformActor = (event: InboundEvent): Actor => ({
  principal: event.key,
  profile: `${event.key}:${event.author.id}`,
});

const messageRef = (key: string, channel: string, message: string) =>
  formatExternalRef({ channel, key, message });

const channelOf = (state: BoardState, event: InboundEvent) => {
  const exact = state.links.get(linkKey(event.key, event.channel));

  if (exact !== undefined || event.provider !== "telegram") {
    return exact?.channel;
  }

  const chat = event.channel.split("/")[0] ?? "";

  return state.links.get(linkKey(event.key, chat))?.channel;
};

interface Lookup {
  readonly channel: string | undefined;
  readonly deleted: boolean;
  readonly messageId: string | undefined;
  readonly replyToId: string | undefined;
  readonly rootId: string | undefined;
  readonly text: string | undefined;
}

const lookupOf = (state: BoardState, event: InboundEvent): Lookup => {
  const find = (message: string | undefined) =>
    message === undefined
      ? undefined
      : state.externals.get(
          externalKey(event.key, messageRef(event.key, event.channel, message))
        );

  const messageId = find(event.messageId);

  const known =
    messageId === undefined ? undefined : state.messages.get(messageId);

  return {
    channel: channelOf(state, event),
    deleted: known?.deleted ?? false,
    messageId,
    replyToId: find(event.replyToExternal?.message),
    rootId: find(event.thread),
    text: known?.text,
  };
};

const labelsOf = (event: InboundEvent) => ({
  "sync.author": clip(event.author.name.replaceAll(CONTROL, " "), 256),
  "sync.source": event.key,
});

export const applyInbound = Effect.fn("sync.applyInbound")(function* apply(
  board: BoardService,
  event: InboundEvent
) {
  const found = yield* board.inspect((state) => lookupOf(state, event));
  const actor = platformActor(event);
  const own = messageRef(event.key, event.channel, event.messageId);
  const text = clip(event.text.trim(), MAX_TEXT);

  const remember = (message: string, external: string) =>
    board.recordSynced(actor, { external, message, provider: event.key });

  if (event.kind === "message") {
    if (found.messageId !== undefined) {
      return "duplicate" satisfies InboundOutcome;
    }

    if (found.channel === undefined) {
      return "unlinked" satisfies InboundOutcome;
    }

    if (text === "") {
      return "unknown" satisfies InboundOutcome;
    }

    if (event.thread === undefined) {
      const root = yield* board.post(actor, {
        channel: found.channel,
        labels: labelsOf(event),
        origin: event.key,
        text,
      });

      yield* remember(root.id, own);

      return "posted" satisfies InboundOutcome;
    }

    const rootId =
      found.rootId ??
      (yield* Effect.gen(function* startThread() {
        const root = yield* board.post(
          { principal: event.key },
          {
            channel: found.channel ?? "",
            origin: event.key,
            text: `Thread from ${event.provider} ${event.channel}, ${event.thread ?? ""}. Earlier messages were not synced.`,
          }
        );

        yield* board.recordSynced(
          { principal: event.key },
          {
            external: messageRef(event.key, event.channel, event.thread ?? ""),
            message: root.id,
            provider: event.key,
          }
        );

        return root.id;
      }));

    const reply = yield* board.reply(actor, {
      labels: labelsOf(event),
      origin: event.key,
      text,
      to: found.replyToId ?? rootId,
    });

    yield* remember(reply.id, own);

    return "replied" satisfies InboundOutcome;
  }

  if (found.messageId === undefined) {
    return "unknown" satisfies InboundOutcome;
  }

  if (event.kind === "edit") {
    if (found.deleted || found.text === text || text === "") {
      return "duplicate" satisfies InboundOutcome;
    }

    yield* board.edit(actor, { id: found.messageId, text });

    return "edited" satisfies InboundOutcome;
  }

  if (event.kind === "delete") {
    if (found.deleted) {
      return "duplicate" satisfies InboundOutcome;
    }

    yield* board.remove(actor, { id: found.messageId });

    return "deleted" satisfies InboundOutcome;
  }

  yield* board.react(actor, {
    emoji: event.emoji ?? "",
    id: found.messageId,
    remove: event.reactionRemoved === true,
  });

  return "reacted" satisfies InboundOutcome;
});

const InboundCodec = Schema.fromJsonString(Schema.toCodecJson(InboundEvent));

export const encodeInbound = Schema.encodeEffect(InboundCodec);

const decodeInbound = Schema.decodeEffect(InboundCodec);

export const inboundConsumer = (key: string) => `sync:inbound:${key}`;

export interface InboundWorkerOptions {
  readonly board: BoardService;
  readonly key: string;
  readonly lock: Semaphore.Semaphore;
}

export const startInboundSync = (options: InboundWorkerOptions) =>
  Effect.gen(function* startInbound() {
    const { board, key, lock } = options;
    const consumer = inboundConsumer(key);

    const start = yield* board.inspect(
      (state) => state.cursors.get(consumer) ?? 0n
    );

    const progress = yield* progressFrom(start);

    const held = yield* Ref.make(false);

    const process = (event: InboundEvent) =>
      lock.withPermits(1)(
        applyInbound(board, event).pipe(
          Effect.retry({
            times: 2,
            while: (failure) => !Predicate.isTagged(failure, "forbidden"),
          }),
          Effect.matchEffect({
            onFailure: (failure) =>
              Predicate.isTagged(failure, "forbidden")
                ? Effect.logError(
                    `inbound ${event.key} ${event.kind} ${event.dedupeId} was refused: ${failure.message} Fix: link the channel with \`integration_link\` or set \`${event.key.toUpperCase()}_CHANNEL_MAP\`, or add a grant for \`${event.key}\` in \`BOARD_GRANTS\`, then restart so the event is applied again.`
                  ).pipe(Effect.andThen(Ref.set(held, true)))
                : Effect.logWarning(
                    `inbound ${event.key} ${event.kind} ${event.dedupeId} was dropped: ${failure.message}`
                  ),
            onSuccess: (outcome) =>
              outcome === "unlinked"
                ? Effect.logWarning(
                    `inbound ${event.key} ${event.kind} ${event.dedupeId} was not posted: no channel is linked to ${event.channel}. Fix: link it with \`integration_link\` or \`${event.key.toUpperCase()}_CHANNEL_MAP\`.`
                  )
                : Effect.logDebug(
                    `inbound ${event.key} ${event.kind} ${event.dedupeId}: ${outcome}`
                  ),
          })
        )
      );

    const handle = Effect.fn("sync.inbound.handle")(function* handle(
      event: BoardEvent
    ) {
      if (event.type !== "inbound.received" || event.key !== key) {
        return;
      }

      yield* decodeInbound(event.payload).pipe(
        Effect.matchEffect({
          onFailure: (failure) =>
            Effect.logError(
              `inbound ${key} ${event.dedupeId} is stored but unreadable: ${failure.message}. Fix: inspect the \`inbound.received\` event at seq ${event.seq.toString()}.`
            ),
          onSuccess: process,
        })
      );

      if (!(yield* Ref.get(held))) {
        yield* board.consumerAdvance(consumer, event.seq);
      }
    });

    yield* board.tail(start).pipe(
      Stream.runForEach((event) =>
        handle(event).pipe(
          Effect.catchCause((cause) =>
            Effect.logError("inbound sync failed for an event", cause)
          ),
          Effect.andThen(progress.advance(event.seq))
        )
      ),
      Effect.forkScoped
    );

    const caughtUp = board
      .inspect((state) => state.head)
      .pipe(Effect.flatMap(progress.reached));

    return { caughtUp };
  });
