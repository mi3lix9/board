// oxlint-disable unicorn/no-useless-undefined, typescript/no-invalid-void-type -- Effect's unit value is `undefined` of type `void`: `Deferred<void>` and `PubSub<void>` need an explicit `undefined` to signal.
// @effect-diagnostics-next-line nodeBuiltinImport:off -- This integration test needs an independent SHA-256 oracle for skill digests.
import { createHash } from "node:crypto";

import { BunHttpServer } from "@effect/platform-bun";
import { describe, expect, it } from "@effect/vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  CallToolResultSchema,
  CreateTaskResultSchema,
  ResourceUpdatedNotificationSchema,
  TaskStatusNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  Arbitrary,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  PubSub,
  Queue,
  Ref,
  Schema,
  Stream,
} from "effect";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as z from "zod";

import { defineContract, implement } from "../src/index.js";
import { compileSkill, fileContents } from "../src/mcp-skills.js";
import { McpProgress, toMcpServer } from "../src/to-mcp-server.js";
import type {
  McpResourceContents,
  McpServerHandle,
} from "../src/to-mcp-server.js";
import { Greeter, NotFound, echo, greet } from "./fixtures.js";

class Principal extends Context.Service<Principal, { readonly name: string }>()(
  "@mighty-board/capability/test/Principal"
) {}

const workContract = defineContract("work", {
  description: "Do three steps of work",
  failure: Schema.Never,
  input: Schema.Struct({ steps: Schema.Finite }),
  output: Schema.Struct({ steps: Schema.Finite }),
});

const gatedContract = defineContract("gated", {
  description: "Wait for a release signal, then finish",
  failure: Schema.Never,
  input: Schema.Struct({ steps: Schema.Finite }),
  output: Schema.Struct({ steps: Schema.Finite }),
});

const hangContract = defineContract("hang", {
  description: "Report once, then wait until cancelled",
  failure: Schema.Never,
  input: Schema.Struct({}),
  output: Schema.Struct({ finished: Schema.Boolean }),
});

const shoutContract = defineContract("shout", {
  annotations: { readOnly: true },
  description: "Uppercase text",
  failure: Schema.Never,
  input: Schema.Struct({ text: Schema.String }),
  output: Schema.String,
});

const whoamiContract = defineContract("whoami", {
  description: "Name the authenticated principal",
  failure: Schema.Never,
  input: Schema.Struct({}),
  output: Schema.Struct({ name: Schema.String }),
});

const makeCapabilities = (hangState: {
  readonly started: Deferred.Deferred<void>;
  readonly interrupted: Deferred.Deferred<void>;
  readonly release: Deferred.Deferred<void>;
}) => [
  echo,
  greet,
  implement(workContract, ({ steps }) =>
    Effect.gen(function* work() {
      yield* Effect.forEach(
        Array.from({ length: steps }, (_, index) => index + 1),
        (step) => McpProgress.report(step, steps, `step ${step}`),
        { discard: true }
      );

      return { steps };
    })
  ),
  implement(gatedContract, ({ steps }) =>
    Deferred.await(hangState.release).pipe(Effect.as({ steps }))
  ),
  implement(hangContract, () =>
    Effect.gen(function* hang() {
      yield* McpProgress.report(1, 2, "started");
      yield* Deferred.succeed(hangState.started, undefined);

      return yield* Effect.never;
    }).pipe(
      Effect.onInterrupt(() =>
        Deferred.succeed(hangState.interrupted, undefined)
      )
    )
  ),
  implement(shoutContract, ({ text }) => Effect.succeed(text.toUpperCase())),
  implement(whoamiContract, () =>
    Principal.use(({ name }) => Effect.succeed({ name }))
  ),
];

const serveHandle = (mcp: McpServerHandle) =>
  HttpServer.serve(
    Effect.gen(function* route() {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const web = yield* HttpServerRequest.toWeb(request);
      const response = yield* mcp.handle(web);

      return HttpServerResponse.fromWeb(response);
    }).pipe(Effect.orDie)
  ).pipe(
    Layer.provideMerge(BunHttpServer.layer({ hostname: "127.0.0.1", port: 0 }))
  );

