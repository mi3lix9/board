import { Clock, DateTime, Effect, Layer, Option } from "effect";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { AttachmentStoreError, requireAttachmentId } from "./store.ts";
import type { AttachmentStoreService } from "./store.ts";

export interface R2Settings {
  readonly accessKeyId: string;
  readonly bucket: string;
  readonly endpoint: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly region?: string;
  readonly secretAccessKey: string;
}

type Operation = "put" | "get" | "head";

const METHODS = { get: "GET", head: "HEAD", put: "PUT" } as const;

const cryptoLayer = Layer.mergeAll(
  Digest.layerWebCrypto,
  Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))
);

const encoder = new TextEncoder();

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const stamp = (millis: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(millis)).replaceAll(
    /[-:]|\.\d{3}/gu,
    ""
  );

const hmac = (keyBytes: Uint8Array, text: string) =>
  Effect.gen(function* sign() {
    const mac = yield* Mac.Mac;
    const key = yield* Mac.key(Mac.hmacSha256, keyBytes);

    return yield* mac.sign(key, encoder.encode(text));
  });

export const signedHeaders = (
  settings: R2Settings,
  method: string,
  id: string,
  body: Uint8Array,
  now: number
) =>
  Effect.gen(function* signRequest() {
    const digest = yield* Digest.Digest;
    const region = settings.region ?? "auto";
    const { host } = new URL(settings.endpoint);
    const amzDate = stamp(now);
    const day = amzDate.slice(0, 8);
    const payload = yield* digest.digestHex(Digest.sha256, body);

    const canonicalRequest = [
      method,
      `/${settings.bucket}/${id}`,
      "",
      `host:${host}`,
      `x-amz-content-sha256:${payload}`,
      `x-amz-date:${amzDate}`,
      "",
      "host;x-amz-content-sha256;x-amz-date",
      payload,
    ].join("\n");

    const scope = `${day}/${region}/s3/aws4_request`;

    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      scope,
      yield* digest.digestHex(Digest.sha256, encoder.encode(canonicalRequest)),
    ].join("\n");

    const dateKey = yield* hmac(
      encoder.encode(`AWS4${settings.secretAccessKey}`),
      day
    );

    const regionKey = yield* hmac(dateKey, region);
    const serviceKey = yield* hmac(regionKey, "s3");
    const signingKey = yield* hmac(serviceKey, "aws4_request");
    const signature = toHex(yield* hmac(signingKey, stringToSign));

    return {
      authorization: `AWS4-HMAC-SHA256 Credential=${settings.accessKeyId}/${scope}, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=${signature}`,
      "x-amz-content-sha256": payload,
      "x-amz-date": amzDate,
    };
  }).pipe(Effect.provide(cryptoLayer), Effect.orDie);

export const makeR2Store = (settings: R2Settings): AttachmentStoreService => {
  const send = settings.fetch ?? globalThis.fetch;
  const origin = settings.endpoint.replace(/\/+$/u, "");

  const refuse = (operation: Operation, message: string) =>
    new AttachmentStoreError({
      message: `R2 refused the ${operation} on bucket ${settings.bucket}: ${message}. Fix: check \`R2_BUCKET\`, \`R2_ENDPOINT\` and that the access key may read and write the bucket.`,
      operation,
    });

  const request = (operation: Operation, id: string, body: Uint8Array) =>
    Effect.gen(function* call() {
      yield* requireAttachmentId(operation, id);
      const now = yield* Clock.currentTimeMillis;
      const method = METHODS[operation];
      const headers = yield* signedHeaders(settings, method, id, body, now);

      return yield* Effect.tryPromise({
        catch: (cause) =>
          refuse(
            operation,
            cause instanceof Error ? cause.message : "the request failed"
          ),
        try: (signal) =>
          send(
            `${origin}/${settings.bucket}/${id}`,
            operation === "put"
              ? {
                  body: Uint8Array.from(body).buffer,
                  headers: {
                    ...headers,
                    "content-type": "application/octet-stream",
                  },
                  method,
                  signal,
                }
              : { headers, method, signal }
          ),
      });
    });

  const unexpected = (operation: Operation, response: Response) =>
    Effect.fail(refuse(operation, `status ${String(response.status)}`));

  const put: AttachmentStoreService["put"] = (id, bytes) =>
    request("put", id, bytes).pipe(
      Effect.flatMap((response) =>
        response.ok ? Effect.void : unexpected("put", response)
      )
    );

  const get: AttachmentStoreService["get"] = (id) =>
    request("get", id, new Uint8Array()).pipe(
      Effect.flatMap((response) => {
        if (response.status === 404) {
          return Effect.succeedNone;
        }

        return response.ok
          ? Effect.tryPromise({
              catch: () => refuse("get", "the body could not be read"),
              try: () => response.arrayBuffer(),
            }).pipe(Effect.map((buffer) => Option.some(new Uint8Array(buffer))))
          : unexpected("get", response);
      })
    );

  const head: AttachmentStoreService["head"] = (id) =>
    request("head", id, new Uint8Array()).pipe(
      Effect.flatMap((response) => {
        if (response.status === 404) {
          return Effect.succeedNone;
        }

        return response.ok
          ? Effect.succeedSome({
              size: Number(response.headers.get("content-length") ?? 0),
            })
          : unexpected("head", response);
      })
    );

  return { get, head, put };
};
