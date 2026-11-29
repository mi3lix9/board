import { Context, Effect, Layer } from "effect";

import type { InvalidRequest } from "./errors.ts";

export interface ProviderInfo {
  readonly configured: boolean;
  readonly key: string | null;
  readonly linkExample: string;
  readonly name: string;
  readonly webhookUrl: string;
}

export interface IntegrationsService {
  readonly providers: Effect.Effect<readonly ProviderInfo[]>;
  readonly telegramSetWebhook: Effect.Effect<
    { readonly url: string },
    InvalidRequest
  >;
}

export class Integrations extends Context.Service<
  Integrations,
  IntegrationsService
>()("@mighty-board/board/Integrations") {
  static readonly none = Layer.succeed(
    this,
    Integrations.of({
      providers: Effect.succeed([]),
      telegramSetWebhook: Effect.die(
        "Integrations.none cannot set a Telegram webhook"
      ),
    })
  );
}
