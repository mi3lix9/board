import { BoardEventSchema } from "@mighty-board/board";
import type { BoardEvent, DraftEvent } from "@mighty-board/board";
import { Schema } from "effect";

export type StoredEvent = Readonly<Record<string, Schema.Json>>;

const encodeEvent = Schema.encodeSync(BoardEventSchema);

const decodeEvent = Schema.decodeUnknownSync(BoardEventSchema);

export const encodeDraft = (draft: DraftEvent): StoredEvent => {
  // SAFETY: a DraftEvent is a BoardEvent without seq; the placeholder seq is stripped below
  const withSeq = { ...draft, seq: 0n } as BoardEvent;
  const { seq: _seq, ...stored } = encodeEvent(withSeq);

  return stored;
};

export const decodeStored = (seq: number, stored: StoredEvent): BoardEvent =>
  decodeEvent({ ...stored, seq: BigInt(seq) });
