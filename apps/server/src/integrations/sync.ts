import {
  Board,
  InvalidRequest,
  Integrations,
  linkKey,
  systemActor,
} from "@mighty-board/board";
import type { IntegrationsService, ProviderInfo } from "@mighty-board/board";
import type { Provider } from "@mighty-board/sync/provider";
import { setWebhook } from "@mighty-board/sync/telegram";
import { Context, Effect, Layer, Match, Semaphore } from "effect";
import * as HttpClient from "effect/http/HttpClient";

import { errorResponse } from "../error-envelope.ts";
import { startIntegrationAccess } from "./access.ts";
import { encodeInbound, startInboundSync } from "./inbound.ts";
import { startOutboundSync } from "./outbound.ts";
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

    const access = yield* startIntegrationAccess({
      board,
      configured: settings.links,
      keys: settings.providers.map((provider) => provider.key),
    });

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

    yield* access.refresh;

    // oxlint-disable-next-line unicorn/no-array-method-this-argument -- `Effect.forEach` is not `Array#forEach`; its second argument is the effectful mapper.
    const gated = yield* Effect.forEach(settings.providers, (provider) =>
      Semaphore.make(1).pipe(Effect.map((lock) => ({ lock, provider })))
    );

    const locks = new Map(
      gated.map(({ lock, provider }) => [provider.key, lock])
    );

    // oxlint-disable-next-line unicorn/no-array-method-this-argument -- `Effect.forEach` is not `Array#forEach`; its second argument is the effectful mapper.
    const inbound = yield* Effect.forEach(gated, ({ lock, provider }) =>
      startInboundSync({ board, key: provider.key, lock })
    );

    const outbound = yield* startOutboundSync({
      backoff: settings.deliveryBackoff,
      board,
      http,
      locks,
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
                      encodeInbound(event).pipe(
                        Effect.flatMap((payload) =>
                          board.inboundReceive({
                            dedupeId: event.dedupeId,
                            key: provider.key,
                            payload,
                          })
                        )
                      ),
                    { discard: true }
                  ).pipe(
                    Effect.as(
                      Response.json(
                        { accepted: parsed.length },
                        { status: 200 }
                      )
                    ),
                    Effect.catchCause((cause) =>
                      Effect.logError(
                        `inbound ${provider.key} events were not stored`,
                        cause
                      ).pipe(
                        Effect.as(
                          errorResponse(
                            503,
                            "inbound_not_stored",
                            "The webhook was verified but could not be saved to the board log, so it was not acknowledged. Fix: let the platform redeliver it, and check the server log."
                          )
                        )
                      )
                    )
                  ),
          })
        );
      });

    const settled = Effect.gen(function* waitForSync() {
      yield* Effect.forEach(inbound, (worker) => worker.caughtUp, {
        concurrency: "unbounded",
        discard: true,
      });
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
