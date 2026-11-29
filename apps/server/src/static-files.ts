import type { Option } from "effect";
import { Effect, FileSystem, Path } from "effect";

const CONTENT_TYPES = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json"],
  [".map", "application/json"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".txt", "text/plain; charset=utf-8"],
  [".webp", "image/webp"],
  [".woff2", "font/woff2"],
]);

export const staticFiles = (root: string) =>
  Effect.gen(function* makeStaticFiles() {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const base = path.resolve(root);
    const index = path.join(base, "index.html");

    const available = yield* fs
      .exists(index)
      .pipe(Effect.orElseSucceed(() => false));

    const read = (file: string) =>
      fs.readFile(file).pipe(
        Effect.map(
          (bytes) =>
            new Response(bytes, {
              headers: {
                "content-type":
                  CONTENT_TYPES.get(path.extname(file)) ??
                  "application/octet-stream",
              },
            })
        ),
        Effect.option
      );

    const serve = (
      pathname: string
    ): Effect.Effect<Option.Option<Response>> => {
      if (!available) {
        return Effect.succeedNone;
      }

      const decoded = Effect.try(() => decodeURIComponent(pathname)).pipe(
        Effect.orElseSucceed(() => "/")
      );

      return decoded.pipe(
        Effect.flatMap((relative) => {
          const candidate = path.join(base, path.normalize(relative));

          const inside =
            candidate === base || candidate.startsWith(`${base}${path.sep}`);

          if (!inside) {
            return Effect.succeedNone;
          }

          return fs.stat(candidate).pipe(
            Effect.map((info) => info.type === "File"),
            Effect.orElseSucceed(() => false),
            Effect.flatMap((isFile) => {
              if (isFile) {
                return read(candidate);
              }

              return path.extname(relative) === ""
                ? read(index)
                : Effect.succeedNone;
            })
          );
        })
      );
    };

    return { available, serve };
  });