const connect = (mcp: McpServerHandle, headers?: Record<string, string>) =>
  Effect.gen(function* connectClient() {
    const context = yield* Layer.build(serveHandle(mcp));
    const server = Context.get(context, HttpServer.HttpServer);
    const url = `${HttpServer.formatAddress(server.address)}/mcp`;
    const client = new Client({ name: "test-client", version: "0.0.0" });

    const transport = new StreamableHTTPClientTransport(
      new URL(url),
      headers === undefined ? undefined : { requestInit: { headers } }
    );

    yield* Effect.addFinalizer(() =>
      Effect.promise(() => client.close().catch(() => {}))
    );

    yield* Effect.promise(() => client.connect(transport));

    return { client, transport, url };
  });

const inbox = <A>(
  register: (push: (value: A) => void) => void
): Effect.Effect<Queue.Queue<A>> =>
  Effect.gen(function* makeInbox() {
    const queue = yield* Queue.unbounded<A>();
    register((value) => {
      Queue.offerUnsafe(queue, value);
    });

    return queue;
  });

const takeWithin = <A>(queue: Queue.Queue<A>, seconds = 5) =>
  Queue.take(queue).pipe(
    Effect.timeoutOrElse({
      duration: Duration.seconds(seconds),
      orElse: () => Effect.die(new Error("timed out waiting for a message")),
    })
  );

const startState = Effect.gen(function* startState() {
  return {
    interrupted: yield* Deferred.make<void>(),
    release: yield* Deferred.make<void>(),
    started: yield* Deferred.make<void>(),
  };
});

const buildMcp = Effect.gen(function* buildMcp() {
  const state = yield* startState;

  const mcp = yield* toMcpServer(makeCapabilities(state), {
    name: "test-mcp",
    provide: () => Effect.succeed(Context.make(Principal, { name: "default" })),
    taskPollInterval: 20,
    taskSupport: { gated: "optional", hang: "required", work: "optional" },
    version: "1.2.3",
  }).pipe(Effect.provide(Greeter.layer));

  return { mcp, state };
});

const sha256 = (bytes: Uint8Array) =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

const SKILL_MD = `---
name: board
description: How to work on the board.
---
# Board

Read the channel, then act.
`;

const SkillEntry = z.looseObject({
  frontmatter: z.looseObject({ description: z.string(), name: z.string() }),
  resources: z.array(
    z.object({ digest: z.string(), size: z.number(), uri: z.string() })
  ),
  uri: z.string(),
});

const callTool = (
  client: Client,
  params: Parameters<Client["callTool"]>[0],
  options?: Parameters<Client["callTool"]>[2]
) =>
  Effect.promise(() => client.callTool(params, undefined, options)).pipe(
    Effect.map((result) => CallToolResultSchema.parse(result))
  );

const textContent = (result: CallToolResult) =>
  z
    .array(z.object({ text: z.string() }))
    .min(1)
    .parse(result.content)[0]?.text ?? "";

