import { Effect, Layer } from "effect";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";

const macLayer = Mac.layerWebCrypto.pipe(
  Layer.provide(SecureRandom.layerWebCrypto)
);

const encoder = new TextEncoder();

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

export const hmacHex = (secret: string, data: string): Effect.Effect<string> =>
  secret === ""
    ? Effect.succeed("")
    : Effect.gen(function* sign() {
        const mac = yield* Mac.Mac;
        const key = yield* Mac.key(Mac.hmacSha256, encoder.encode(secret));
        const tag = yield* mac.sign(key, encoder.encode(data));

        return toHex(tag);
      }).pipe(Effect.provide(macLayer), Effect.orDie);

export const constantTimeEqual = (left: string, right: string): boolean =>
  Mac.timingSafeEqual(encoder.encode(left), encoder.encode(right));

export const headerValue = (
  headers: Readonly<Record<string, string | undefined>>,
  name: string
): string | undefined => {
  const lower = name.toLowerCase();
  const found = Object.keys(headers).find((key) => key.toLowerCase() === lower);

  return found === undefined ? undefined : headers[found];
};
