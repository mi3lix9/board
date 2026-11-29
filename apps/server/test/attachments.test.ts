import { BunServices } from "@effect/platform-bun";
import { describe, expect, it } from "@effect/vitest";
import { createClient } from "@mighty-board/client";
import { ConfigProvider, Effect, FileSystem, Layer, Schema } from "effect";

import { MAX_ATTACHMENT_BYTES } from "../src/attachments/store.ts";
import {
  PUBLIC_URL,
  TestApp,
  bodyOf,
  call,
  newPerson,
  serveApp,
  uniqueChannel,
} from "./harness.ts";

const Uploaded = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  size: Schema.Int,
  type: Schema.String,
});

const Failure = Schema.Struct({
  error: Schema.Struct({ code: Schema.String, message: Schema.String }),
});

const Posted = Schema.Struct({
  attachments: Schema.Array(Schema.String),
  id: Schema.String,
});

const withDirectory = Layer.unwrap(
  Effect.gen(function* temporaryDirectory() {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectory();

    return TestApp.layer.pipe(
      Layer.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({
            env: { ATTACHMENTS: "local", ATTACHMENTS_DIR: directory },
          })
        )
      )
    );
  })
).pipe(Layer.provide(BunServices.layer));

const PNG = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 3]);

const upload = Effect.fnUntraced(function* upload(
  options: {
    readonly body?: Uint8Array;
    readonly name?: string;
    readonly token?: string;
    readonly type?: string;
  } = {}
) {
  const app = yield* TestApp;

  const headers = new Headers({
    "content-type": options.type ?? "image/png",
    "x-board-filename": encodeURIComponent(options.name ?? "pixel.png"),
  });

  if (options.token !== undefined) {
    headers.set("authorization", `Bearer ${options.token}`);
  }

  return yield* app.handle(
    new Request(`${PUBLIC_URL}/api/v1/attachments`, {
      body: Uint8Array.from(options.body ?? PNG).buffer,
      headers,
      method: "POST",
    })
  );
});

const download = Effect.fnUntraced(function* download(
  token: string | undefined,
  id: string
) {
  const app = yield* TestApp;

  return yield* app.handle(
    new Request(`${PUBLIC_URL}/api/v1/attachments/${id}`, {
      headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
    })
  );
});

const uploaded = Effect.fnUntraced(function* uploaded(
  token: string,
  options: Omit<NonNullable<Parameters<typeof upload>[0]>, "token"> = {}
) {
  const response = yield* upload({ ...options, token });

  expect(response.status).toBe(201);

  return yield* bodyOf(Uploaded, response);
});

