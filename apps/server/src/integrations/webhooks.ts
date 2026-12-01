import {
  BoardEventSchema,
  apply,
  eventChannel,
  isBookkeeping,
  isPrivate,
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
import {
  Duration,
  Effect,
  Fiber,
  Ref,
  Schedule,
  Schema,
  Scope,
  Stream,
} from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { progressFrom } from "./progress.ts";
import type { Progress } from "./progress.ts";

export interface WebhookWorkerOptions {
  readonly backoff: Duration.Input;
  readonly board: BoardService;
  readonly http: HttpClient.HttpClient;
  readonly retries: number;
}

const ATTEMPT_TIMEOUT = Duration.seconds(10);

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

const matchesAt = (
  board: BoardService,
  state: BoardState,
  hook: WebhookState,
  event: BoardEvent
): boolean => {
  const { channel: pattern, labels, types } = hook.filter;
  const channel = eventChannel(state, event);

  if (channel === undefined) {
    return types?.includes(event.type) === true;
  }

  return (
    board.canRead(hook.by.principal, channel) &&
    matchesEvent({ channel: pattern, labels }, state, event)
  );
};

const matchesHook = (
  board: BoardService,
  current: BoardState,
  before: BoardState,
  hook: WebhookState,
  event: BoardEvent
): boolean => {
  if (isPrivate(event) || isBookkeeping(event)) {
    return false;
  }

  const { types } = hook.filter;

  if (
    cursorOf(current, hook) >= event.seq ||
    (types !== undefined && !types.includes(event.type))
  ) {
    return false;
  }

  return (
    matchesAt(board, before, hook, event) ||
    matchesAt(board, apply(before, event), hook, event)
  );
};

export const startWebhookDelivery = (options: WebhookWorkerOptions) =>
  Effect.gen(function* startWebhookWorker() {
    const { board, http } = options;
    const random = yield* SecureRandom.SecureRandom;
    const scope = yield* Scope.Scope;

    const origin = yield* board.inspect((state) => ({
      head: state.head,
      hooks: [...state.webhooks.values()],
    }));

    const workers = yield* Ref.make(
      new Map<
        string,
        { readonly fiber: Fiber.Fiber<void>; readonly progress: Progress }
      >()
    );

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
      event: BoardEvent
    ) {
      const body = yield* encodeEvent(event).pipe(Effect.orDie);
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
      hookId: string,
      event: BoardEvent
    ) {
      const before = yield* board.stateAt(event.seq - 1n);

      const target = yield* board.inspect((state): Target | undefined => {
        const hook = state.webhooks.get(hookId);

        return hook !== undefined &&
          matchesHook(board, state, before, hook, event)
          ? { id: hook.id, secret: hook.secret, url: hook.url }
          : undefined;
      });

      if (target !== undefined) {
        yield* deliver(target, event);
      }
    });

    const startWorker = (hook: WebhookState, at: bigint) =>
      Effect.gen(function* forkWorker() {
        const progress = yield* progressFrom(at);

        const fiber = yield* board.tail(at).pipe(
          Stream.runForEach((event) =>
            handle(hook.id, event).pipe(
              Effect.catchCause((cause) =>
                Effect.logError(
                  `webhook ${hook.id} delivery failed for an event`,
                  cause
                )
              ),
              Effect.andThen(progress.advance(event.seq))
            )
          ),
          Effect.forkIn(scope)
        );

        yield* Ref.update(workers, (current) =>
          new Map(current).set(hook.id, { fiber, progress })
        );
      });

    yield* Effect.forEach(
      origin.hooks,
      (hook) =>
        board
          .inspect((state) => cursorOf(state, hook))
          .pipe(Effect.flatMap((at) => startWorker(hook, at))),
      { discard: true }
    );

    const stop = (hookId: string) =>
      Ref.modify(workers, (current) => {
        const next = new Map(current);
        next.delete(hookId);

        return [current.get(hookId), next] as const;
      }).pipe(
        Effect.flatMap((worker) =>
          worker === undefined ? Effect.void : Fiber.interrupt(worker.fiber)
        )
      );

    const supervise = (event: BoardEvent) => {
      if (event.type === "webhook.created") {
        return board
          .inspect((state) => state.webhooks.get(event.webhook))
          .pipe(
            Effect.flatMap((hook) =>
              hook === undefined
                ? Effect.void
                : startWorker(hook, hook.createdSeq)
            )
          );
      }

      return event.type === "webhook.deleted"
        ? stop(event.webhook)
        : Effect.void;
    };

    const supervision = yield* progressFrom(origin.head);

    yield* board.tail(origin.head).pipe(
      Stream.runForEach((event) =>
        supervise(event).pipe(Effect.andThen(supervision.advance(event.seq)))
      ),
      Effect.forkIn(scope)
    );

    const caughtUp = Effect.gen(function* settleWebhooks() {
      const head = yield* board.inspect((state) => state.head);
      yield* supervision.reached(head);
      const active = yield* Ref.get(workers);

      yield* Effect.forEach(
        active.values(),
        ({ progress }) => progress.reached(head),
        { concurrency: "unbounded", discard: true }
      );
    });

    return { caughtUp };
  });
