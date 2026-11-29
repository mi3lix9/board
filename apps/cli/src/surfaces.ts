import { BunHttpServer } from "@effect/platform-bun";
import type { AnyCapability } from "@mighty-board/capability";
import { toHttpApi, toToolkit } from "@mighty-board/capability";
import { capabilities as coreCapabilities } from "@mighty-board/core";
import { flagWriteCapabilities } from "@mighty-board/core/flag-write-capabilities";
import { devtools, devtoolsLayer } from "@mighty-board/devtools";
import { Effect, Layer, Logger } from "effect";
import { McpServer } from "effect/ai";
import { HttpRouter } from "effect/http";
import { HttpApiBuilder, HttpApiScalar } from "effect/http-api";

import { mcpProtocols } from "./mcp-protocols.js";
import { VERSION } from "./version.js";

export const capabilities = coreCapabilities;

export const commandCapabilities = [
  ...capabilities,
  ...flagWriteCapabilities,
] as const;

export const http = toHttpApi("MightyBoard", capabilities);

export const tools = toToolkit(capabilities);

export const routes = Layer.merge(
  HttpApiBuilder.layer(http.api, { openapiPath: "/openapi.json" }).pipe(
    Layer.provide(http.layer)
  ),
  HttpApiScalar.layer(http.api, { path: "/docs" })
);

export const SERVE_HOST = "127.0.0.1";

export const serverLayer = (port: number) =>
  BunHttpServer.layer({ hostname: SERVE_HOST, port });

export const webServer = (port: number) =>
  HttpRouter.serve(routes).pipe(Layer.provide(serverLayer(port)));

const stdio = McpServer.layerStdio({
  name: "mighty-board",
  protocols: mcpProtocols,
  version: VERSION,
});

const withStdio = <A, E, R>(server: Layer.Layer<A, E, R>) =>
  server.pipe(
    Layer.provide(stdio),
    Layer.provide(Layer.succeed(Logger.LogToStderr, true))
  );

export const DEVTOOLS_MCP_PATH = "/__rat/mcp";

const withDevtools = <const Caps extends readonly AnyCapability[], A, E, R>(
  caps: Caps,
  build: (
    projected: Effect.Success<ReturnType<typeof devtools<Caps>>>
  ) => Layer.Layer<A, E, R>
) => Layer.unwrap(Effect.map(devtools(caps), build));

const toolkitServer = <const Caps extends readonly AnyCapability[]>(
  all: Caps
) => {
  const projected = toToolkit(all);

  return McpServer.toolkit(projected.toolkit).pipe(
    Layer.provideMerge(projected.layer)
  );
};

export const devtoolsRoutes = withDevtools(
  capabilities,
  ({ capabilities: all, recorded }) => {
    const api = toHttpApi("MightyBoard", recorded);

    return Layer.mergeAll(
      HttpApiBuilder.layer(api.api, { openapiPath: "/openapi.json" }).pipe(
        Layer.provide(api.layer)
      ),
      HttpApiScalar.layer(api.api, { path: "/docs" }),
      toolkitServer(all).pipe(
        Layer.provide(
          McpServer.layerHttp({
            name: "mighty-board-devtools",
            path: DEVTOOLS_MCP_PATH,
            protocols: mcpProtocols,
            version: VERSION,
          })
        )
      )
    );
  }
);

export const devtoolsWebServer = (port: number) =>
  HttpRouter.serve(devtoolsRoutes).pipe(
    Layer.provide(devtoolsLayer()),
    Layer.provide(serverLayer(port))
  );

export const mcpServer = {
  devtools: withStdio(
    withDevtools(capabilities, ({ capabilities: all }) => toolkitServer(all))
  ).pipe(Layer.provide(devtoolsLayer())),
  tools: withStdio(
    McpServer.toolkit(tools.toolkit).pipe(Layer.provideMerge(tools.layer))
  ),
} as const;
