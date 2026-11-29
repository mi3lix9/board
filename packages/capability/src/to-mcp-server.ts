// @effect-diagnostics anyUnknownInErrorContext:off unsafeEffectTypeAssertion:off missingEffectContext:off asyncFunction:off -- A projection over a heterogeneous list of capabilities erases each one's error and requirement types at the boundary (see to-toolkit.ts), and the MCP SDK's request handlers are Promise-returning callbacks, so the async bridge below cannot be written as Effect.
// oxlint-disable typescript/no-deprecated -- The SDK marks the low-level `Server` deprecated in favour of `McpServer`, but only `Server` accepts custom request methods (`skills/*`) and the task store this projection needs.
// oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns, anti-slop/no-unsafe-dictionary-type, anti-slop/no-runtime-typeof -- A projection over a heterogeneous capability list and an untyped JSON-RPC boundary erases types on purpose (see to-toolkit.ts); each value is parsed by its contract schema before use.
// oxlint-disable anti-slop/no-conditional-empty-object-spread -- `exactOptionalPropertyTypes` forbids passing an explicit `undefined` for the SDK's optional fields, so absent fields are omitted by spread.
// oxlint-disable eslint/max-classes-per-file -- The resource error, the per-request context carrier and the cancellable task store are one projection's private pieces.

import { InMemoryTaskStore } from "@modelcontextprotocol/sdk/experimental/tasks";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListResourceTemplatesRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  SubscribeRequestSchema,
  UnsubscribeRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import type {
  CallToolResult,
  ServerNotification,
  ServerRequest,
  Tool,
} from "@modelcontextprotocol/sdk/types.js";
import {
  Context,
  Data,
  Duration,
  Effect,
  Exit,
  Fiber,
  Option,
  Result,
  Schema,
  Stream,
} from "effect";
import type { Scope } from "effect";
import { SecureRandom } from "effect/crypto";
import * as z from "zod";

import { failureSchemaOf } from "./contract.js";
import type { AnyCapability, AnyContract } from "./contract.js";
import { inputJsonSchemaOf } from "./input-json-schema.js";
import {
  SKILLS_EXTENSION_ID,
  compileSkills,
  fileContents,
} from "./mcp-skills.js";
import type { CompiledSkill, McpSkill, McpSkillInvalid } from "./mcp-skills.js";
import type { RequirementsOf } from "./to-toolkit.js";
import { wireFailureSchema } from "./wire-failure.js";

export { McpSkillInvalid } from "./mcp-skills.js";

export type { McpSkill } from "./mcp-skills.js";

export type McpTaskSupport = "optional" | "required";

export interface McpResourceDescriptor {
  readonly uri: string;
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly mimeType?: string;
}

export interface McpResourceTemplate {
  readonly uriTemplate: string;
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly mimeType?: string;
}

export type McpResourceContents =
  | {
      readonly uri: string;
      readonly mimeType?: string;
      readonly text: string;
    }
  | {
      readonly uri: string;
      readonly mimeType?: string;
      readonly blob: string;
    };

export class McpResourceNotFound extends Data.TaggedError(
  "McpResourceNotFound"
)<{
  readonly uri: string;
}> {
  override get message() {
    return `Resource ${this.uri} was not found. Fix: read a URI from \`resources/list\` or one that matches a resource template.`;
  }
}

export interface McpResources<R = never> {
  readonly list: () => Effect.Effect<
    readonly McpResourceDescriptor[],
    never,
    R
  >;
  readonly templates?: readonly McpResourceTemplate[];
  readonly read: (
    uri: string
  ) => Effect.Effect<readonly McpResourceContents[], McpResourceNotFound, R>;
  readonly subscribe?: (uri: string) => Stream.Stream<void, never, R>;
}

export interface McpProgressReporter {
  readonly report: (
    progress: number,
    total?: number,
    message?: string
  ) => Effect.Effect<void>;
}

const McpProgressService = Context.Reference<McpProgressReporter>(
  "@mighty-board/capability/McpProgress",
  { defaultValue: () => ({ report: () => Effect.void }) }
);

export const McpProgress = {
  Service: McpProgressService,
  report: (progress: number, total?: number, message?: string) =>
    Effect.gen(function* reportProgress() {
      const reporter = yield* McpProgressService;

      yield* reporter.report(progress, total, message);
    }),
};

