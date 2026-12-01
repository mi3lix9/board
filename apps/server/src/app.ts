import { BunHttpServer } from "@effect/platform-bun";
import { PrincipalResolver, AuthRoutes } from "@mighty-board/auth";
import type { Principal } from "@mighty-board/auth";
import {
  Board,
  CurrentActor,
  Integrations,
  boardCapabilities,
} from "@mighty-board/board";
import type { Actor, Surface } from "@mighty-board/board";
import { toHttpApi, toRpc } from "@mighty-board/capability";
import { toMcpServer } from "@mighty-board/capability/mcp-server";
import { Context, Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { RpcSerialization, RpcServer } from "effect/rpc";

import {
  isAttachmentsPath,
  // oxlint-disable-next-line anti-slop-effect/no-service-constructor-imports -- The attachment store is chosen from Config inside this composition root, so a Layer would force the same wiring into main.ts and every test harness.
  makeAttachmentRoutes,
  withAttachmentPaths,
} from "./attachments/routes.ts";
import { attachmentStoreFromConfig } from "./attachments/settings.ts";
import { AttachmentStore } from "./attachments/store.ts";
import { BOARD_SKILL_URI, loadBoardSkill } from "./board-skill.ts";
import { envelope, errorResponse } from "./error-envelope.ts";
import { eventsResponse, isEventsPath } from "./events.ts";
import { Sync, webhookRoute } from "./integrations/sync.ts";
import {
  MCP_INSTRUCTIONS,
  MCP_NAME,
  MCP_VERSION,
  mcpExtensions,
  mcpSessionSettings,
} from "./mcp-options.ts";
import { boardResources } from "./mcp-resources.ts";
import { mcpBoardCapabilities } from "./mcp-wait.ts";
import { staticFiles } from "./static-files.ts";

export interface AppOptions {
  readonly publicUrl: string;
  readonly webDist: string;
}

type RoutesLayer = Layer.Layer<never, never, HttpRouter.HttpRouter>;

const API_PREFIX = "/api/v1";

const OPENAPI_PATH = `${API_PREFIX}/openapi.json`;

const anonymous: Actor = { principal: "anonymous" };

const principalOfCaller = (provided: Context.Context<CurrentActor>) =>
  Context.get(provided, CurrentActor).principal;

export const actorOf = (principal: Principal): Actor =>
  principal.profile === undefined
    ? { principal: principal.id }
    : { principal: principal.id, profile: principal.profile };

const SKILLS_PATH = `${API_PREFIX}/skills/board`;

const skillResponse = (
  request: Request,
  pathname: string,
  files: Readonly<Record<string, string>>
) => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return errorResponse(
      405,
      "method_not_allowed",
      "The board skill is read-only. Fix: use GET."
    );
  }

  const relative = pathname.slice(SKILLS_PATH.length).replace(/^\//u, "");
  const text = files[relative === "" ? "SKILL.md" : relative];

  return text === undefined
    ? errorResponse(
        404,
        "not_found",
        `The board skill has no file ${relative}. Fix: GET ${SKILLS_PATH} for SKILL.md and read the references it names.`
      )
    : new Response(text, {
        headers: { "content-type": "text/markdown; charset=utf-8" },
      });
};

const isMcpPath = (pathname: string) =>
  pathname === "/mcp" || pathname.startsWith("/mcp/");

const isApiPath = (pathname: string) =>
  pathname === API_PREFIX || pathname.startsWith(`${API_PREFIX}/`);

const surfaceOf = (request: Request, pathname: string): Surface =>
  pathname === "/rpc" || !request.headers.has("authorization") ? "ui" : "api";

const notFound = (pathname: string) =>
  errorResponse(
    404,
    "not_found",
    `Nothing is served at ${pathname}. Fix: use /api/v1, /rpc, /mcp or the web app.`
  );

