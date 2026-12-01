import { displayActor } from "@mighty-board/board";
import type {
  Actor,
  BoardEvent,
  BoardService,
  BoardState,
} from "@mighty-board/board";
import { deliveryTargets } from "@mighty-board/sync/echo";
import type { Origin } from "@mighty-board/sync/echo";
import {
  ExternalRef,
  formatExternalRef,
  parseExternalRef,
} from "@mighty-board/sync/external-ref";
import { OutboundMessage } from "@mighty-board/sync/outbound-message";
import type { Provider } from "@mighty-board/sync/provider";
import { Effect, Option, Schedule, Stream } from "effect";
import type { Duration, Semaphore } from "effect";
import * as HttpClient from "effect/http/HttpClient";

import { progressFrom } from "./progress.ts";

export const OUTBOUND_CONSUMER = "sync:outbound";

export interface OutboundOptions {
  readonly backoff: Duration.Input;
  readonly board: BoardService;
  readonly http: HttpClient.HttpClient;
  readonly locks: ReadonlyMap<string, Semaphore.Semaphore>;
  readonly providers: ReadonlyMap<string, Provider>;
  readonly retries: number;
}

interface ExternalEntry {
  readonly external: string;
  readonly provider: string;
}

interface Snapshot {
  readonly author: Actor;
  readonly channel: string;
  readonly externals: readonly ExternalEntry[];
  readonly id: string;
  readonly links: readonly {
    readonly external: string;
    readonly provider: string;
  }[];
  readonly origin: string;
  readonly replyToExternals: readonly ExternalEntry[];
  readonly rootExternals: readonly ExternalEntry[];
  readonly text: string;
}

const entriesOf = (state: BoardState, id: string | null) =>
  id === null
    ? []
    : (state.messages.get(id)?.externals ?? []).map(
        ({ external, provider }): ExternalEntry => ({ external, provider })
      );

const snapshotOf = (
  state: BoardState,
  messageId: string,
  providers: ReadonlyMap<string, Provider>
): Snapshot | undefined => {
  const message = state.messages.get(messageId);

  if (message === undefined || message.deleted) {
    return undefined;
  }

  return {
    author: message.by,
    channel: message.channel,
    externals: entriesOf(state, message.id),
    id: message.id,
    links: [...state.links.values()].flatMap((link) =>
      link.channel === message.channel &&
      link.external !== "" &&
      providers.has(link.provider)
        ? [{ external: link.external, provider: link.provider }]
        : []
    ),
    origin: message.origin,
    replyToExternals: entriesOf(state, message.replyTo),
    rootExternals: entriesOf(state, message.re),
    text: message.text,
  };
};

const platformMessage = (
  entries: readonly ExternalEntry[],
  key: string,
  channel: string
) =>
  Effect.forEach(
    entries.filter((entry) => entry.provider === key),
    (entry) => Effect.option(parseExternalRef(entry.external))
  ).pipe(
    Effect.map(
      (parsed) =>
        parsed.flatMap((ref) =>
          Option.isSome(ref) && ref.value.channel === channel
            ? [ref.value.message]
            : []
        )[0]
    )
  );

const originOf = (origin: string): Origin =>
  origin === "board" ? "board" : { key: origin };

const cannotStartThread = new Set(["github", "linear"]);

const retryPolicy = (backoff: Duration.Input, retries: number) => ({
  schedule: Schedule.exponential(backoff, 4),
  times: retries,
});

