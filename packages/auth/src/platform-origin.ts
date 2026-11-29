import { AsyncLocalStorage } from "node:async_hooks";

const origin = new AsyncLocalStorage<string>();

export const withPlatformOrigin = <A>(platformId: string, run: () => A) =>
  origin.run(platformId, run);

interface HookContext {
  readonly params?: Readonly<Record<string, string | undefined>> | undefined;
  readonly path?: string | undefined;
}

export const platformOriginOf = (
  context: HookContext | null | undefined
): string | undefined => {
  const scoped = origin.getStore();

  if (scoped !== undefined) {
    return scoped;
  }

  return context?.path === "/callback/:id" ? context.params?.id : undefined;
};
