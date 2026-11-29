import { Effect, FileSystem, Option, Path } from "effect";

import { AttachmentStoreError, requireAttachmentId } from "./store.ts";
import type { AttachmentStoreService } from "./store.ts";

const failure =
  (operation: "put" | "get" | "head", directory: string) =>
  (cause: { readonly message: string }) =>
    new AttachmentStoreError({
      message: `The attachment directory ${directory} refused the ${operation}: ${cause.message}. Fix: make \`ATTACHMENTS_DIR\` a writable directory, or mount a volume there.`,
      operation,
    });

export const makeLocalStore = (directory: string) =>
  Effect.gen(function* localStore() {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const fileOf = (id: string) => path.join(directory, id);

    const put: AttachmentStoreService["put"] = (id, bytes) =>
      Effect.gen(function* write() {
        yield* requireAttachmentId("put", id);
        yield* fs.makeDirectory(directory, { recursive: true });
        const partial = `${fileOf(id)}.partial`;
        yield* fs.writeFile(partial, bytes);
        yield* fs.rename(partial, fileOf(id));
      }).pipe(
        Effect.catchTag("PlatformError", (cause) =>
          Effect.fail(failure("put", directory)(cause))
        )
      );

    const exists = (id: string) =>
      fs.exists(fileOf(id)).pipe(Effect.orElseSucceed(() => false));

    const get: AttachmentStoreService["get"] = (id) =>
      Effect.gen(function* read() {
        yield* requireAttachmentId("get", id);

        if (!(yield* exists(id))) {
          return Option.none<Uint8Array>();
        }

        return Option.some(yield* fs.readFile(fileOf(id)));
      }).pipe(
        Effect.catchTag("PlatformError", (cause) =>
          Effect.fail(failure("get", directory)(cause))
        )
      );

    const head: AttachmentStoreService["head"] = (id) =>
      Effect.gen(function* stat() {
        yield* requireAttachmentId("head", id);

        if (!(yield* exists(id))) {
          return Option.none<{ readonly size: number }>();
        }

        const info = yield* fs.stat(fileOf(id));

        return Option.some({ size: Number(info.size) });
      }).pipe(
        Effect.catchTag("PlatformError", (cause) =>
          Effect.fail(failure("head", directory)(cause))
        )
      );

    return { get, head, put } satisfies AttachmentStoreService;
  });
