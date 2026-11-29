import {
  Board,
  InvalidRequest,
  Integrations,
  linkKey,
  systemActor,
} from "@mighty-board/board";
import type { IntegrationsService, ProviderInfo } from "@mighty-board/board";
import type { InboundEvent } from "@mighty-board/sync/inbound-event";
import type { Provider } from "@mighty-board/sync/provider";
import { setWebhook } from "@mighty-board/sync/telegram";
import { Context, Effect, Layer, Match, Queue, Ref, Semaphore } from "effect";
import * as HttpClient from "effect/http/HttpClient";

import { errorResponse } from "../error-envelope.ts";
import { applyInbound } from "./inbound.ts";
import { startOutboundSync } from "./outbound.ts";
import { progressFrom } from "./progress.ts";
import type { IntegrationSettings } from "./settings.ts";
import { startWebhookDelivery } from "./webhooks.ts";

export interface SyncService {
  readonly handleWebhook: (
    name: string,
    request: Request
  ) => Effect.Effect<Response>;
  readonly integrations: IntegrationsService;
  readonly settled: Effect.Effect<void>;
}

const EXAMPLES = new Map([
  ["github", "owner/repo"],
  ["linear", "<team id>"],
  ["slack", "C0123456789"],
  ["telegram", "<chat id> or <chat id>/<topic id>"],
]);

const NAMES = ["slack", "linear", "github", "telegram"] as const;

export const webhookPath = (name: string) =>
  `/api/v1/integrations/${name}/webhook`;

export const webhookRoute =
  /^\/api\/v1\/integrations\/(?<name>[a-z0-9_-]+)\/webhook\/?$/u;

