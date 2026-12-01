# Validate before the durable write

**Applies when:** recording rows, events, or snapshots.

Decode input before issuing the durable write. Decode returned rows separately, and distinguish invalid input from storage failure.

**Why:** Every later reader inherits invalid durable data.

**Example:** The board contracts in `packages/board/src/contracts.ts` are Effect schemas that decode every operation's input before the engine appends an event.

**Held by:** The contract schemas; review for storage output decoding.
