export { ApiTokens } from "./api-tokens.js";

export { TokenNotFound } from "./token-not-found.js";

export type { ApiTokenSummary, CreatedToken } from "./api-tokens.js";

export { AuthConfig, normalizePublicUrl } from "./auth-config.js";

export type { AuthSettings } from "./auth-config.js";

export {
  DEFAULT_DATABASE_URL,
  ensureSqliteDirectory,
  parseDatabaseUrl,
  sqliteTarget,
} from "./database-target.js";

export type { DatabaseTarget } from "./database-target.js";

export { authLive, authLiveWith } from "./auth-live.js";

export { AuthRoutes } from "./auth-routes.js";

export { API_TOKEN_PREFIX, AUTH_BASE_PATH, Auth, BOARD_SCOPE } from "./auth.js";

export type { BetterAuthInstance } from "./auth.js";

export { CurrentPerson } from "./current-person.js";

export {
  CurrentPersonMiddleware,
  CurrentPersonMiddlewareLayer,
} from "./current-person-middleware.js";

export { isAcceptableRedirect, isLoopbackHttpRedirect } from "./loopback.js";

export { PROFILE_HEADER, PrincipalSchema, actorLabel } from "./principal.js";

export type { Principal } from "./principal.js";

export { PrincipalResolver } from "./principal-resolver.js";

export { Unauthenticated } from "./unauthenticated.js";

export { AuthStartupError } from "./auth-startup-error.js";

export { People } from "./people.js";

export {
  SIGNUP_MODES,
  decideSignup,
  normalizeEmail,
  openSignup,
  parseList,
  parseOwners,
  signupConfig,
  signupPolicyOf,
} from "./signup.js";

export type {
  Candidate,
  OwnerList,
  SignupDecision,
  SignupMode,
  SignupPolicy,
} from "./signup.js";