const make = (settings: IntegrationSettings) =>
  Effect.gen(function* makeSync() {
    const board = yield* Board;
    const http = yield* HttpClient.HttpClient;
    const lock = yield* Semaphore.make(1);
    const inboundQueue = yield* Queue.unbounded<InboundEvent>();
    const enqueued = yield* Ref.make(0n);
    const inboundDone = yield* progressFrom(0n);

    const providers = new Map<string, Provider>(
      settings.providers.map((provider) => [provider.key, provider])
    );

    const byName = new Map<string, Provider>([
      ...settings.providers.map((provider): [string, Provider] => [
        provider.name,
        provider,
      ]),
      ...providers,
    ]);

    yield* Effect.forEach(
      settings.links,
      (link) =>
        board
          .inspect((state) =>
            state.links.has(linkKey(link.provider, link.external))
          )
          .pipe(
            Effect.flatMap((known) =>
              known
                ? Effect.void
                : board.integrationLink(systemActor, link).pipe(Effect.asVoid)
            ),
            Effect.catch((error) =>
              Effect.logWarning(
                `configured link ${link.provider}:${link.external} was skipped: ${error.message}`
              )
            )
          ),
      { discard: true }
    );

    const processInbound = (event: InboundEvent) =>
      applyInbound(board, event).pipe(
        Effect.retry({ times: 2 }),
        Effect.matchEffect({
          onFailure: (failure) =>
            Effect.logWarning(
              `inbound ${event.key} ${event.kind} ${event.dedupeId} was dropped: ${failure.message}`
            ),
          onSuccess: (outcome) =>
            Effect.logDebug(
              `inbound ${event.key} ${event.kind} ${event.dedupeId}: ${outcome}`
            ),
        })
      );

    const inboundFinished = yield* Ref.make(0n);

    yield* Queue.take(inboundQueue).pipe(
      Effect.flatMap((event) =>
        lock
          .withPermits(1)(processInbound(event))
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logError("inbound sync failed for an event", cause)
            ),
            Effect.andThen(
              Ref.updateAndGet(inboundFinished, (count) => count + 1n)
            ),
            Effect.flatMap(inboundDone.advance)
          )
      ),
      Effect.forever,
      Effect.forkScoped
    );

    const outbound = yield* startOutboundSync({
      backoff: settings.deliveryBackoff,
      board,
      http,
      lock,
      providers,
      retries: settings.deliveryRetries,
    });

    const hooks = yield* startWebhookDelivery({
      backoff: settings.webhookBackoff,
      board,
      http,
      retries: settings.webhookRetries,
    });

    const providerInfo = Effect.succeed(
      NAMES.map((name): ProviderInfo => {
        const provider = byName.get(name);

        return {
          configured: provider !== undefined,
          key: provider?.key ?? null,
          linkExample: EXAMPLES.get(name) ?? "",
          name,
          webhookUrl: `${settings.publicUrl}${webhookPath(name)}`,
        };
      })
    );

    const telegramSetWebhook = Effect.gen(function* registerTelegram() {
      const config = settings.telegram;

      if (config === undefined) {
        return yield* new InvalidRequest({
          message:
            "Telegram is not configured. Fix: set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET`, then restart.",
        });
      }

      const url = `${settings.publicUrl}${webhookPath("telegram")}`;

      yield* setWebhook({
        apiBase: config.apiBase,
        botToken: config.botToken,
        secretToken: config.secretToken,
        url,
      }).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
        Effect.mapError(
          (failure) => new InvalidRequest({ message: failure.message })
        )
      );

      return { url };
    });

    const handleWebhook = (name: string, request: Request) =>
      Effect.gen(function* receive() {
        const provider = byName.get(name);

        if (provider === undefined) {
          return errorResponse(
            404,
            "provider_not_configured",
            `No ${name} integration is configured. Fix: set its secrets in the server environment and list providers with integration_providers.`
          );
        }

        if (request.method !== "POST") {
          return errorResponse(
            405,
            "method_not_allowed",
            "Webhooks are POSTed. Fix: send a POST."
          );
        }

        const rawBody = yield* Effect.promise(() => request.text());
        const headers = Object.fromEntries(request.headers.entries());
        const signed = { headers, rawBody };

        return yield* provider.verify(signed).pipe(
          Effect.andThen(provider.parse(signed)),
          Effect.matchEffect({
            onFailure: (failure) =>
              Effect.succeed(
                Match.value(failure).pipe(
                  Match.tag("SignatureInvalid", "StaleTimestamp", (refused) =>
                    errorResponse(401, "invalid_signature", refused.message)
                  ),
                  Match.tag("MalformedPayload", (malformed) =>
                    errorResponse(400, "malformed_payload", malformed.message)
                  ),
                  Match.orElse((ignored) =>
                    Response.json({ ignored: ignored.message }, { status: 200 })
                  )
                )
              ),
            onSuccess: (parsed) =>
              "body" in parsed
                ? Effect.succeed(
                    new Response(parsed.body, {
                      headers: { "content-type": parsed.contentType },
                      status: 200,
                    })
                  )
                : Effect.forEach(
                    parsed,
                    (event) =>
                      Ref.update(enqueued, (count) => count + 1n).pipe(
                        Effect.andThen(Queue.offer(inboundQueue, event))
                      ),
                    { discard: true }
                  ).pipe(
                    Effect.as(
                      Response.json(
                        { accepted: parsed.length },
                        { status: 200 }
                      )
                    )
                  ),
          })
        );
      });

    const settled = Effect.gen(function* waitForSync() {
      const target = yield* Ref.get(enqueued);

      yield* inboundDone.reached(target);
      yield* outbound.caughtUp;
      yield* hooks.caughtUp;
    });

    return {
      handleWebhook,
      integrations: Integrations.of({
        providers: providerInfo,
        telegramSetWebhook,
      }),
      settled,
    } satisfies SyncService;
  });

export class Sync extends Context.Service<Sync, SyncService>()(
  "@mighty-board/server/Sync"
) {
  static readonly layer = (settings: IntegrationSettings) =>
    Layer.effect(this, make(settings));
}
