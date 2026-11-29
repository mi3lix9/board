// @effect-diagnostics-next-line nodeBuiltinImport:off -- The fake S3 endpoint needs an independent SigV4 oracle that shares no code with the store.
import { createHash, createHmac } from "node:crypto";

import { BunHttpServer } from "@effect/platform-bun";
import { describe, expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Option } from "effect";
import { HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";

import { makeR2Store } from "../src/attachments/r2-store.ts";
import { AttachmentStoreError } from "../src/attachments/store.ts";

const ACCESS_KEY = "AKIATESTKEY";

const SECRET = "test-secret-access-key";

const BUCKET = "board-files";

const REGION = "auto";

const hmac = (key: Buffer | string, text: string) =>
  createHmac("sha256", key).update(text).digest();

const sha256Hex = (data: Uint8Array | string) =>
  createHash("sha256").update(data).digest("hex");

const expectedSignature = (input: {
  readonly amzDate: string;
  readonly host: string;
  readonly method: string;
  readonly path: string;
  readonly payloadHash: string;
}) => {
  const day = input.amzDate.slice(0, 8);
  const scope = `${day}/${REGION}/s3/aws4_request`;

  const canonical = [
    input.method,
    input.path,
    "",
    `host:${input.host}`,
    `x-amz-content-sha256:${input.payloadHash}`,
    `x-amz-date:${input.amzDate}`,
    "",
    "host;x-amz-content-sha256;x-amz-date",
    input.payloadHash,
  ].join("\n");

  const toSign = [
    "AWS4-HMAC-SHA256",
    input.amzDate,
    scope,
    sha256Hex(canonical),
  ].join("\n");

  const key = hmac(
    hmac(hmac(hmac(`AWS4${SECRET}`, day), REGION), "s3"),
    "aws4_request"
  );

  return createHmac("sha256", key).update(toSign).digest("hex");
};

interface Seen {
  readonly method: string;
  readonly path: string;
}

const fakeS3 = Effect.gen(function* fakeS3() {
  const objects = new Map<string, Uint8Array>();
  const seen: Seen[] = [];

  const context = yield* Layer.build(
    HttpServer.serve(
      Effect.gen(function* handle() {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const web = yield* HttpServerRequest.toWeb(request);
        const { host, pathname } = new URL(web.url);

        const body = new Uint8Array(
          yield* Effect.promise(() => web.arrayBuffer())
        );

        const authorization = web.headers.get("authorization") ?? "";
        const amzDate = web.headers.get("x-amz-date") ?? "";
        const payloadHash = web.headers.get("x-amz-content-sha256") ?? "";

        const signature = expectedSignature({
          amzDate,
          host,
          method: web.method,
          path: pathname,
          payloadHash,
        });

        const expected = `AWS4-HMAC-SHA256 Credential=${ACCESS_KEY}/${amzDate.slice(0, 8)}/${REGION}/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=${signature}`;

        seen.push({ method: web.method, path: pathname });

        if (authorization !== expected || payloadHash !== sha256Hex(body)) {
          return HttpServerResponse.text("SignatureDoesNotMatch", {
            status: 403,
          });
        }

        if (!pathname.startsWith(`/${BUCKET}/`)) {
          return HttpServerResponse.text("NoSuchBucket", { status: 404 });
        }

        if (web.method === "PUT") {
          objects.set(pathname, body);

          return HttpServerResponse.empty({ status: 200 });
        }

        const stored = objects.get(pathname);

        if (stored === undefined) {
          return HttpServerResponse.text("NoSuchKey", { status: 404 });
        }

        return web.method === "HEAD"
          ? HttpServerResponse.empty({
              headers: { "content-length": String(stored.byteLength) },
              status: 200,
            })
          : HttpServerResponse.uint8Array(stored);
      }).pipe(Effect.orDie)
    ).pipe(
      Layer.provideMerge(
        BunHttpServer.layer({ hostname: "127.0.0.1", port: 0 })
      )
    )
  );

  return {
    endpoint: HttpServer.formatAddress(
      Context.get(context, HttpServer.HttpServer).address
    ),
    objects,
    seen,
  };
});

const ID = "abcdefghijklmnopqrstuv";

const BYTES = Uint8Array.from([1, 2, 3, 4, 5]);

describe("R2 attachment store against a fake S3 endpoint", () => {
  it.live("signs put, get and head so the endpoint accepts them", () =>
    Effect.gen(function* signs() {
      const s3 = yield* fakeS3;

      const store = makeR2Store({
        accessKeyId: ACCESS_KEY,
        bucket: BUCKET,
        endpoint: s3.endpoint,
        secretAccessKey: SECRET,
      });

      yield* store.put(ID, BYTES);

      expect(s3.objects.get(`/${BUCKET}/${ID}`)).toEqual(BYTES);
      expect(yield* store.get(ID)).toEqual(Option.some(BYTES));
      expect(yield* store.head(ID)).toEqual(Option.some({ size: 5 }));
      expect(s3.seen.map((entry) => entry.method)).toEqual([
        "PUT",
        "GET",
        "HEAD",
      ]);
    })
  );

  it.live("reports a missing object as none", () =>
    Effect.gen(function* missing() {
      const s3 = yield* fakeS3;

      const store = makeR2Store({
        accessKeyId: ACCESS_KEY,
        bucket: BUCKET,
        endpoint: s3.endpoint,
        secretAccessKey: SECRET,
      });

      expect(yield* store.get(ID)).toEqual(Option.none());
      expect(yield* store.head(ID)).toEqual(Option.none());
    })
  );

  it.live("fails with a named error when the signature is refused", () =>
    Effect.gen(function* refused() {
      const s3 = yield* fakeS3;

      const store = makeR2Store({
        accessKeyId: ACCESS_KEY,
        bucket: BUCKET,
        endpoint: s3.endpoint,
        secretAccessKey: "the-wrong-secret",
      });

      const failure = yield* Effect.flip(store.put(ID, BYTES));

      expect(failure).toBeInstanceOf(AttachmentStoreError);
      expect(failure.message).toContain("status 403");
      expect(failure.message).toContain("Fix:");
      expect(s3.objects.size).toBe(0);
    })
  );

  it.live("refuses a malformed id before any request leaves", () =>
    Effect.gen(function* malformed() {
      const s3 = yield* fakeS3;

      const store = makeR2Store({
        accessKeyId: ACCESS_KEY,
        bucket: BUCKET,
        endpoint: s3.endpoint,
        secretAccessKey: SECRET,
      });

      const failure = yield* Effect.flip(store.get("../etc/passwd"));

      expect(failure.operation).toBe("get");
      expect(s3.seen).toHaveLength(0);
    })
  );
});
