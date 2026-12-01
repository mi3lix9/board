import type { Actor, Surface, TaskStateName, WebhookFilter } from "./schema.ts";

export interface ExternalRef {
  readonly external: string;
  readonly provider: string;
}

export interface MessageState {
  readonly attachments: readonly string[];
  readonly at: number;
  readonly by: Actor;
  readonly channel: string;
  deleted: boolean;
  edited: boolean;
  readonly externals: ExternalRef[];
  readonly id: string;
  readonly labels: Map<string, string>;
  readonly origin: string;
  readonly reactions: Map<string, Map<string, Actor>>;
  readonly re: string | null;
  readonly replyTo: string | null;
  readonly seq: bigint;
  text: string;
}

export interface ThreadState {
  lastSeq: bigint;
  readonly replies: string[];
  readonly root: string;
}

export interface ChannelState {
  readonly createdSeq: bigint;
  lastSeq: bigint;
  messages: number;
  readonly path: string;
  threads: number;
}

export interface TaskClaimState {
  readonly actor: Actor;
  readonly tokenHash: string;
  until: number;
}

export interface TaskState {
  blocked: { readonly kind: string | null; readonly reason: string } | null;
  by: Actor;
  claim: TaskClaimState | null;
  readonly createdSeq: bigint;
  epoch: number;
  for: string | null;
  readonly id: string;
  needs: readonly string[];
  readonly owner: string;
  reason: string | null;
  result: string | null;
  state: TaskStateName;
}

export interface ActorState {
  readonly actor: Actor;
  lastSeen: number;
  readonly surfaces: Set<Surface>;
}

export interface LinkState {
  readonly channel: string;
  readonly external: string;
  readonly provider: string;
}

export interface WebhookState {
  readonly by: Actor;
  readonly createdAt: number;
  readonly createdSeq: bigint;
  readonly filter: WebhookFilter;
  readonly id: string;
  readonly secret: string;
  readonly url: string;
}

export interface AttachmentState {
  readonly by: Actor;
  readonly carriers: string[];
  readonly id: string;
  readonly mediaType: string;
  readonly name: string;
  readonly size: number;
  readonly uploadedAt: number;
}

export interface BoardState {
  readonly attachments: Map<string, AttachmentState>;
  readonly actors: Map<string, ActorState>;
  readonly channels: Map<string, ChannelState>;
  readonly cursors: Map<string, bigint>;
  readonly externals: Map<string, string>;
  head: bigint;
  readonly inbound: Set<string>;
  readonly links: Map<string, LinkState>;
  readonly messages: Map<string, MessageState>;
  readonly tasks: Map<string, TaskState>;
  readonly threads: Map<string, ThreadState>;
  readonly webhooks: Map<string, WebhookState>;
}

export const emptyState = (): BoardState => ({
  attachments: new Map(),
  actors: new Map(),
  channels: new Map(),
  cursors: new Map(),
  externals: new Map(),
  head: 0n,
  inbound: new Set(),
  links: new Map(),
  messages: new Map(),
  tasks: new Map(),
  threads: new Map(),
  webhooks: new Map(),
});

const cloneMessage = (message: MessageState): MessageState => ({
  ...message,
  externals: [...message.externals],
  labels: new Map(message.labels),
  reactions: new Map(
    [...message.reactions].map(([emoji, actors]) => [emoji, new Map(actors)])
  ),
});

export const cloneState = (state: BoardState): BoardState => ({
  attachments: new Map(
    [...state.attachments].map(([key, value]) => [
      key,
      { ...value, carriers: [...value.carriers] },
    ])
  ),
  actors: new Map(
    [...state.actors].map(([key, value]) => [
      key,
      { ...value, surfaces: new Set(value.surfaces) },
    ])
  ),
  channels: new Map(
    [...state.channels].map(([key, value]) => [key, { ...value }])
  ),
  cursors: new Map(state.cursors),
  externals: new Map(state.externals),
  head: state.head,
  inbound: new Set(state.inbound),
  links: new Map(state.links),
  messages: new Map(
    [...state.messages].map(([key, value]) => [key, cloneMessage(value)])
  ),
  tasks: new Map(
    [...state.tasks].map(([key, value]) => [
      key,
      { ...value, claim: value.claim === null ? null : { ...value.claim } },
    ])
  ),
  threads: new Map(
    [...state.threads].map(([key, value]) => [
      key,
      { ...value, replies: [...value.replies] },
    ])
  ),
  webhooks: new Map(state.webhooks),
});

export const inboundKey = (provider: string, dedupeId: string): string =>
  `${provider}\u0000${dedupeId}`;

export const linkKey = (provider: string, external: string): string =>
  `${provider}\u0000${external}`;

export const externalKey = (provider: string, external: string): string =>
  `${provider}\u0000${external}`;