export interface McpServerOptions<
  Provided = never,
  ResourceRequirements = never,
> {
  readonly name: string;
  readonly version: string;
  readonly title?: string;
  readonly instructions?: string;
  readonly provide?: (
    request: Request
  ) => Effect.Effect<Context.Context<Provided>, Response>;
  readonly taskSupport?: Readonly<Record<string, McpTaskSupport>>;
  readonly taskTtl?: number;
  readonly taskPollInterval?: number;
  readonly skills?: readonly McpSkill[];
  readonly resources?: McpResources<ResourceRequirements>;
  readonly sessionIdGenerator?: () => string;
  readonly sessionIdleTimeout?: Duration.Input;
  readonly maxSessions?: number;
  readonly maxSessionsPerPrincipal?: number;
  readonly principalOf?: (
    provided: Context.Context<Provided>
  ) => string | undefined;
}

export interface McpServerHandle {
  readonly handle: (request: Request) => Effect.Effect<Response>;
  readonly fetch: (request: Request) => Promise<Response>;
  readonly makeServer: () => Server;
  readonly sessionCount: Effect.Effect<number>;
}

type ToolExtra = RequestHandlerExtra<ServerRequest, ServerNotification>;

interface ToolRuntime {
  readonly descriptor: Tool;
  readonly capability: AnyCapability;
  readonly decodeInput: (
    value: unknown
  ) => Effect.Effect<unknown, Schema.SchemaError>;
  readonly encodeOutput: (
    value: unknown
  ) => Effect.Effect<unknown, Schema.SchemaError>;
  readonly encodeFailure: (
    value: unknown
  ) => Effect.Effect<unknown, Schema.SchemaError>;
  readonly wrapOutput: boolean;
}

class RequestContext {
  readonly context: Context.Context<never>;

  constructor(context: Context.Context<never>) {
    this.context = context;
  }
}

const REQUEST_CONTEXT_KEY = "@mighty-board/capability/mcp-request-context";

const withoutDialect = (schema: Readonly<Record<string, unknown>>) => {
  const { $schema: _dialect, ...rest } = schema;

  return rest;
};

const textResult = (text: string, isError: boolean): CallToolResult => ({
  content: [{ text, type: "text" }],
  ...(isError ? { isError: true } : {}),
});

const toolRuntimeOf = (
  capability: AnyCapability,
  taskSupport: Readonly<Record<string, McpTaskSupport>>
): ToolRuntime => {
  const { contract } = capability;
  const output = Option.getOrUndefined(outputJsonSchemaOf(contract));

  const descriptor: Tool = {
    annotations: {
      destructiveHint: contract.annotations.destructive,
      idempotentHint: contract.annotations.idempotent,
      openWorldHint: contract.annotations.openWorld,
      readOnlyHint: contract.annotations.readOnly,
      ...(contract.annotations.title === undefined
        ? {}
        : { title: contract.annotations.title }),
    },
    description: contract.description,
    inputSchema: {
      ...withoutDialect(inputJsonSchemaOf(contract.input)),
      type: "object",
    },
    name: contract.name,
    ...(output === undefined ? {} : { outputSchema: output.schema }),
    ...(taskSupport[contract.name] === undefined
      ? {}
      : { execution: { taskSupport: taskSupport[contract.name] } }),
  };

  return {
    capability,
    decodeInput: Schema.decodeUnknownEffect(contract.input),
    descriptor,
    encodeFailure: Schema.encodeUnknownEffect(
      wireFailureSchema(failureSchemaOf(contract))
    ),
    encodeOutput: Schema.encodeUnknownEffect(
      Schema.toCodecJson(contract.output)
    ),
    wrapOutput: output?.wrapped ?? false,
  };
};

const outputSchemaOf = (derived: Readonly<Record<string, unknown>>) =>
  derived.type === "object" && !("anyOf" in derived)
    ? { schema: { ...derived, type: "object" as const }, wrapped: false }
    : {
        schema: {
          properties: { result: derived },
          required: ["result"],
          type: "object" as const,
        },
        wrapped: true,
      };

