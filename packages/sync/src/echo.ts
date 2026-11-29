import { formatExternalRef } from "./external-ref.ts";
import type { ExternalRef } from "./external-ref.ts";
import type { InboundEvent } from "./inbound-event.ts";

export type Origin = "board" | { readonly key: string };

export interface EchoInput {
  readonly origin: Origin;
  readonly links: readonly ExternalRef[];
  readonly syncedTo: readonly ExternalRef[];
}

const scope = (ref: ExternalRef) =>
  formatExternalRef({
    channel: ref.channel,
    key: ref.key,
    thread: ref.thread,
  });

const originKey = (origin: Origin): string | undefined =>
  origin === "board" ? undefined : origin.key;

export const deliveryTargets = (input: EchoInput): readonly ExternalRef[] => {
  const done = new Set(input.syncedTo.map(scope));
  const from = originKey(input.origin);

  return input.links.filter((link) => {
    const id = scope(link);
    const send = link.key !== from && !done.has(id);

    done.add(id);

    return send;
  });
};

export interface SelfIdentity {
  readonly authorIds: readonly string[];
}

export const isOwnEvent = (event: InboundEvent, self: SelfIdentity): boolean =>
  self.authorIds.includes(event.author.id);
