import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  CreateTaskResultSchema,
  ResourceUpdatedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { Duration, Effect, Queue, Schema } from "effect";

import { serveApp } from "./harness.ts";

export const Page = Schema.Struct({
  cursor: Schema.String,
  events: Schema.Array(Schema.Struct({ type: Schema.String })),
});

export const connect = Effect.fnUntraced(function* connect(
  token: string,
  headers: Readonly<Record<string, string>> = {}
) {
  const base = yield* serveApp;
  const client = new Client({ name: "full-agent", version: "0.0.0" });

  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { ...headers, authorization: `Bearer ${token}` } },
  });

  yield* Effect.addFinalizer(() =>
    Effect.tryPromise(() => client.close()).pipe(Effect.ignore)
  );

  yield* Effect.promise(() => client.connect(transport));

  return client;
});

export const notifications = Effect.fnUntraced(function* notifications(
  client: Client
) {
  const updates = yield* Queue.unbounded<string>();

  client.setNotificationHandler(
    ResourceUpdatedNotificationSchema,
    (notification) => {
      Queue.offerUnsafe(updates, notification.params.uri);
    }
  );

  return updates;
});

export const takeWithin = (updates: Queue.Queue<string>, millis: number) =>
  Queue.take(updates).pipe(Effect.timeoutOption(Duration.millis(millis)));

export const settledStatus = (client: Client, taskId: string) => {
  const poll: Effect.Effect<string> = Effect.gen(function* check() {
    const task = yield* Effect.promise(() =>
      client.experimental.tasks.getTask(taskId)
    );

    return task.status === "working"
      ? yield* Effect.sleep("50 millis").pipe(Effect.andThen(poll))
      : task.status;
  });

  return poll;
};

export const startWaitTask = (client: Client, channel: string, after: string) =>
  Effect.promise(() =>
    client.request(
      {
        method: "tools/call",
        params: {
          arguments: { after, filter: { channel }, timeout: 120 },
          name: "board_wait",
          task: { ttl: 300_000 },
        },
      },
      CreateTaskResultSchema
    )
  );

export const headOf = (client: Client) =>
  Effect.promise(() =>
    client.callTool({ arguments: { limit: 1 }, name: "board_events" })
  ).pipe(
    Effect.flatMap(
      Schema.decodeUnknownEffect(
        Schema.Struct({ structuredContent: Schema.Unknown })
      )
    ),
    Effect.flatMap((result) =>
      Schema.decodeUnknownEffect(Page)(result.structuredContent)
    ),
    Effect.orDie
  );
