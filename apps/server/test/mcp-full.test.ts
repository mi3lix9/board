import { BunServices } from "@effect/platform-bun";
import { describe, expect, it } from "@effect/vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  CallToolResultSchema,
  CreateTaskResultSchema,
  ResourceUpdatedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { Duration, Effect, Option, Queue, Schema } from "effect";
import * as Digest from "effect/crypto/Digest";
import * as z from "zod";

import { BOARD_SKILL_FILES, loadBoardSkill } from "../src/board-skill.ts";
import {
  PUBLIC_URL,
  bodyOf,
  call,
  newPerson,
  serveApp,
  uniqueChannel,
  TestApp,
} from "./harness.ts";

const Posted = Schema.Struct({ id: Schema.String, text: Schema.String });

const Page = Schema.Struct({
  cursor: Schema.String,
  events: Schema.Array(Schema.Struct({ type: Schema.String })),
});

const Thread = Schema.Struct({
  replies: Schema.Array(Schema.Struct({ text: Schema.String })),
  root: Posted,
});

const SkillEntry = z.looseObject({
  frontmatter: z.looseObject({ description: z.string(), name: z.string() }),
  resources: z.array(
    z.looseObject({ digest: z.string(), size: z.number(), uri: z.string() })
  ),
  uri: z.string(),
});

const connect = Effect.fnUntraced(function* connect(token: string) {
  const base = yield* serveApp;
  const client = new Client({ name: "full-agent", version: "0.0.0" });

  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });

  yield* Effect.addFinalizer(() =>
    Effect.promise(() => client.close().catch(() => {}))
  );

  yield* Effect.promise(() => client.connect(transport));

  return client;
});

const postAs = Effect.fnUntraced(function* postAs(
  token: string,
  channel: string,
  text: string
) {
  const response = yield* call("message_post", { channel, text }, { token });

  return yield* bodyOf(Posted, response);
});

const sha256 = Effect.fnUntraced(function* sha256(text: string) {
  const digest = yield* Digest.Digest;

  return `sha256:${yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(text))}`;
});