const outputJsonSchemaOf = (contract: AnyContract) => {
  const derived = Result.try(() =>
    withoutDialect(Schema.toJsonSchemaDocument(contract.output).schema)
  );

  return Result.isFailure(derived)
    ? Option.none()
    : Option.some(outputSchemaOf(derived.success));
};

const sendProgress = (
  send: (notification: ServerNotification) => Promise<void>,
  progressToken: string | number | undefined
): McpProgressReporter => ({
  report: (progress, total, message) =>
    progressToken === undefined
      ? Effect.void
      : Effect.promise(() =>
          settled(
            send({
              method: "notifications/progress",
              params: {
                progress,
                progressToken,
                ...(total === undefined ? {} : { total }),
                ...(message === undefined ? {} : { message }),
              },
            })
          )
        ),
});

class CancellableTaskStore extends InMemoryTaskStore {
  private readonly onCancelled: (taskId: string) => Promise<void>;

  constructor(onCancelled: (taskId: string) => Promise<void>) {
    super();
    this.onCancelled = onCancelled;
  }

  override async updateTaskStatus(
    taskId: string,
    status: Parameters<InMemoryTaskStore["updateTaskStatus"]>[1],
    statusMessage?: string,
    sessionId?: string
  ) {
    await super.updateTaskStatus(taskId, status, statusMessage, sessionId);

    if (status === "cancelled") {
      await this.onCancelled(taskId);
    }
  }
}

const ListSkillsRequestSchema = z.object({
  method: z.literal("skills/list"),
  params: z.looseObject({ cursor: z.string().optional() }).optional(),
});

const GetSkillRequestSchema = z.object({
  method: z.literal("skills/get"),
  params: z.looseObject({ uri: z.string() }),
});

const ReadDirectoryRequestSchema = z.object({
  method: z.literal("resources/directory/read"),
  params: z.looseObject({ uri: z.string(), cursor: z.string().optional() }),
});

const jsonRpcError = (status: number, code: number, message: string) =>
  Response.json(
    { error: { code, message }, id: null, jsonrpc: "2.0" },
    { status }
  );

interface Session {
  readonly server: Server;
  readonly transport: WebStandardStreamableHTTPServerTransport;
  readonly dispose: () => Promise<void>;
  readonly touch: () => void;
  readonly stopWatching: () => void;
  readonly principal: string | undefined;
  readonly streams: StreamCount;
  readonly busy: () => boolean;
}

interface StreamCount {
  open: number;
}

const isEventStream = (response: Response) =>
  response.body !== null &&
  (response.headers.get("content-type") ?? "").includes("text/event-stream");

const trackStream = (
  response: Response,
  streams: StreamCount,
  onClosed: () => void
): Response => {
  if (response.body === null || !isEventStream(response)) {
    return response;
  }

  const source: ReadableStream<Uint8Array> = response.body;
  const reader = source.getReader();
  streams.open += 1;
  let finished = false;

  const finish = () => {
    if (!finished) {
      finished = true;
      streams.open -= 1;
      onClosed();
    }
  };

  const body = new ReadableStream<Uint8Array>({
    cancel: async (reason) => {
      finish();
      await reader.cancel(reason);
    },
    pull: async (controller) => {
      try {
        const next = await reader.read();

        if (next.done) {
          finish();
          controller.close();

          return;
        }

        controller.enqueue(next.value);
      } catch (error) {
        finish();
        controller.error(error);
      }
    },
  });

  return new Response(body, {
    headers: response.headers,
    status: response.status,
    statusText: response.statusText,
  });
};

export const DEFAULT_SESSION_IDLE_TIMEOUT = Duration.minutes(30);

export const DEFAULT_MAX_SESSIONS = 1000;

export const DEFAULT_MAX_SESSIONS_PER_PRINCIPAL = 20;

const isJsonObject = Schema.is(Schema.Record(Schema.String, Schema.Unknown));

type ErasedHandler = (input: unknown) => Effect.Effect<unknown, unknown>;

const settled = async (pending: Promise<unknown>): Promise<void> => {
  await Promise.allSettled([pending]);
};

