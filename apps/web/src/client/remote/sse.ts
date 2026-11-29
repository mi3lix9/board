import { Stream } from "effect";

export interface SseFrame {
  readonly data: string;
  readonly event: string;
  readonly id: string | undefined;
}

interface Pending {
  readonly data: readonly string[];
  readonly event: string;
  readonly id: string | undefined;
}

const empty: Pending = { data: [], event: "message", id: undefined };

const valueOf = (line: string, name: string) =>
  line.slice(name.length + 1).replace(/^ /u, "");

const feedLine = (
  pending: Pending,
  line: string
): readonly [Pending, readonly SseFrame[]] => {
  if (line === "") {
    return pending.data.length === 0
      ? [empty, []]
      : [
          empty,
          [
            {
              data: pending.data.join("\n"),
              event: pending.event,
              id: pending.id,
            },
          ],
        ];
  }

  if (line.startsWith("data:")) {
    return [{ ...pending, data: [...pending.data, valueOf(line, "data")] }, []];
  }

  if (line.startsWith("event:")) {
    return [{ ...pending, event: valueOf(line, "event") }, []];
  }

  if (line.startsWith("id:")) {
    return [{ ...pending, id: valueOf(line, "id") }, []];
  }

  return [pending, []];
};

export const sseFrames = <E, R>(
  text: Stream.Stream<string, E, R>
): Stream.Stream<SseFrame, E, R> =>
  text.pipe(
    Stream.splitLines,
    Stream.mapAccum(() => empty, feedLine)
  );
