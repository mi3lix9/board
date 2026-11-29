import { Context, Effect, Layer, Option, Schema } from "effect";

import { AUTH_BASE_PATH, Auth, BOARD_SCOPE } from "./auth.js";
import { renderConsentPage, renderMessagePage } from "./consent-page.js";
import { ConsentRejected } from "./consent-rejected.js";
import { isAcceptableRedirect } from "./loopback.js";

const CONSENT_PATH = "/consent";

const REGISTER_PATH = `${AUTH_BASE_PATH}/oauth2/register`;

const AUTHORIZE_PATH = `${AUTH_BASE_PATH}/oauth2/authorize`;

const PLATFORMS_PATH = `${AUTH_BASE_PATH}/platforms`;

const SIGN_IN_PATH = "/sign-in";

const AUTH_SERVER_METADATA = "/.well-known/oauth-authorization-server";

const RESOURCE_METADATA = "/.well-known/oauth-protected-resource";

const RegistrationBody = Schema.Struct({
  redirect_uris: Schema.optional(Schema.Array(Schema.String)),
});

const ClientRow = Schema.Struct({ name: Schema.NullOr(Schema.String) });

const html = (body: string, status = 200) =>
  new Response(body, {
    headers: { "content-type": "text/html; charset=utf-8" },
    status,
  });

const json = (
  body: Readonly<Record<string, string | readonly string[]>>,
  status = 200
) => Response.json(body, { headers: { "cache-control": "no-store" }, status });

const redirect = (location: string) =>
  new Response(null, { headers: { location }, status: 302 });

const invalidRedirect = (uri: string) =>
  json(
    {
      error: "invalid_redirect_uri",
      error_description: `redirect URI ${uri} is not allowed. Only https URLs and http://127.0.0.1, http://localhost or http://[::1] loopback URLs can receive authorization codes. Fix: register a loopback redirect such as http://127.0.0.1:<port>/callback.`,
    },
    400
  );

export class AuthRoutes extends Context.Service<
  AuthRoutes,
  {
    readonly handle: (
      request: Request
    ) => Effect.Effect<Option.Option<Response>>;
  }
