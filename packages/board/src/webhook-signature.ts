import { Effect, Layer } from "effect";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";

export const WEBHOOK_EVENT_HEADER = "x-mighty-board-event";

export const WEBHOOK_DELIVERY_HEADER = "x-mighty-board-delivery";

export const WEBHOOK_SIGNATURE_HEADER = "x-mighty-board-signature";

const PREFIX = "sha256=";

const macLayer = Mac.layerWebCrypto.pipe(
  Layer.provide(SecureRandom.layerWebCrypto)
);

const encoder = new TextEncoder();

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

export const signWebhook = (
  secret: string,
  body: string
): Effect.Effect<string> =>
  Effect.gen(function* sign() {
    const mac = yield* Mac.Mac;
    const key = yield* Mac.key(Mac.hmacSha256, encoder.encode(secret));
    const tag = yield* mac.sign(key, encoder.encode(body));

    return `${PREFIX}${toHex(tag)}`;
  }).pipe(Effect.provide(macLayer), Effect.orDie);

export const verifyWebhookSignature = (
  secret: string,
  body: string,
  signature: string
): Effect.Effect<boolean> =>
  signature.startsWith(PREFIX)
    ? signWebhook(secret, body).pipe(
        Effect.map((expected) =>
          Mac.timingSafeEqual(
            encoder.encode(expected),
            encoder.encode(signature)
          )
        )
      )
    : Effect.succeed(false);