describe("attachments over HTTP", () => {
  it.layer(withDirectory, { excludeTestServices: true })(
    "local store",
    (test) => {
      test.effect("round-trips a file with sandboxed, nosniff headers", () =>
        Effect.gen(function* roundTrip() {
          const { token } = yield* newPerson("uploader");
          const file = yield* uploaded(token);

          expect(file).toMatchObject({
            name: "pixel.png",
            size: PNG.byteLength,
            type: "image/png",
          });
          expect(file.id).toMatch(/^[A-Za-z0-9_-]{22}$/u);

          const response = yield* download(token, file.id);

          expect(response.status).toBe(200);
          expect(response.headers.get("content-type")).toBe("image/png");
          expect(response.headers.get("content-security-policy")).toBe(
            "sandbox"
          );
          expect(response.headers.get("x-content-type-options")).toBe(
            "nosniff"
          );
          expect(response.headers.get("content-disposition")).toBe("inline");

          expect(
            new Uint8Array(yield* Effect.promise(() => response.arrayBuffer()))
          ).toEqual(PNG);
        })
      );

      test.effect(
        "serves anything but images, video and plain text as a download",
        () =>
          Effect.gen(function* downloads() {
            const { token } = yield* newPerson("downloader");

            const page = yield* uploaded(token, {
              body: new TextEncoder().encode("<script>alert(1)</script>"),
              name: 'page "one".html',
              type: "text/html; charset=utf-8",
            });

            const vector = yield* uploaded(token, {
              body: new TextEncoder().encode("<svg/>"),
              name: "logo.svg",
              type: "image/svg+xml",
            });

            const note = yield* uploaded(token, {
              body: new TextEncoder().encode("hi"),
              name: "note.txt",
              type: "text/plain",
            });

            const html = yield* download(token, page.id);
            const svg = yield* download(token, vector.id);
            const text = yield* download(token, note.id);

            expect(html.headers.get("content-disposition")).toContain(
              'attachment; filename="page _one_.html"'
            );
            expect(html.headers.get("content-security-policy")).toBe("sandbox");
            expect(svg.headers.get("content-disposition")).toContain(
              "attachment"
            );
            expect(text.headers.get("content-disposition")).toBe("inline");
            expect(text.headers.get("content-type")).toBe(
              "text/plain; charset=utf-8"
            );
          })
      );

      test.effect("refuses files over the limit and empty bodies", () =>
        Effect.gen(function* limits() {
          const { token } = yield* newPerson("big");

          const atLimit = yield* upload({
            token,
            body: new Uint8Array(MAX_ATTACHMENT_BYTES),
          });

          const over = yield* upload({
            token,
            body: new Uint8Array(MAX_ATTACHMENT_BYTES + 1),
          });

          const empty = yield* upload({ body: new Uint8Array(), token });

          expect(atLimit.status).toBe(201);
          expect(over.status).toBe(413);
          expect((yield* bodyOf(Failure, over)).error.code).toBe(
            "payload_too_large"
          );
          expect(empty.status).toBe(400);
        })
      );

      test.effect("requires authentication to upload and to read", () =>
        Effect.gen(function* auth() {
          const { token } = yield* newPerson("owner");
          const file = yield* uploaded(token);

          const anonymousUpload = yield* upload();
          const anonymousRead = yield* download(undefined, file.id);

          expect(anonymousUpload.status).toBe(401);
          expect(anonymousRead.status).toBe(401);
        })
      );

      test.effect(
        "lets only the uploader or a reader of a carrying message read it",
        () =>
          Effect.gen(function* permissions() {
            const author = yield* newPerson("author");
            const stranger = yield* newPerson("stranger");
            const channel = yield* uniqueChannel("files");
            const file = yield* uploaded(author.token);

            expect((yield* download(author.token, file.id)).status).toBe(200);
            expect((yield* download(stranger.token, file.id)).status).toBe(403);

            const posted = yield* bodyOf(
              Posted,
              yield* call(
                "message_post",
                { attachments: [file.id], channel, text: "see file" },
                { token: author.token }
              )
            );

            expect(posted.attachments).toEqual([file.id]);
            expect((yield* download(stranger.token, file.id)).status).toBe(200);

            yield* call(
              "message_delete",
              { id: posted.id },
              { token: author.token }
            );

            expect((yield* download(stranger.token, file.id)).status).toBe(403);
            expect((yield* download(author.token, file.id)).status).toBe(200);
            expect((yield* download(author.token, "not-an-id")).status).toBe(
              404
            );
          })
      );

      test.effect(
        "refuses an unknown attachment id when posting or replying",
        () =>
          Effect.gen(function* unknownId() {
            const { token } = yield* newPerson("poster");
            const channel = yield* uniqueChannel("unknown");
            const bogus = "AAAAAAAAAAAAAAAAAAAAAA";

            const post = yield* call(
              "message_post",
              { attachments: [bogus], channel, text: "x" },
              { token }
            );

            expect(post.status).toBe(400);
            expect((yield* bodyOf(Failure, post)).error.code).toBe(
              "invalid_request"
            );

            const root = yield* bodyOf(
              Posted,
              yield* call("message_post", { channel, text: "root" }, { token })
            );

            const reply = yield* call(
              "message_reply",
              { attachments: [bogus], text: "x", to: root.id },
              { token }
            );

            expect(reply.status).toBe(400);
          })
      );

      test.effect(
        "documents the attachment routes in the OpenAPI document",
        () =>
          Effect.gen(function* openapi() {
            const app = yield* TestApp;

            const response = yield* app.handle(
              new Request(`${PUBLIC_URL}/api/v1/openapi.json`)
            );

            const document = yield* bodyOf(
              Schema.Struct({
                paths: Schema.Record(Schema.String, Schema.Unknown),
              }),
              response
            );

            expect(Object.keys(document.paths)).toEqual(
              expect.arrayContaining([
                "/api/v1/attachments",
                "/api/v1/attachments/{id}",
                "/api/v1/message_post",
              ])
            );
          })
      );

      test.effect("uploads through the client facade", () =>
        Effect.gen(function* viaClient() {
          const { token } = yield* newPerson("client-user");
          const url = yield* serveApp;
          const board = createClient({ token, url });

          const file = yield* Effect.promise(() =>
            board.attachments.upload(
              new File([PNG], "facade.png", { type: "image/png" })
            )
          );

          expect(file).toMatchObject({
            name: "facade.png",
            size: PNG.byteLength,
            type: "image/png",
          });

          const channel = yield* uniqueChannel("client-files");

          const posted = yield* Effect.promise(() =>
            board.post(channel, "with file", { attachments: [file.id] })
          );

          expect(posted.attachments).toEqual([file.id]);
        })
      );
    }
  );
});
