import { BoardEventSchema } from "@mighty-board/board";
import type { BoardEvent, DraftEvent } from "@mighty-board/board";
import { Schema } from "effect";

const StoredEvent = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Json)
);

const encodeEvent = Schema.encodeSync(BoardEventSchema);

const decodeEvent = Schema.decodeUnknownSync(BoardEventSchema);

const encodeStored = Schema.encodeSync(StoredEvent);

const decodeStored = Schema.decodeSync(StoredEvent);

export const encodeDraft = (draft: DraftEvent): string => {
  // SAFETY: a DraftEvent is a BoardEvent without seq; the placeholder seq is stripped below
  const withSeq = { ...draft, seq: 0n } as BoardEvent;
  const { seq: _seq, ...stored } = encodeEvent(withSeq);

  return encodeStored(stored);
};

export const decodePayload = (seq: bigint, payload: string): BoardEvent =>
  decodeEvent({ ...decodeStored(payload), seq });
