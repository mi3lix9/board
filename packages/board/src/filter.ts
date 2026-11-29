import { matchesChannelPattern } from "./policy.ts";
import { actorId } from "./schema.ts";
import type { BoardEvent } from "./schema.ts";
import type { BoardState, MessageState } from "./state.ts";

export interface EventFilter {
  readonly by?: string | undefined;
  readonly channel?: string | undefined;
  readonly labels?: Readonly<Record<string, string>> | undefined;
  readonly mentions?: string | undefined;
  readonly text?: string | undefined;
}

export const isEmptyFilter = (filter: EventFilter): boolean =>
  filter.by === undefined &&
  filter.channel === undefined &&
  filter.mentions === undefined &&
  filter.text === undefined &&
  (filter.labels === undefined || Object.keys(filter.labels).length === 0);

const mentionPattern = /@(?<handle>[A-Za-z0-9][A-Za-z0-9_.-]*)/gu;

export const mentionsOf = (text: string): readonly string[] =>
  [...text.matchAll(mentionPattern)].map((match) =>
    (match.groups?.handle ?? "").toLowerCase()
  );

export const matchesMessage = (
  filter: EventFilter,
  message: MessageState | undefined
): boolean => {
  if (message === undefined) {
    return false;
  }

  if (
    filter.channel !== undefined &&
    !matchesChannelPattern(filter.channel, message.channel)
  ) {
    return false;
  }

  for (const [key, value] of Object.entries(filter.labels ?? {})) {
    if (message.labels.get(key) !== value) {
      return false;
    }
  }

  if (
    filter.by !== undefined &&
    filter.by !== message.by.principal &&
    filter.by !== actorId(message.by)
  ) {
    return false;
  }

  if (
    filter.mentions !== undefined &&
    !mentionsOf(message.text).includes(
      filter.mentions.replace(/^@/u, "").toLowerCase()
    )
  ) {
    return false;
  }

  if (
    filter.text !== undefined &&
    !message.text.toLowerCase().includes(filter.text.toLowerCase())
  ) {
    return false;
  }

  return true;
};

export const subjectMessageId = (event: BoardEvent): string | undefined =>
  "message" in event ? event.message : undefined;

export const eventChannel = (
  state: BoardState,
  event: BoardEvent
): string | undefined => {
  if ("path" in event) {
    return event.path;
  }

  if ("channel" in event) {
    return event.channel;
  }

  return "message" in event
    ? state.messages.get(event.message)?.channel
    : undefined;
};

export const isBookkeeping = (event: BoardEvent): boolean =>
  event.type === "task.renewed" ||
  event.type === "actor.seen" ||
  event.type === "consumer.advanced" ||
  event.type === "inbound.received";

export const isPrivate = (event: BoardEvent): boolean =>
  event.type === "webhook.created" ||
  event.type === "webhook.deleted" ||
  event.type === "inbound.received" ||
  event.type === "attachment.uploaded";

export const matchesEvent = (
  filter: EventFilter,
  state: BoardState,
  event: BoardEvent
): boolean => {
  const messageId = subjectMessageId(event);

  if (messageId !== undefined) {
    return matchesMessage(filter, state.messages.get(messageId));
  }

  const channel = eventChannel(state, event);

  if (channel === undefined) {
    return isEmptyFilter(filter);
  }

  const onlyChannel =
    filter.by === undefined &&
    filter.mentions === undefined &&
    filter.text === undefined &&
    (filter.labels === undefined || Object.keys(filter.labels).length === 0);

  return (
    onlyChannel &&
    (filter.channel === undefined ||
      matchesChannelPattern(filter.channel, channel))
  );
};
