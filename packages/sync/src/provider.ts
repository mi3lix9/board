import type { Effect } from "effect";
import type { HttpClient } from "effect/http/HttpClient";

import type { Challenge } from "./challenge.ts";
import type { DeliveryFailed } from "./delivery-failed.ts";
import type { ExternalRef } from "./external-ref.ts";
import type { InboundEvent } from "./inbound-event.ts";
import type { MalformedPayload } from "./malformed-payload.ts";
import type { OutboundMessage } from "./outbound-message.ts";
import type { ProviderName } from "./provider-name.ts";
import type { SignatureInvalid } from "./signature-invalid.ts";
import type { StaleTimestamp } from "./stale-timestamp.ts";
import type { UnsupportedEvent } from "./unsupported-event.ts";

export interface WebhookRequest {
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly rawBody: string;
}

export interface Provider {
  readonly name: ProviderName;
  readonly key: string;
  readonly verify: (
    request: WebhookRequest
  ) => Effect.Effect<void, SignatureInvalid | StaleTimestamp>;
  readonly parse: (
    request: WebhookRequest
  ) => Effect.Effect<
    readonly InboundEvent[] | Challenge,
    MalformedPayload | UnsupportedEvent
  >;
  readonly deliver: (
    message: OutboundMessage
  ) => Effect.Effect<ExternalRef, DeliveryFailed, HttpClient>;
  readonly formatOutbound: (markdown: string) => string;
}