export const composeApp = (options: AppOptions) =>
  Effect.gen(function* buildApp() {
    const board = yield* Board;
    const sync = yield* Sync;
    const authRoutes = yield* AuthRoutes;
    const resolver = yield* PrincipalResolver;
    const files = yield* staticFiles(options.webDist);
    const skillFiles = yield* loadBoardSkill;
    const mcpSessions = yield* mcpSessionSettings;

    const store = yield* Effect.serviceOption(AttachmentStore).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => attachmentStoreFromConfig,
          onSome: Effect.succeed,
        })
      )
    );

    const attachments = yield* makeAttachmentRoutes(board, store);

    const challenge = `Bearer resource_metadata="${options.publicUrl}/.well-known/oauth-protected-resource"`;

    const unauthenticated = (message: string) =>
      errorResponse(401, "unauthenticated", message, {
        "www-authenticate": challenge,
      });

    const http = toHttpApi("MightyBoard", boardCapabilities, {
      decodeRefusal: (refusal) =>
        Effect.succeed(
          HttpServerResponse.fromWeb(
            errorResponse(
              400,
              "invalid_request",
              `The ${refusal.kind.toLowerCase()} does not match the operation's input: ${refusal.cause.message}. Fix: send input that matches ${API_PREFIX}/openapi.json.`
            )
          )
        ),
      prefix: API_PREFIX,
    });

    const rpc = toRpc(boardCapabilities);

    const actorRoutes = Layer.mergeAll(
      HttpApiBuilder.layer(http.api, { openapiPath: OPENAPI_PATH }).pipe(
        Layer.provide(http.layer)
      ),
      RpcServer.layerHttp({
        group: rpc.group,
        path: "/rpc",
        protocol: "http",
      }).pipe(
        Layer.provide(rpc.layer),
        Layer.provide(RpcSerialization.layerNdjson)
      )
    ).pipe(
      Layer.provide(Layer.succeed(Board, board)),
      Layer.provide(Layer.succeed(Integrations, sync.integrations)),
      Layer.provide(BunHttpServer.layerHttpServices)
    );

    // SAFETY: every handler reads CurrentActor, which `routed` supplies as the per-request context of `router.handler`; the layer itself never builds it.
    // @effect-diagnostics-next-line unsafeEffectTypeAssertion:off -- CurrentActor is supplied per request through `router.handler`, not through the layer.
    const routes = actorRoutes as RoutesLayer; // oxlint-disable-line typescript/no-unsafe-type-assertion -- the web handler supplies CurrentActor per request, so the layer needs no builder for it.

    const router = yield* Effect.acquireRelease(
      Effect.sync(() =>
        HttpRouter.toWebHandler(routes, { disableLogger: true })
      ),
      ({ dispose }) => Effect.promise(dispose)
    );

    const mcp = yield* toMcpServer(mcpBoardCapabilities, {
      instructions: MCP_INSTRUCTIONS,
      name: MCP_NAME,
      principalOf: principalOfCaller,
      provide: (request) =>
        resolver.resolve(request.headers).pipe(
          Effect.mapError((failure) => unauthenticated(failure.message)),
          Effect.tap((principal) => board.seen(actorOf(principal), "mcp")),
          Effect.map((principal) =>
            Context.make(CurrentActor, actorOf(principal))
          )
        ),
      resources: boardResources,
      skills: [{ files: skillFiles, uri: BOARD_SKILL_URI }],
      ...mcpExtensions,
      ...mcpSessions,
      version: MCP_VERSION,
    }).pipe(
      Effect.provideService(Board, board),
      Effect.provideService(Integrations, sync.integrations)
    );

    const routed = (request: Request, actor: Actor) =>
      Effect.promise(() =>
        router.handler(request, Context.make(CurrentActor, actor))
      );

    const throughRouter = (request: Request, actor: Actor) =>
      isApiPath(new URL(request.url).pathname)
        ? routed(request, actor).pipe(Effect.flatMap(envelope))
        : routed(request, actor);

    const authenticated = (
      request: Request,
      pathname: string,
      run: (actor: Actor) => Effect.Effect<Response>
    ) =>
      resolver.resolve(request.headers).pipe(
        Effect.matchEffect({
          onFailure: (failure) =>
            Effect.succeed(unauthenticated(failure.message)),
          onSuccess: (principal) => {
            const actor = actorOf(principal);

            return board
              .seen(actor, surfaceOf(request, pathname))
              .pipe(Effect.andThen(run(actor)));
          },
        })
      );

    const handle = (request: Request): Effect.Effect<Response> =>
      Effect.gen(function* route() {
        const { pathname } = new URL(request.url);
        const handled = yield* authRoutes.handle(request);

        if (Option.isSome(handled)) {
          return handled.value;
        }

        if (isMcpPath(pathname)) {
          return yield* mcp.handle(request);
        }

        const hook = webhookRoute.exec(pathname)?.groups?.name;

        if (hook !== undefined) {
          return yield* sync.handleWebhook(hook, request);
        }

        if (pathname === OPENAPI_PATH) {
          return yield* throughRouter(request, anonymous).pipe(
            Effect.flatMap(withAttachmentPaths)
          );
        }

        if (pathname.startsWith(SKILLS_PATH)) {
          return skillResponse(request, pathname, skillFiles);
        }

        if (isEventsPath(pathname)) {
          return yield* authenticated(request, pathname, (actor) =>
            eventsResponse(board, actor, request)
          );
        }

        if (isAttachmentsPath(pathname)) {
          return yield* authenticated(request, pathname, (actor) =>
            attachments.handle(request, pathname, actor)
          );
        }

        if (isApiPath(pathname) || pathname === "/rpc") {
          return yield* authenticated(request, pathname, (actor) =>
            throughRouter(request, actor)
          );
        }

        if (request.method === "GET" || request.method === "HEAD") {
          const served = yield* files.serve(pathname);

          if (Option.isSome(served)) {
            return served.value;
          }
        }

        return notFound(pathname);
      });

    return { handle };
  });
