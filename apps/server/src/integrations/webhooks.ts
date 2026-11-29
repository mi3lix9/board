import {
  BoardEventSchema,
  eventChannel,
  matchesEvent,
  signWebhook,
} from "@mighty-board/board";
import type {
  BoardEvent,
  BoardService,
  BoardState,
  WebhookState,
} from "@mighty-board/board";
import {
  WEBHOOK_DELIVERY_HEADER,
  WEBHOOK_EVENT_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
} from "@mighty-board/board/webhook-signature";
import { Duration, Effect, Schedule, Schema, Stream } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { progressFrom } from "./progress.ts";

export interface WebhookWorkerOptions {
  readonly backoff: Duration.Input;
  readonly board: BoardService;
  readonly http: HttpClient.HttpClient;
  readonly retries: number;
}

const ATTEMPT_TIMEOUT = Duration.seconds(10);

const SKIPPED = new Set([
  "actor.seen",
  "consumer.advanced",
  "task.renewed",
  "webhook.created",
  "webhook.deleted",
]);

class WebhookRejected extends Schema.TaggedError<
  WebhookRejected,
  { readonly brand: unique symbol }
>()("WebhookRejected", { status: Schema.Finite, url: Schema.String }) {
  override get message() {
    return `${this.url} answered ${String(this.status)}`;
  }
}

const encodeEvent = Schema.encodeEffect(
  Schema.fromJsonString(Schema.toCodecJson(BoardEventSchema))
);

export const webhookConsumer = (id: string) => `webhook:${id}`;

const cursorOf = (state: BoardState, hook: WebhookState) => {
  const known = state.cursors.get(webhookConsumer(hook.id)) ?? 0n;

  return known > hook.createdSeq ? known : hook.createdSeq;
};

interface Target {
  readonly id: string;
  readonly secret: string;
  readonly url: string;
}

const targetsOf = (
  board: BoardService,
  state: BoardState,
  event: BoardEvent
): readonly Target[] => {
  if (SKIPPED.has(event.type)) {
    return [];
  }

  const channel = eventChannel(state, event);

  return [...state.webhooks.values()].flatMap((hook): Target[] => {
    const { channel: pattern, labels, types } = hook.filter;
    const target = { id: hook.id, secret: hook.secret, url: hook.url };

    if (
      cursorOf(state, hook) >= event.seq ||
      (types !== undefined && !types.includes(event.type))
    ) {
      return [];
    }

    if (channel === undefined) {
      return types?.includes(event.type) === true ? [target] : [];
    }

    return board.canRead(hook.by.principal, channel) &&
      matchesEvent({ channel: pattern, labels }, state, event)
      ? [target]
      : [];
  });
};

export const startWebhookDelivery = (options: WebhookWorkerOptions) =>
  Effect.gen(function* startWebhookWorker() {
    const { board, http } = options;
    const random = yield* SecureRandom.SecureRandom;

    const start = yield* board.inspect((state) => {
      let lowest = state.head;

      for (const hook of state.webhooks.values()) {
        const at = cursorOf(state, hook);

        if (at < lowest) {
          lowest = at;
        }
      }

      return lowest;
    });

    const progress = yield* progressFrom(start);

    const post = (
      target: Target,
      event: BoardEvent,
      body: string,
      delivery: string
    ) =>
      Effect.gen(function* postOnce() {
        const signature = yield* signWebhook(target.secret, body);

        const request = HttpClientRequest.post(target.url).pipe(
          HttpClientRequest.setHeaders({
            [WEBHOOK_DELIVERY_HEADER]: delivery,
            [WEBHOOK_EVENT_HEADER]: event.type,
            [WEBHOOK_SIGNATURE_HEADER]: signature,
            "user-agent": "mighty-board-webhooks",
          }),
          HttpClientRequest.bodyText(body, "application/json")
        );

        const response = yield* http.execute(request);
        yield* response.text;

        return response.status >= 200 && response.status < 300
          ? yield* Effect.void
          : yield* new WebhookRejected({
              status: response.status,
              url: target.url,
            });
      }).pipe(Effect.timeout(ATTEMPT_TIMEOUT));

    const deliver = Effect.fn("webhooks.deliver")(function* deliver(
      target: Target,
      event: BoardEvent,
      body: string
    ) {
      const delivery = yield* random.uuidV7();

      yield* post(target, event, body, delivery).pipe(
        Effect.retry({
          schedule: Schedule.exponential(options.backoff, 5),
          times: options.retries,
        }),
        Effect.matchEffect({
          onFailure: (failure) =>
            Effect.logError(
              `webhook ${target.id} gave up on event ${event.seq.toString()} (${event.type}): ${String(failure)}. Fix: make ${target.url} answer 2xx.`
            ),
          onSuccess: () => Effect.void,
        })
      );

      yield* board.consumerAdvance(webhookConsumer(target.id), event.seq);
    });

    const handle = Effect.fn("webhooks.handle")(function* handle(
      event: BoardEvent
    ) {
      const targets = yield* board.inspect((state) =>
        targetsOf(board, state, event)
      );

      if (targets.length === 0) {
        return;
      }

      const body = yield* encodeEvent(event).pipe(Effect.orDie);

      yield* Effect.forEach(targets, (target) => deliver(target, event, body), {
        concurrency: "unbounded",
        discard: true,
      });
    });

    yield* board.tail(start).pipe(
      Stream.runForEach((event) =>
        handle(event).pipe(
          Effect.catchCause((cause) =>
            Effect.logError("webhook delivery failed for an event", cause)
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
