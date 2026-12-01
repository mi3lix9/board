import { lookup } from "node:dns/promises";
import { connect } from "node:net";

import { Effect } from "effect";

export const portInUse = (port: number) =>
  Effect.callback<boolean>((resume) => {
    const socket = connect({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resume(Effect.succeed(true));
    });
    socket.once("error", () => {
      resume(Effect.succeed(false));
    });

    return Effect.sync(() => {
      socket.destroy();
    });
  });

export const resolves = (host: string) =>
  Effect.tryPromise({
    catch: () => "unresolved" as const,
    try: () => lookup(host),
  }).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false)
  );
