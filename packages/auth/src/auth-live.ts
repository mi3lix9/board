import { Layer } from "effect";

import { ApiTokens } from "./api-tokens.js";
import { AuthConfig } from "./auth-config.js";
import { AuthRoutes } from "./auth-routes.js";
import type { AuthStartupError } from "./auth-startup-error.js";
import { Auth } from "./auth.js";
import { People } from "./people.js";
import { PrincipalResolver } from "./principal-resolver.js";

const services = Layer.mergeAll(
  PrincipalResolver.layer,
  ApiTokens.layer,
  AuthRoutes.layer,
  People.layer
).pipe(Layer.provideMerge(Auth.layer));

export const authLive = services.pipe(Layer.provide(AuthConfig.layer));

export const authLiveWith = (
  config: Layer.Layer<AuthConfig, AuthStartupError>
) => services.pipe(Layer.provide(config));