const notifications = Effect.fnUntraced(function* notifications(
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

const takeWithin = (updates: Queue.Queue<string>, millis: number) =>
  Queue.take(updates).pipe(Effect.timeoutOption(Duration.millis(millis)));

const untilUpdate = (
  updates: Queue.Queue<string>,
  trigger: Effect.Effect<unknown, never, TestApp>
): Effect.Effect<string, never, TestApp> =>
  Effect.gen(function* post() {
    yield* trigger;

    const received = yield* takeWithin(updates, 200);

    return Option.isSome(received)
      ? received.value
      : yield* untilUpdate(updates, trigger);
  });

const settledStatus = (client: Client, taskId: string) => {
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

const startWaitTask = (client: Client, channel: string, after: string) =>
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

const headOf = (client: Client) =>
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

describe("full MCP surface over Streamable HTTP", () => {
  it.layer(TestApp.layer, { excludeTestServices: true })(
    "with the SDK client",
    (test) => {
      test.effect("lists, gets and reads the board skill", () =>
        Effect.gen(function* skills() {
          const { token } = yield* newPerson("skill-reader");
          const client = yield* connect(token);

          expect(client.getServerCapabilities()?.extensions).toMatchObject({
            "io.modelcontextprotocol/skills": { directoryRead: true },
          });

          const listed = yield* Effect.promise(() =>
            client.request(
              { method: "skills/list" },
              z.looseObject({ skills: z.array(SkillEntry) })
            )
          );

          const entry = listed.skills.find(
            (candidate) => candidate.frontmatter.name === "board"
          );

          expect(entry?.uri).toBe("skill://board/SKILL.md");

          const files = yield* loadBoardSkill.pipe(
            Effect.provide(BunServices.layer),
            Effect.orDie
          );

          expect(
            entry?.resources.map((resource) => resource.uri).toSorted()
          ).toEqual(
            BOARD_SKILL_FILES.map((file) => `skill://board/${file}`).toSorted()
          );

          for (const file of BOARD_SKILL_FILES) {
            const resource = entry?.resources.find(
              (candidate) => candidate.uri === `skill://board/${file}`
            );

            expect(resource?.digest).toBe(
              yield* sha256(files[file] ?? "").pipe(
                Effect.provide(Digest.layerWebCrypto),
                Effect.orDie
              )
            );
          }

          const got = yield* Effect.promise(() =>
            client.request(
              {
                method: "skills/get",
                params: { uri: "skill://board/SKILL.md" },
              },
              z.looseObject({ skill: SkillEntry })
            )
          );

          expect(got.skill).toEqual(entry);

          const read = yield* Effect.promise(() =>
            client.readResource({ uri: "skill://board/SKILL.md" })
          );

          expect(read.contents[0]).toMatchObject({
            text: files["SKILL.md"],
            uri: "skill://board/SKILL.md",
          });
        })
      );

      test.effect("serves the skill over HTTP for non-MCP agents", () =>
        Effect.gen(function* http() {
          const app = yield* TestApp;

          const files = yield* loadBoardSkill.pipe(
            Effect.provide(BunServices.layer),
            Effect.orDie
          );

          const response = yield* app.handle(
            new Request(`${PUBLIC_URL}/api/v1/skills/board`)
          );

          expect(response.status).toBe(200);
          expect(yield* Effect.promise(() => response.text())).toBe(
            files["SKILL.md"]
          );

          const reference = yield* app.handle(
            new Request(`${PUBLIC_URL}/api/v1/skills/board/references/tasks.md`)
          );

          expect(yield* Effect.promise(() => reference.text())).toBe(
            files["references/tasks.md"]
          );

          const missing = yield* app.handle(
            new Request(`${PUBLIC_URL}/api/v1/skills/board/nope.md`)
          );

          expect(missing.status).toBe(404);
        })
      );

      test.effect("lists and reads board resources", () =>
        Effect.gen(function* resources() {
          const { token } = yield* newPerson("resource-reader");
          const client = yield* connect(token);
          const channel = yield* uniqueChannel("res");
          const root = yield* postAs(token, channel, "a thread to read");

          const listed = yield* Effect.promise(() => client.listResources());
          const uris = listed.resources.map((resource) => resource.uri);

          expect(uris).toContain("board://channels");
          expect(uris).toContain("board://tasks");
          expect(uris).toContain(`board://channels/${channel}`);

          const templates = yield* Effect.promise(() =>
            client.listResourceTemplates()
          );

          expect(
            templates.resourceTemplates.map((template) => template.uriTemplate)
          ).toEqual([
            "board://channels/{+path}",
            "board://threads/{id}",
            "board://tasks/{id}",
          ]);

          const thread = yield* Effect.promise(() =>
            client.readResource({ uri: `board://threads/${root.id}` })
          );

          const [content] = thread.contents;

          expect(content).toMatchObject({ mimeType: "application/json" });

          const decoded = yield* Schema.decodeEffect(
            Schema.fromJsonString(Thread)
          )(
            content !== undefined && "text" in content ? content.text : ""
          ).pipe(Effect.orDie);

          expect(decoded.root.text).toBe("a thread to read");

          const channels = yield* Effect.promise(() =>
            client.readResource({ uri: `board://channels/${channel}` })
          );

          expect(JSON.stringify(channels.contents)).toContain(
            "a thread to read"
          );

          const missing = yield* Effect.promise(() =>
            client
              .readResource({ uri: "board://threads/does-not-exist" })
              .then(() => "found")
              .catch(() => "missing")
          );

          expect(missing).toBe("missing");
        })
      );

      test.effect(
        "notifies a channel subscriber only for posts in that channel",
        () =>
          Effect.gen(function* subscription() {
            const { token } = yield* newPerson("subscriber");
            const other = yield* newPerson("poster");
            const client = yield* connect(token);
            const channel = yield* uniqueChannel("sub");
            const elsewhere = yield* uniqueChannel("elsewhere");
            const uri = `board://channels/${channel}`;
            const updates = yield* notifications(client);

            yield* Effect.promise(() => client.subscribeResource({ uri }));

            const first = yield* untilUpdate(
              updates,
              postAs(other.token, channel, "hello subscriber")
            );

            expect(first).toBe(uri);

            yield* Effect.sleep("300 millis");
            yield* Queue.clear(updates);

            yield* postAs(other.token, elsewhere, "not for you");
            yield* postAs(other.token, channel, "for you");

            expect(yield* takeWithin(updates, 5000)).toEqual(Option.some(uri));

            yield* Effect.promise(() => client.ping());
            expect(yield* Queue.size(updates)).toBe(0);

            yield* Effect.promise(() => client.unsubscribeResource({ uri }));

            yield* postAs(other.token, channel, "after unsubscribe");
            yield* Effect.promise(() => client.ping());

            expect(yield* takeWithin(updates, 500)).toEqual(Option.none());
          })
      );

      test.effect("notifies a thread subscriber when a reply arrives", () =>
        Effect.gen(function* threadSubscription() {
          const { token } = yield* newPerson("thread-subscriber");
          const other = yield* newPerson("replier");
          const client = yield* connect(token);
          const channel = yield* uniqueChannel("thr");
          const root = yield* postAs(other.token, channel, "root");
          const uri = `board://threads/${root.id}`;
          const updates = yield* notifications(client);

          yield* Effect.promise(() => client.subscribeResource({ uri }));

          const received = yield* untilUpdate(
            updates,
            call(
              "message_reply",
              { text: "a reply", to: root.id },
              { token: other.token }
            )
          );

          expect(received).toBe(uri);
        })
      );

      test.effect("runs board_wait as an MCP task to completion", () =>
        Effect.gen(function* waitTask() {
          const { token } = yield* newPerson("task-waiter");
          const client = yield* connect(token);
          const channel = yield* uniqueChannel("wait");
          const head = yield* headOf(client);
          const created = yield* startWaitTask(client, channel, head.cursor);

          expect(created.task.status).toBe("working");

          const working = yield* Effect.promise(() =>
            client.experimental.tasks.getTask(created.task.taskId)
          );

          expect(working.status).toBe("working");

          yield* postAs(token, channel, "wake up");

          expect(yield* settledStatus(client, created.task.taskId)).toBe(
            "completed"
          );

          const result = yield* Effect.promise(() =>
            client.experimental.tasks.getTaskResult(
              created.task.taskId,
              CallToolResultSchema
            )
          );

          const page = yield* Schema.decodeUnknownEffect(Page)(
            result.structuredContent
          ).pipe(Effect.orDie);

          expect(page.events.map((event) => event.type)).toContain(
            "message.posted"
          );
        })
      );

      test.effect("ends a task-augmented board_wait on tasks/cancel", () =>
        Effect.gen(function* cancelTask() {
          const { token } = yield* newPerson("task-canceller");
          const client = yield* connect(token);
          const channel = yield* uniqueChannel("cancel");
          const head = yield* headOf(client);
          const created = yield* startWaitTask(client, channel, head.cursor);

          yield* Effect.promise(() =>
            client.experimental.tasks.cancelTask(created.task.taskId)
          );

          expect(yield* settledStatus(client, created.task.taskId)).toBe(
            "cancelled"
          );
        })
      );

      test.effect(
        "reports progress while board_wait holds past one slice",
        () =>
          Effect.gen(function* progress() {
            const { token } = yield* newPerson("progress-waiter");
            const client = yield* connect(token);
            const channel = yield* uniqueChannel("progress");
            const seen: number[] = [];

            const result = yield* Effect.promise(() =>
              client.request(
                {
                  method: "tools/call",
                  params: {
                    arguments: { filter: { channel }, timeout: 11 },
                    name: "board_wait",
                  },
                },
                CallToolResultSchema,
                {
                  onprogress: (update) => {
                    seen.push(update.progress);
                  },
                }
              )
            );

            const page = yield* Schema.decodeUnknownEffect(Page)(
              result.structuredContent
            ).pipe(Effect.orDie);

            expect(page.events).toEqual([]);
            expect(seen.length).toBeGreaterThanOrEqual(2);
            expect(seen[0]).toBe(0);
          }),
        { timeout: 30_000 }
      );
    }
  );
});