const runWith = <A, E>(
  context: Context.Context<never>,
  effect: Effect.Effect<A, E, unknown>
) =>
  // SAFETY: `context` carries the services captured at construction plus the per-request `provide` context, which together cover every requirement of the capabilities and resources by the signature of `toMcpServer`.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- requirements are discharged by the merged context.
  Effect.provideContext(effect, context) as Effect.Effect<A, E>;

const contextOf = (
  extra: ToolExtra,
  fallback: Context.Context<never>
): Context.Context<never> => {
  const found = extra.authInfo?.extra?.[REQUEST_CONTEXT_KEY];

  return found instanceof RequestContext ? found.context : fallback;
};

const invoke = (
  tool: ToolRuntime,
  args: unknown,
  reporter: McpProgressReporter
): Effect.Effect<CallToolResult> => {
  // SAFETY: `Any` erased this handler's input and requirement types; the input is decoded by `contract.input` first and the requirements are discharged by `runWith` from the context `toMcpServer` captured.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- projection boundary erases the handler type.
  const run = tool.capability.handler as ErasedHandler;

  return tool.decodeInput(args ?? {}).pipe(
    Effect.matchEffect({
      onFailure: (error) =>
        Effect.succeed(
          textResult(
            `Invalid arguments for ${tool.descriptor.name}: ${error.message}`,
            true
          )
        ),
      onSuccess: (input) =>
        run(input).pipe(
          Effect.provideService(McpProgressService, reporter),
          Effect.matchEffect({
            onFailure: (failure) =>
              tool.encodeFailure(failure).pipe(
                Effect.orDie,
                Effect.map((encoded): CallToolResult => ({
                  content: [{ text: JSON.stringify(encoded), type: "text" }],
                  isError: true,
                }))
              ),
            onSuccess: (value) =>
              tool.encodeOutput(value).pipe(
                Effect.orDie,
                Effect.map((encoded): CallToolResult => {
                  const structured = tool.wrapOutput
                    ? { result: encoded }
                    : encoded;

                  return isJsonObject(structured)
                    ? {
                        content: [
                          { text: JSON.stringify(encoded), type: "text" },
                        ],
                        structuredContent: structured,
                      }
                    : { content: [] };
                })
              ),
          })
        ),
    })
  );
};

