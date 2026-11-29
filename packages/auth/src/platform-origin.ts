import { AsyncLocalStorage } from "node:async_hooks";

import { Option, Schema } from "effect";

const origin = new AsyncLocalStorage<string>();

export const withPlatformOrigin = <A>(platformId: string, run: () => A) =>
  origin.run(platformId, run);

interface HookContext {
  readonly body?: unknown;
  readonly params?: Readonly<Record<string, string | undefined>> | undefined;
  readonly path?: string | undefined;
}

const decodeSocialBody = Schema.decodeUnknownOption(
  Schema.Struct({ provider: Schema.String })
);

const fromRoute = (context: HookContext | null | undefined) => {
  if (context?.path === "/callback/:id") {
    return context.params?.id;
  }

  return context?.path === "/sign-in/social"
    ? Option.getOrUndefined(
        Option.map(decodeSocialBody(context.body), (body) => body.provider)
      )
    : undefined;
};

export const platformOriginOf = (
  context: HookContext | null | undefined
): string | undefined => origin.getStore() ?? fromRoute(context);