>()("@mighty-board/auth/AuthRoutes") {
  static readonly layer = Layer.effect(
    AuthRoutes,
    Effect.gen(function* makeAuthRoutes() {
      const { instance, settings } = yield* Auth;
      const context = yield* Effect.promise(() => instance.$context);
      const { publicUrl } = settings;
      const issuer = `${publicUrl}${AUTH_BASE_PATH}`;

      const forward = (request: Request) =>
        Effect.promise(() => instance.handler(request));

      const guardedRegistration = Effect.fnUntraced(
        function* guardedRegistration(request: Request) {
          const text = yield* Effect.promise(() => request.text());

          const parsed = yield* Schema.decodeEffect(
            Schema.fromJsonString(RegistrationBody)
          )(text).pipe(Effect.option);

          const rejected = Option.match(parsed, {
            onNone: () => [],
            onSome: (body) => body.redirect_uris ?? [],
          }).find((uri) => !isAcceptableRedirect(uri));

          if (rejected !== undefined) {
            return invalidRedirect(rejected);
          }

          return yield* forward(
            new Request(request.url, {
              body: text,
              headers: request.headers,
              method: request.method,
            })
          );
        }
      );

      const authorizationServerMetadata = forward(
        new Request(`${issuer}/.well-known/oauth-authorization-server`)
      );

      const protectedResourceMetadata = Effect.sync(() =>
        json({
          authorization_servers: [issuer],
          bearer_methods_supported: ["header"],
          resource: `${publicUrl}/mcp`,
          scopes_supported: [BOARD_SCOPE],
        })
      );

      const listPlatforms = Effect.sync(() =>
        Response.json(
          settings.platforms
            .filter((platform) => platform.clientId !== undefined)
            .map(({ id, name }) => ({ id, name })),
          { headers: { "cache-control": "no-store" } }
        )
      );

      const signInUrl = (next: string) => {
        const target = new URL(`${publicUrl}${SIGN_IN_PATH}`);
        target.searchParams.set("next", next);

        return target.toString();
      };

      const signInRedirect = (request: Request) => {
        const url = new URL(request.url);

        return redirect(signInUrl(`${CONSENT_PATH}${url.search}`));
      };

      const authorize = Effect.fnUntraced(function* authorize(
        request: Request
      ) {
        const response = yield* forward(request);
        const location = response.headers.get("location");

        if (
          response.status !== 302 ||
          location === null ||
          !location.startsWith(`${publicUrl}${SIGN_IN_PATH}?`)
        ) {
          return response;
        }

        const url = new URL(request.url);
        const headers = new Headers(response.headers);
        headers.set("location", signInUrl(`${url.pathname}${url.search}`));

        return new Response(null, { headers, status: 302 });
      });

      const showConsent = Effect.fnUntraced(function* showConsent(
        request: Request
      ) {
        const session = yield* Effect.promise(() =>
          instance.api.getSession({ headers: request.headers })
        );

        if (session === null) {
          return signInRedirect(request);
        }

        const url = new URL(request.url);
        const clientId = url.searchParams.get("client_id") ?? "";

        const client = yield* Effect.promise(() =>
          context.adapter.findOne<typeof ClientRow.Encoded>({
            model: "oauthClient",
            where: [{ field: "clientId", value: clientId }],
          })
        ).pipe(
          Effect.flatMap((found) =>
            found === null
              ? Effect.succeed(null)
              : Schema.decodeEffect(ClientRow)(found)
          ),
          Effect.orDie
        );

        if (client === null) {
          return html(
            renderMessagePage(
              "Unknown application",
              "This authorization request names an application that is not registered."
            ),
            400
          );
        }

        const scopes = (url.searchParams.get("scope") ?? "")
          .split(" ")
          .filter((scope) => scope !== "");

        return html(
          renderConsentPage({
            action: `${publicUrl}${CONSENT_PATH}`,
            clientName: client.name ?? clientId,
            oauthQuery: url.search.slice(1),
            personName: session.user.name,
            scopes,
          })
        );
      });

      const submitConsent = Effect.fnUntraced(function* submitConsent(
        request: Request
      ) {
        if (request.headers.get("origin") !== new URL(publicUrl).origin) {
          return html(
            renderMessagePage(
              "Request refused",
              "The consent form must be submitted from this site."
            ),
            403
          );
        }

        const form = new URLSearchParams(
          yield* Effect.promise(() => request.text())
        );

        const field = (name: string) => form.get(name) ?? undefined;

        const result = yield* Effect.tryPromise({
          catch: (cause) => new ConsentRejected({ message: String(cause) }),
          try: () =>
            instance.api.oauth2Consent({
              body: {
                accept: field("decision") === "approve",
                oauth_query: field("oauth_query") ?? "",
                scope: field("scope"),
              },
              headers: request.headers,
            }),
        }).pipe(Effect.option);

        if (Option.isNone(result)) {
          return html(
            renderMessagePage(
              "Authorization failed",
              "The request expired or was altered. Start the connection again from your app."
            ),
            400
          );
        }

        return redirect(result.value.url);
      });

      const route = (request: Request) => {
        const { pathname: path } = new URL(request.url);
        const { method } = request;

        if (path === REGISTER_PATH && method === "POST") {
          return guardedRegistration(request);
        }

        if (path === PLATFORMS_PATH && method === "GET") {
          return listPlatforms;
        }

        if (path === AUTHORIZE_PATH && method === "GET") {
          return authorize(request);
        }

        if (path === AUTH_BASE_PATH || path.startsWith(`${AUTH_BASE_PATH}/`)) {
          return forward(request);
        }

        if (path.startsWith(AUTH_SERVER_METADATA) && method === "GET") {
          return authorizationServerMetadata;
        }

        if (path.startsWith(RESOURCE_METADATA) && method === "GET") {
          return protectedResourceMetadata;
        }

        if (path === CONSENT_PATH && method === "GET") {
          return showConsent(request);
        }

        if (path === CONSENT_PATH && method === "POST") {
          return submitConsent(request);
        }

        return null;
      };

      const handle = (request: Request) => {
        const matched = route(request);

        return matched === null ? Effect.succeedNone : Effect.asSome(matched);
      };

      return AuthRoutes.of({ handle });
    })
  );
}