export const startOutboundSync = (options: OutboundOptions) =>
  Effect.gen(function* startOutbound() {
    const { board, http, providers } = options;

    const origin = yield* board.inspect((state) => ({
      cursor: state.cursors.get(OUTBOUND_CONSUMER),
      head: state.head,
    }));

    const start = origin.cursor ?? origin.head;

    if (origin.cursor === undefined) {
      yield* board.consumerAdvance(OUTBOUND_CONSUMER, origin.head);
    }

    const progress = yield* progressFrom(start);

    const deliverTo = Effect.fn("sync.outbound.deliver")(function* deliverTo(
      snapshot: Snapshot,
      target: ExternalRef,
      edited: boolean
    ) {
      const provider = providers.get(target.key);

      if (provider === undefined) {
        return;
      }

      const rootOnPlatform = yield* platformMessage(
        snapshot.rootExternals,
        target.key,
        target.channel
      );

      const ownOnPlatform = yield* platformMessage(
        snapshot.externals,
        target.key,
        target.channel
      );

      const thread = edited
        ? (rootOnPlatform ?? ownOnPlatform)
        : rootOnPlatform;

      if (thread === undefined && cannotStartThread.has(provider.name)) {
        return;
      }

      const repliedOnPlatform = yield* platformMessage(
        snapshot.replyToExternals,
        target.key,
        target.channel
      );

      const place = (message?: string) =>
        new ExternalRef({
          channel: target.channel,
          key: target.key,
          message,
          provider: target.provider,
          thread,
        });

      const specific =
        provider.name === "linear" ? undefined : repliedOnPlatform;

      const outbound = new OutboundMessage({
        author: displayActor(snapshot.author),
        replyTo:
          thread === undefined
            ? undefined
            : place(edited ? ownOnPlatform : (specific ?? thread)),
        target: place(),
        text: edited ? `Edited:\n\n${snapshot.text}` : snapshot.text,
      });

      const lock = options.locks.get(target.key);

      if (lock === undefined) {
        return;
      }

      const attempt = provider.deliver(outbound).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.tap((sent) =>
          sent.message === undefined
            ? Effect.void
            : board
                .recordSynced(snapshot.author, {
                  external: formatExternalRef({
                    channel: sent.channel,
                    key: target.key,
                    message: sent.message,
                  }),
                  message: snapshot.id,
                  provider: target.key,
                })
                .pipe(
                  Effect.catchCause((cause) =>
                    Effect.logError(
                      `outbound message ${snapshot.id} reached ${target.key} but was not indexed, so its echo may repeat`,
                      cause
                    )
                  )
                )
        ),
        lock.withPermits(1)
      );

      yield* attempt.pipe(
        Effect.retry(retryPolicy(options.backoff, options.retries)),
        Effect.tapError((failure) =>
          Effect.logError(
            `outbound delivery to ${target.key} gave up: ${failure.message}`
          )
        ),
        Effect.ignore
      );
    });

    const plan = Effect.fn("sync.outbound.plan")(function* plan(
      snapshot: Snapshot,
      edited: boolean
    ) {
      const links = snapshot.links.flatMap((link) => {
        const provider = providers.get(link.provider);

        return provider === undefined
          ? []
          : [
              new ExternalRef({
                channel: link.external,
                key: link.provider,
                provider: provider.name,
              }),
            ];
      });

      if (edited) {
        const from = originOf(snapshot.origin);

        // oxlint-disable-next-line unicorn/no-array-method-this-argument -- `Effect.forEach` is not `Array#forEach`; its second argument is the effectful mapper.
        const synced = yield* Effect.forEach(links, (link) =>
          platformMessage(snapshot.externals, link.key, link.channel).pipe(
            Effect.map((found) => (found === undefined ? [] : [link]))
          )
        );

        return synced
          .flat()
          .filter((link) => from === "board" || link.key !== from.key);
      }

      // oxlint-disable-next-line unicorn/no-array-method-this-argument -- `Effect.forEach` is not `Array#forEach`; its second argument is the effectful mapper.
      const syncedTo = yield* Effect.forEach(snapshot.externals, (entry) =>
        Effect.option(parseExternalRef(entry.external))
      );

      return deliveryTargets({
        links,
        origin: originOf(snapshot.origin),
        syncedTo: syncedTo.flatMap((ref) =>
          Option.isSome(ref) ? [ref.value] : []
        ),
      });
    });

    const handle = Effect.fn("sync.outbound.handle")(function* handle(
      event: BoardEvent
    ) {
      if (event.type !== "message.posted" && event.type !== "message.edited") {
        return;
      }

      const edited = event.type === "message.edited";

      const snapshot = yield* board.inspect((state) =>
        snapshotOf(state, event.message, providers)
      );

      if (snapshot === undefined) {
        return;
      }

      const targets = yield* plan(snapshot, edited);

      if (targets.length === 0) {
        return;
      }

      yield* Effect.forEach(
        targets,
        (target) => deliverTo(snapshot, target, edited),
        { concurrency: "unbounded", discard: true }
      );

      yield* board.consumerAdvance(OUTBOUND_CONSUMER, event.seq);
    });

    yield* board.tail(start).pipe(
      Stream.runForEach((event) =>
        handle(event).pipe(
          Effect.catchCause((cause) =>
            Effect.logError("outbound sync failed for an event", cause)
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