describe("toMcpServer over Streamable HTTP", () => {
  it.effect("lists tools with schemas, annotations and task support", () =>
    Effect.gen(function* listsTools() {
      const { mcp } = yield* buildMcp;
      const { client } = yield* connect(mcp);

      expect(client.getServerVersion()).toMatchObject({
        name: "test-mcp",
        version: "1.2.3",
      });

      const { tools } = yield* Effect.promise(() => client.listTools());
      const byName = new Map(tools.map((tool) => [tool.name, tool]));

      expect([...byName.keys()].toSorted()).toEqual([
        "echo",
        "gated",
        "greet",
        "hang",
        "shout",
        "whoami",
        "work",
      ]);

      const echoTool = byName.get("echo");
      expect(echoTool?.inputSchema.type).toBe("object");
      expect(echoTool?.inputSchema.required).toEqual(["text"]);
      expect(echoTool?.annotations).toMatchObject({
        idempotentHint: true,
        readOnlyHint: true,
      });
      expect(echoTool?.outputSchema?.type).toBe("object");
      expect(echoTool?.execution).toBeUndefined();
      expect(byName.get("work")?.execution?.taskSupport).toBe("optional");
      expect(byName.get("hang")?.execution?.taskSupport).toBe("required");
      expect(byName.get("whoami")?.inputSchema.properties).toEqual({});
    })
  );

  it.effect("returns structured output for a successful call", () =>
    Effect.gen(function* callsTool() {
      const { mcp } = yield* buildMcp;
      const { client } = yield* connect(mcp);

      yield* Effect.promise(() => client.listTools());

      const result = yield* callTool(client, {
        arguments: { text: "ab", times: 2 },
        name: "echo",
      });

      expect(result.isError).toBeUndefined();
      expect(result.structuredContent).toEqual({ text: "abab" });
      expect(JSON.parse(textContent(result))).toEqual({ text: "abab" });
    })
  );

  it.effect("wraps a non-object output under result", () =>
    Effect.gen(function* wrapsOutput() {
      const { mcp } = yield* buildMcp;
      const { client } = yield* connect(mcp);

      const { tools } = yield* Effect.promise(() => client.listTools());

      expect(
        tools.find((tool) => tool.name === "shout")?.outputSchema
      ).toMatchObject({
        required: ["result"],
        type: "object",
      });

      const result = yield* callTool(client, {
        arguments: { text: "hi" },
        name: "shout",
      });

      expect(result.structuredContent).toEqual({ result: "HI" });
    })
  );

  it.effect(
    "maps a typed failure to an isError result with its encoded form",
    () =>
      Effect.gen(function* mapsFailure() {
        const { mcp } = yield* buildMcp;
        const { client } = yield* connect(mcp);

        const result = yield* callTool(client, {
          arguments: { name: "nobody" },
          name: "greet",
        });

        expect(result.isError).toBe(true);

        const encoded = yield* Schema.encodeEffect(NotFound)(
          new NotFound({ subject: "nobody" })
        );

        expect(JSON.parse(textContent(result))).toEqual(encoded);
      })
  );

  it.effect("reports undecodable arguments as an isError result", () =>
    Effect.gen(function* rejectsArguments() {
      const { mcp } = yield* buildMcp;
      const { client } = yield* connect(mcp);

      const result = yield* callTool(client, {
        arguments: { text: 7 },
        name: "echo",
      });

      expect(result.isError).toBe(true);
      expect(textContent(result)).toContain("Invalid arguments for echo");
    })
  );

  it.effect("supplies the per-request context from provide", () =>
    Effect.gen(function* providesPrincipal() {
      const state = yield* startState;

      const mcp = yield* toMcpServer(makeCapabilities(state), {
        name: "auth-mcp",
        provide: (request) => {
          const name = request.headers
            .get("authorization")
            ?.replace(/^Bearer /u, "");

          return name === undefined
            ? Effect.fail(new Response("unauthorized", { status: 401 }))
            : Effect.succeed(Context.make(Principal, { name }));
        },
        version: "0.0.0",
      }).pipe(Effect.provide(Greeter.layer));

      const denied = yield* mcp.handle(
        new Request("http://localhost/mcp", { method: "POST" })
      );

      expect(denied.status).toBe(401);

      const { client } = yield* connect(mcp, { authorization: "Bearer alice" });

      const result = yield* callTool(client, { arguments: {}, name: "whoami" });

      expect(result.structuredContent).toEqual({ name: "alice" });
    })
  );

  it.effect("reports progress for a call that carries a progress token", () =>
    Effect.gen(function* reportsProgress() {
      const { mcp } = yield* buildMcp;
      const { client } = yield* connect(mcp);

      const events: { progress: number; total?: number | undefined }[] = [];

      const result = yield* callTool(
        client,
        { arguments: { steps: 3 }, name: "work" },
        {
          onprogress: (progress) => {
            events.push(progress);
          },
        }
      );

      expect(result.structuredContent).toEqual({ steps: 3 });
      expect(events.map((event) => event.progress)).toEqual([1, 2, 3]);
      expect(events.every((event) => event.total === 3)).toBe(true);
    })
  );

  it.effect(
    "runs a task-augmented call to completion with status notifications",
    () =>
      Effect.gen(function* runsTask() {
        const { mcp, state } = yield* buildMcp;
        const { client } = yield* connect(mcp);

        const statuses = yield* inbox<string>((push) => {
          client.setNotificationHandler(
            TaskStatusNotificationSchema,
            (notification) => {
              push(notification.params.status);
            }
          );
        });

        const created = yield* Effect.promise(() =>
          client.request(
            {
              method: "tools/call",
              params: {
                arguments: { steps: 2 },
                name: "gated",
                task: { ttl: 60_000 },
              },
            },
            CreateTaskResultSchema
          )
        );

        expect(created.task.status).toBe("working");
        expect(created.task.pollInterval).toBe(20);

        const early = yield* Effect.promise(() =>
          client.experimental.tasks.getTask(created.task.taskId)
        );

        expect(early.status).toBe("working");

        yield* Deferred.succeed(state.release, undefined);

        const untilDone: Effect.Effect<string> = Effect.gen(function* poll() {
          const task = yield* Effect.promise(() =>
            client.experimental.tasks.getTask(created.task.taskId)
          );

          return task.status === "working" ? yield* untilDone : task.status;
        });

        expect(yield* untilDone).toBe("completed");

        const result = yield* Effect.promise(() =>
          client.experimental.tasks.getTaskResult(
            created.task.taskId,
            CallToolResultSchema
          )
        );

        expect(result.structuredContent).toEqual({ steps: 2 });
        expect(yield* takeWithin(statuses)).toBe("completed");

        const listed = yield* Effect.promise(() =>
          client.experimental.tasks.listTasks()
        );

        expect(listed.tasks.map((task) => task.taskId)).toContain(
          created.task.taskId
        );
      })
  );

  it.effect("cancels a running task and interrupts its fiber", () =>
    Effect.gen(function* cancelsTask() {
      const { mcp, state } = yield* buildMcp;
      const { client } = yield* connect(mcp);

      const statuses = yield* inbox<string>((push) => {
        client.setNotificationHandler(
          TaskStatusNotificationSchema,
          (notification) => {
            push(notification.params.status);
          }
        );
      });

      const created = yield* Effect.promise(() =>
        client.request(
          {
            method: "tools/call",
            params: { arguments: {}, name: "hang", task: { ttl: 60_000 } },
          },
          CreateTaskResultSchema
        )
      );

      yield* Deferred.await(state.started);

      expect(
        (yield* Effect.promise(() =>
          client.experimental.tasks.getTask(created.task.taskId)
        )).status
      ).toBe("working");

      const cancelled = yield* Effect.promise(() =>
        client.experimental.tasks.cancelTask(created.task.taskId)
      );

      expect(cancelled.status).toBe("cancelled");
      yield* Deferred.await(state.interrupted).pipe(
        Effect.timeoutOrElse({
          duration: Duration.seconds(5),
          orElse: () => Effect.die(new Error("fiber was not interrupted")),
        })
      );
      expect(yield* takeWithin(statuses)).toBe("cancelled");
    })
  );

  it.effect("requires task augmentation for a task-required tool", () =>
    Effect.gen(function* requiresTask() {
      const { mcp } = yield* buildMcp;
      const { client } = yield* connect(mcp);

      const exit = yield* Effect.exit(
        callTool(client, { arguments: {}, name: "hang" })
      );

      expect(Exit.isFailure(exit)).toBe(true);
      expect(String(exit)).toContain("requires task augmentation");
    })
  );

  it.effect("serves skills with a manifest whose digests match the bytes", () =>
    Effect.gen(function* servesSkills() {
      const mcp = yield* toMcpServer([echo], {
        name: "skills-mcp",
        skills: [
          {
            files: {
              "SKILL.md": SKILL_MD,
              "references/api.md": "# API\n",
              "scripts/run.bin": new Uint8Array([0, 255, 1, 254]),
            },
            uri: "skill://board",
          },
        ],
        version: "0.0.0",
      });

      const { client } = yield* connect(mcp);

      expect(client.getServerCapabilities()?.extensions).toMatchObject({
        "io.modelcontextprotocol/skills": { directoryRead: true },
      });

      const listed = yield* Effect.promise(() =>
        client.request(
          { method: "skills/list" },
          z.looseObject({ skills: z.array(SkillEntry) })
        )
      );

      expect(listed.skills).toHaveLength(1);
      const [entry] = listed.skills;
      expect(entry?.uri).toBe("skill://board/SKILL.md");
      expect(entry?.frontmatter.name).toBe("board");

      const got = yield* Effect.promise(() =>
        client.request(
          { method: "skills/get", params: { uri: "skill://board/SKILL.md" } },
          z.looseObject({ skill: SkillEntry })
        )
      );

      expect(got.skill).toEqual(entry);

      const expected = new Map([
        ["skill://board/SKILL.md", new TextEncoder().encode(SKILL_MD)],
        [
          "skill://board/references/api.md",
          new TextEncoder().encode("# API\n"),
        ],
        ["skill://board/scripts/run.bin", new Uint8Array([0, 255, 1, 254])],
      ]);

      expect(
        entry?.resources.map((resource) => resource.uri).toSorted()
      ).toEqual([...expected.keys()].toSorted());

      for (const resource of entry?.resources ?? []) {
        const bytes = expected.get(resource.uri);
        expect(resource.digest).toBe(sha256(bytes ?? new Uint8Array()));
        expect(resource.size).toBe(bytes?.byteLength);

        const read = yield* Effect.promise(() =>
          client.readResource({ uri: resource.uri })
        );

        const [content] = read.contents;

        const served =
          content !== undefined && "text" in content
            ? new TextEncoder().encode(content.text)
            : Uint8Array.from(Buffer.from(String(content?.blob), "base64"));

        expect(sha256(served)).toBe(resource.digest);
      }

      const resources = yield* Effect.promise(() => client.listResources());
      expect(resources.resources.map((resource) => resource.uri)).toContain(
        "skill://board/SKILL.md"
      );

      const directory = yield* Effect.promise(() =>
        client.request(
          {
            method: "resources/directory/read",
            params: { uri: "skill://board" },
          },
          z.looseObject({
            resources: z.array(z.looseObject({ uri: z.string() })),
          })
        )
      );

      expect(directory.resources.map((child) => child.uri).toSorted()).toEqual([
        "skill://board/SKILL.md",
        "skill://board/references",
        "skill://board/scripts",
      ]);
    })
  );

  it.effect(
    "rejects a skill whose frontmatter name differs from its path",
    () =>
      Effect.gen(function* rejectsSkill() {
        const failure = yield* toMcpServer([echo], {
          name: "bad",
          skills: [{ files: { "SKILL.md": SKILL_MD }, uri: "skill://other" }],
          version: "0.0.0",
        }).pipe(Effect.flip);

        expect(failure._tag).toBe("McpSkillInvalid");
        expect(failure.message).toContain("Fix:");
      })
  );

  it.effect("notifies a subscriber on change and stops after unsubscribe", () =>
    Effect.gen(function* subscribes() {
      const changes = yield* PubSub.unbounded<void>();
      const active = yield* Ref.make(0);

      const contents: readonly McpResourceContents[] = [
        { mimeType: "text/plain", text: "v1", uri: "test://counter" },
      ];

      const mcp = yield* toMcpServer([echo], {
        name: "resources-mcp",
        resources: {
          list: () =>
            Effect.succeed([{ name: "counter", uri: "test://counter" }]),
          read: (uri) =>
            Effect.succeed(contents.filter((item) => item.uri === uri)),
          subscribe: () =>
            Stream.unwrap(
              PubSub.subscribe(changes).pipe(
                Effect.map(Stream.fromSubscription),
                Effect.tap(() => Ref.update(active, (count) => count + 1))
              )
            ).pipe(Stream.ensuring(Ref.update(active, (count) => count - 1))),
          templates: [{ name: "counter", uriTemplate: "test://counter/{id}" }],
        },
        version: "0.0.0",
      });

      const { client } = yield* connect(mcp);

      const updates = yield* inbox<string>((push) => {
        client.setNotificationHandler(
          ResourceUpdatedNotificationSchema,
          (notification) => {
            push(notification.params.uri);
          }
        );
      });

      const listed = yield* Effect.promise(() => client.listResources());
      expect(listed.resources.map((resource) => resource.uri)).toEqual([
        "test://counter",
      ]);

      const templates = yield* Effect.promise(() =>
        client.listResourceTemplates()
      );

      expect(templates.resourceTemplates).toHaveLength(1);

      const read = yield* Effect.promise(() =>
        client.readResource({ uri: "test://counter" })
      );

      expect(read.contents).toEqual([
        { mimeType: "text/plain", text: "v1", uri: "test://counter" },
      ]);

      yield* Effect.promise(() =>
        client.subscribeResource({ uri: "test://counter" })
      );

      const untilUpdate: Effect.Effect<string> = Effect.gen(
        function* publishUntil() {
          yield* PubSub.publish(changes, undefined);

          const received = yield* Queue.take(updates).pipe(
            Effect.timeoutOption(Duration.millis(100))
          );

          return Option.isSome(received) ? received.value : yield* untilUpdate;
        }
      );

      expect(yield* untilUpdate).toBe("test://counter");

      yield* Effect.promise(() =>
        client.unsubscribeResource({ uri: "test://counter" })
      );
      expect(yield* Ref.get(active)).toBe(0);

      const before = yield* Queue.size(updates);

      yield* Effect.forEach(
        Array.from({ length: 5 }),
        () => PubSub.publish(changes, undefined),
        { discard: true }
      );
      yield* Effect.promise(() => client.ping());

      expect(yield* Queue.size(updates)).toBe(before);
    })
  );

  it.effect("keeps sessions apart and ends one on DELETE", () =>
    Effect.gen(function* separatesSessions() {
      const { mcp } = yield* buildMcp;
      const first = yield* connect(mcp);
      const second = yield* connect(mcp);

      expect(yield* mcp.sessionCount).toBe(2);

      const unknown = yield* mcp.handle(
        new Request(first.url, {
          body: JSON.stringify({ id: 1, jsonrpc: "2.0", method: "ping" }),
          headers: {
            accept: "application/json, text/event-stream",
            "content-type": "application/json",
            "mcp-session-id": "missing",
          },
          method: "POST",
        })
      );

      expect(unknown.status).toBe(404);

      yield* Effect.promise(() => second.transport.terminateSession());
      expect(yield* mcp.sessionCount).toBe(1);
    })
  );
});

const skillPath = Schema.String.check(
  Schema.isPattern(/^[a-z]{1,6}(?:\/[a-z]{1,6}){0,2}\.md$/u)
);

describe("skill manifests", () => {
  it.effect.prop(
    "every digest and size matches the bytes the server serves",
    {
      files: Arbitrary.schema(Schema.Record(skillPath, Schema.String)),
    },
    ({ files }) =>
      Effect.gen(function* digestsMatch() {
        const compiled = yield* compileSkill({
          files: { ...files, "SKILL.md": SKILL_MD },
          uri: "skill://board",
        });

        expect(compiled.entry.resources).toHaveLength(compiled.files.length);

        for (const file of compiled.files) {
          const served =
            file.text === undefined
              ? file.bytes
              : new TextEncoder().encode(
                  "text" in fileContents(file) ? file.text : ""
                );

          const resource = compiled.entry.resources.find(
            (candidate) => candidate.uri === file.resource.uri
          );

          expect(resource?.digest).toBe(sha256(served));
          expect(resource?.size).toBe(served.byteLength);
        }
      })
  );
});