const createHandle = <Provided, ResourceRequirements>(
  capabilities: readonly AnyCapability[],
  options: McpServerOptions<Provided, ResourceRequirements>,
  skills: readonly CompiledSkill[],
  base: Context.Context<never>
) => {
  const taskSupport = options.taskSupport ?? {};

  const tools = capabilities.map((capability) =>
    toolRuntimeOf(capability, taskSupport)
  );

  const toolsByName = new Map(
    tools.map((tool) => [tool.descriptor.name, tool])
  );

  const skillFiles = new Map(
    skills.flatMap((skill) =>
      skill.files.map((file) => [file.resource.uri, file] as const)
    )
  );

  const directories = new Map(
    skills.flatMap((skill) => [...skill.directories])
  );

  const hasTasks = Object.keys(taskSupport).length > 0;
  const hasResources = options.resources !== undefined || skills.length > 0;
  const hasSubscribe = options.resources?.subscribe !== undefined;
  const taskTtl = options.taskTtl ?? 300_000;
  const taskPollInterval = options.taskPollInterval ?? 500;

  const sessionId =
    options.sessionIdGenerator ?? (() => SecureRandom.uuidV4Unsafe());

  const sessions = new Map<string, Session>();

  const idleMillis = Duration.toMillis(
    Duration.fromInputUnsafe(
      options.sessionIdleTimeout ?? DEFAULT_SESSION_IDLE_TIMEOUT
    )
  );

  const maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;

  const maxPerPrincipal =
    options.maxSessionsPerPrincipal ?? DEFAULT_MAX_SESSIONS_PER_PRINCIPAL;

  const makeSession = (fallback: Context.Context<never>) => {
    const fibers = new Map<string, Fiber.Fiber<unknown, unknown>>();
    const subscriptions = new Map<string, Fiber.Fiber<unknown, unknown>>();

    const store = new CancellableTaskStore(async (taskId) => {
      const fiber = fibers.get(taskId);
      fibers.delete(taskId);

      if (fiber !== undefined) {
        await Effect.runPromise(Fiber.interrupt(fiber));
      }

      const task = await store.getTask(taskId);

      if (task !== null) {
        await settled(
          server.notification({
            method: "notifications/tasks/status",
            params: task,
          })
        );
      }
    });

    const server = new Server(
      {
        name: options.name,
        version: options.version,
        ...(options.title === undefined ? {} : { title: options.title }),
      },
      {
        capabilities: {
          tools: { listChanged: false },
          ...(hasResources
            ? { resources: { listChanged: false, subscribe: hasSubscribe } }
            : {}),
          ...(hasTasks
            ? {
                tasks: {
                  cancel: {},
                  list: {},
                  requests: { tools: { call: {} } },
                },
              }
            : {}),
          ...(skills.length > 0
            ? { extensions: { [SKILLS_EXTENSION_ID]: { directoryRead: true } } }
            : {}),
        },
        ...(options.instructions === undefined
          ? {}
          : { instructions: options.instructions }),
        taskStore: store,
      }
    );

    server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: tools.map((tool) => tool.descriptor),
    }));

    server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      const tool = toolsByName.get(request.params.name);

      if (tool === undefined) {
        throw new McpError(
          ErrorCode.InvalidParams,
          `Unknown tool: ${request.params.name}`
        );
      }

      const context = contextOf(extra, fallback);
      const support = taskSupport[request.params.name];
      const progressToken = request.params._meta?.progressToken;

      if (request.params.task !== undefined) {
        if (support === undefined) {
          throw new McpError(
            ErrorCode.InvalidParams,
            `Tool ${tool.descriptor.name} does not support task augmentation`
          );
        }

        const { taskStore } = extra;

        if (taskStore === undefined) {
          throw new McpError(
            ErrorCode.InternalError,
            "Task store is not configured"
          );
        }

        const task = await taskStore.createTask({
          pollInterval: taskPollInterval,
          ttl: request.params.task.ttl ?? taskTtl,
        });

        const reporter = sendProgress(
          (notification) => server.notification(notification),
          progressToken
        );

        const fiber = Effect.runFork(
          runWith(
            context,
            invoke(tool, request.params.arguments, reporter)
          ).pipe(
            Effect.exit,
            Effect.flatMap((exit) =>
              Effect.promise(() => {
                fibers.delete(task.taskId);

                const result: CallToolResult = Exit.isSuccess(exit)
                  ? exit.value
                  : textResult(
                      `Internal error while running ${tool.descriptor.name}`,
                      true
                    );

                return settled(
                  taskStore.storeTaskResult(
                    task.taskId,
                    result.isError === true ? "failed" : "completed",
                    result
                  )
                );
              })
            )
          )
        );

        fibers.set(task.taskId, fiber);

        return { task };
      }

      if (support === "required") {
        throw new McpError(
          ErrorCode.MethodNotFound,
          `Tool ${tool.descriptor.name} requires task augmentation`
        );
      }

      const reporter = sendProgress(
        (notification) => extra.sendNotification(notification),
        progressToken
      );

      const exit = await Effect.runPromiseExit(
        runWith(context, invoke(tool, request.params.arguments, reporter)),
        { signal: extra.signal }
      );

      if (Exit.isSuccess(exit)) {
        return exit.value;
      }

      if (extra.signal.aborted) {
        throw new McpError(ErrorCode.InternalError, "Request cancelled");
      }

      throw new McpError(
        ErrorCode.InternalError,
        `Internal error while running ${tool.descriptor.name}`
      );
    });

    if (hasResources) {
      server.setRequestHandler(
        ListResourcesRequestSchema,
        async (_request, extra) => {
          const listed =
            options.resources === undefined
              ? []
              : await Effect.runPromise(
                  runWith(contextOf(extra, fallback), options.resources.list())
                );

          return {
            resources: [
              ...listed,
              ...skills.flatMap((skill) =>
                skill.files.map((file) => file.resource)
              ),
            ],
          };
        }
      );

      server.setRequestHandler(ListResourceTemplatesRequestSchema, () => ({
        resourceTemplates: [...(options.resources?.templates ?? [])],
      }));

      server.setRequestHandler(
        ReadResourceRequestSchema,
        async (request, extra) => {
          const { uri } = request.params;
          const file = skillFiles.get(uri);

          if (file !== undefined) {
            return { contents: [fileContents(file)] };
          }

          if (options.resources === undefined) {
            throw new McpError(
              ErrorCode.InvalidParams,
              `Resource not found: ${uri}`
            );
          }

          const exit = await Effect.runPromiseExit(
            runWith(contextOf(extra, fallback), options.resources.read(uri))
          );

          if (Exit.isSuccess(exit)) {
            return { contents: [...exit.value] };
          }

          throw new McpError(-32_002, `Resource not found: ${uri}`, { uri });
        }
      );
    }

    if (hasSubscribe) {
      server.setRequestHandler(SubscribeRequestSchema, (request, extra) => {
        const { uri } = request.params;
        const subscribe = options.resources?.subscribe;

        if (subscribe === undefined || subscriptions.has(uri)) {
          return {};
        }

        subscriptions.set(
          uri,
          Effect.runFork(
            runWith(
              contextOf(extra, fallback),
              subscribe(uri).pipe(
                Stream.runForEach(() =>
                  Effect.promise(() =>
                    settled(server.sendResourceUpdated({ uri }))
                  )
                )
              )
            )
          )
        );

        return {};
      });

      server.setRequestHandler(UnsubscribeRequestSchema, async (request) => {
        const fiber = subscriptions.get(request.params.uri);
        subscriptions.delete(request.params.uri);

        if (fiber !== undefined) {
          await Effect.runPromise(Fiber.interrupt(fiber));
        }

        return {};
      });
    }

    if (skills.length > 0) {
      server.setRequestHandler(ListSkillsRequestSchema, () => ({
        skills: skills.map((skill) => skill.entry),
      }));

      server.setRequestHandler(GetSkillRequestSchema, (request) => {
        const skill = skills.find(
          (candidate) => candidate.entry.uri === request.params.uri
        );

        if (skill === undefined) {
          throw new McpError(
            ErrorCode.InvalidParams,
            `Skill not found: ${request.params.uri}`
          );
        }

        return { skill: skill.entry };
      });

      server.setRequestHandler(ReadDirectoryRequestSchema, (request) => {
        const children = directories.get(request.params.uri);

        if (children === undefined) {
          throw new McpError(
            ErrorCode.InvalidParams,
            `Directory not found: ${request.params.uri}`
          );
        }

        return { resources: children };
      });
    }

    const dispose = async () => {
      const running = [...fibers.values(), ...subscriptions.values()];
      fibers.clear();
      subscriptions.clear();
      await Effect.runPromise(
        Effect.forEach(running, Fiber.interrupt, { discard: true })
      );
      store.cleanup();
    };

    return { busy: () => fibers.size > 0, dispose, server };
  };

  const handleWeb = async (
    request: Request,
    provided: Context.Context<never>,
    principal: string | undefined
  ): Promise<Response> => {
    const authInfo = {
      clientId: "",
      extra: { [REQUEST_CONTEXT_KEY]: new RequestContext(provided) },
      scopes: [],
      token: "",
    };

    const existingId = request.headers.get("mcp-session-id");

    if (existingId !== null) {
      const session = sessions.get(existingId);

      if (session === undefined) {
        return jsonRpcError(404, -32_001, "Session not found");
      }

      session.touch();

      try {
        return trackStream(
          await session.transport.handleRequest(request, { authInfo }),
          session.streams,
          session.touch
        );
      } finally {
        session.touch();
      }
    }

    if (request.method !== "POST") {
      return jsonRpcError(400, -32_000, "Mcp-Session-Id header is required");
    }

    if (sessions.size >= maxSessions) {
      return Response.json(
        {
          error: {
            code: -32_002,
            message: `The server holds ${String(maxSessions)} MCP sessions, its limit. Fix: close idle sessions with HTTP DELETE, wait for them to expire, or raise \`MCP_MAX_SESSIONS\`.`,
          },
          id: null,
          jsonrpc: "2.0",
        },
        { headers: { "retry-after": "30" }, status: 503 }
      );
    }

    const held =
      principal === undefined
        ? 0
        : [...sessions.values()].filter(
            (session) => session.principal === principal
          ).length;

    if (held >= maxPerPrincipal) {
      return Response.json(
        {
          error: {
            code: -32_002,
            message: `This identity already holds ${String(held)} MCP sessions, its limit of ${String(maxPerPrincipal)}. Fix: reuse an open session, close the ones you no longer need with HTTP DELETE, or raise \`MCP_MAX_SESSIONS_PER_PRINCIPAL\`.`,
          },
          id: null,
          jsonrpc: "2.0",
        },
        { headers: { "retry-after": "30" }, status: 429 }
      );
    }

    const streams: StreamCount = { open: 0 };
    const { busy, dispose, server } = makeSession(base);

    const closeSession = (id: string) => {
      const session = sessions.get(id);
      sessions.delete(id);
      session?.stopWatching();

      return dispose();
    };

    const transport = new WebStandardStreamableHTTPServerTransport({
      onsessionclosed: (id) => {
        void closeSession(id);
      },
      onsessioninitialized: (id) => {
        const expire = Effect.sleep(Duration.millis(idleMillis)).pipe(
          Effect.andThen(
            Effect.promise(async () => {
              const current = sessions.get(id);

              if (current?.transport !== transport) {
                return;
              }

              if (streams.open > 0 || busy()) {
                current.touch();

                return;
              }

              await closeSession(id);
              await settled(server.close());
            })
          )
        );

        let watcher = Effect.runFork(expire);

        sessions.set(id, {
          busy,
          dispose,
          principal,
          streams,
          server,
          stopWatching: () => {
            Effect.runFork(Fiber.interrupt(watcher));
          },
          touch: () => {
            const previous = watcher;
            watcher = Effect.runFork(expire);
            Effect.runFork(Fiber.interrupt(previous));
          },
          transport,
        });
      },
      sessionIdGenerator: sessionId,
    });

    await server.connect(transport);

    const response = await transport.handleRequest(request, { authInfo });

    if (transport.sessionId === undefined) {
      await dispose();
      await server.close();

      return response;
    }

    return trackStream(response, streams, () => {
      sessions.get(transport.sessionId ?? "")?.touch();
    });
  };

  const provideFor = (
    request: Request
  ): Effect.Effect<Context.Context<never>, Response> =>
    options.provide === undefined
      ? Effect.succeed(Context.empty())
      : options.provide(request).pipe(
          // SAFETY: the provided services are only read back through the capabilities' declared requirements, which the signature of `toMcpServer` ties to `Provided`.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- requirements are tracked in the signature, not in the value.
          Effect.map((provided) => provided)
        );

  const handle = (request: Request): Effect.Effect<Response> =>
    provideFor(request).pipe(
      Effect.flatMap((provided) =>
        Effect.promise(() =>
          handleWeb(
            request,
            Context.merge(base, provided),
            // SAFETY: `principalOf` is typed over the `Provided` services that `provide` returned, which `provided` holds.
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the erased context is the one `provide` built.
            options.principalOf?.(provided as Context.Context<Provided>)
          )
        )
      ),
      Effect.match({
        onFailure: (response) => response,
        onSuccess: (response) => response,
      })
    );

  const closeAll = async () => {
    const open = [...sessions.values()];
    sessions.clear();

    await Promise.all(
      open.map(async (session) => {
        session.stopWatching();
        await session.dispose();
        await settled(session.server.close());
      })
    );
  };

  const handleExposed: McpServerHandle = {
    fetch: (request) => Effect.runPromise(handle(request)),
    handle,
    makeServer: () => makeSession(base).server,
    sessionCount: Effect.sync(() => sessions.size),
  };

  return { closeAll, handle: handleExposed };
};

export const toMcpServer = <
  const Caps extends readonly AnyCapability[],
  Provided = never,
  ResourceRequirements = never,
>(
  capabilities: Caps,
  options: McpServerOptions<Provided, ResourceRequirements>
): Effect.Effect<
  McpServerHandle,
  McpSkillInvalid,
  Exclude<RequirementsOf<Caps> | ResourceRequirements, Provided> | Scope.Scope
> =>
  Effect.gen(function* build() {
    const base: Context.Context<never> = yield* Effect.context();
    const skills = yield* compileSkills(options.skills ?? []);
    const created = createHandle(capabilities, options, skills, base);

    yield* Effect.addFinalizer(() => Effect.promise(created.closeAll));

    return created.handle;
  });
