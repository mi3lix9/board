import { Route } from "@effect/ui";
import { TaskStateNameSchema } from "@mighty-board/board";
import { Predicate, Schema } from "effect";
import { constUndefined } from "effect/Function";

const thread = { thread: Schema.optional(Schema.String) };

export const TaskFilter = Schema.Union([
  TaskStateNameSchema,
  Schema.Literal("open"),
]);

export const AppRoute = Route.union({
  Home: Route.make("/", { search: thread }),
  Needs: Route.make("/needs", { search: thread }),
  Activity: Route.make("/activity", { search: thread }),
  Channels: Route.make("/channels", { search: thread }),
  Channel: Route.make("/c/*", { search: thread }),
  Tasks: Route.make("/tasks", {
    search: {
      ...thread,
      channel: Schema.optional(Schema.String),
      state: Schema.optional(TaskFilter),
    },
  }),
  Tokens: Route.make("/settings/tokens"),
  SignIn: Route.make("/sign-in", {
    search: { next: Schema.optional(Schema.String) },
  }),
  NotFound: Route.make("/*"),
});

export type AppRouteValue = typeof AppRoute.Type;

export type RouteTag = AppRouteValue["_tag"];

export const routeIs = (
  route: AppRouteValue,
  ...tags: readonly RouteTag[]
): boolean => tags.some((tag) => Predicate.isTagged(route, tag));

export const threadOf = (route: AppRouteValue): string | undefined =>
  AppRoute.match(route, {
    Activity: (current) => current.search.thread,
    Channel: (current) => current.search.thread,
    Channels: (current) => current.search.thread,
    Home: (current) => current.search.thread,
    Needs: (current) => current.search.thread,
    NotFound: constUndefined,
    SignIn: constUndefined,
    Tasks: (current) => current.search.thread,
    Tokens: constUndefined,
  });

export const withThread = (route: AppRouteValue, id?: string): AppRouteValue =>
  AppRoute.match(route, {
    Activity: (): AppRouteValue =>
      AppRoute.Activity({ search: { thread: id } }),
    Channel: (current): AppRouteValue =>
      AppRoute.Channel({ params: current.params, search: { thread: id } }),
    Channels: (): AppRouteValue =>
      AppRoute.Channels({ search: { thread: id } }),
    Home: (): AppRouteValue => AppRoute.Home({ search: { thread: id } }),
    Needs: (): AppRouteValue => AppRoute.Needs({ search: { thread: id } }),
    NotFound: (current): AppRouteValue => current,
    SignIn: (current): AppRouteValue => current,
    Tasks: (current): AppRouteValue =>
      AppRoute.Tasks({ search: { ...current.search, thread: id } }),
    Tokens: (current): AppRouteValue => current,
  });

export const channelRoute = (path: string): AppRouteValue =>
  AppRoute.Channel({ params: { "*": path }, search: {} });

export const href = (route: AppRouteValue): string => AppRoute.print(route);
