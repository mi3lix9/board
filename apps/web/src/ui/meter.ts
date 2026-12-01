import type { Component } from "@effect/ui";
import type { Meter } from "@effect/ui-kit";
import type { Html } from "@effect/ui/html";

import { cn } from "#lib/cn";

type MeterParts = Component.Headless.Parts<typeof Meter>;

const sizes = { sm: "sm", md: "md", lg: "lg" } as const;

const levels = { low: "low", medium: "medium", high: "high" } as const;

export type MeterSize = keyof typeof sizes;

export type MeterLevel = keyof typeof levels;

interface ClassOption {
  readonly class?: string | undefined;
}

export const MeterRoot = <Msg>(
  h: Html.H<Msg>,
  meter: MeterParts,
  options: ClassOption & {
    readonly size?: MeterSize | undefined;
    readonly level?: MeterLevel | undefined;
  } = {}
) =>
  meter.root(
    h.div
      .class(
        cn(
          "group/meter grid w-full grid-cols-[1fr_auto] items-baseline gap-x-3 gap-y-2",
          options.class
        )
      )
      .attrs({
        "data-size": sizes[options.size ?? "md"],
        "data-level":
          options.level === undefined ? undefined : levels[options.level],
      })
  );

export const MeterLabel = <Msg>(
  h: Html.H<Msg>,
  meter: MeterParts,
  options: ClassOption = {}
) =>
  meter.label(
    h.span.class(cn("text-foreground text-[13px] font-medium", options.class))
  );

export const MeterValue = <Msg>(
  h: Html.H<Msg>,
  meter: MeterParts,
  options: ClassOption = {}
) =>
  meter.value(
    h.span.class(
      cn("text-muted-foreground text-[13px] tabular-nums", options.class)
    )
  );

export const MeterTrack = <Msg>(
  h: Html.H<Msg>,
  meter: MeterParts,
  options: ClassOption = {}
) =>
  meter.track(
    h.div.class(
      cn(
        "bg-secondary col-span-2 h-2 overflow-hidden rounded-full group-data-[size=sm]/meter:h-1 " +
          "group-data-[size=lg]/meter:h-3",
        options.class
      )
    )
  );

export const MeterIndicator = <Msg>(
  h: Html.H<Msg>,
  meter: MeterParts,
  options: ClassOption = {}
) =>
  meter.indicator(
    h.div.class(
      cn(
        "bg-brand h-full rounded-full transition-[width] duration-300 ease-out " +
          "group-data-[level=low]/meter:bg-success group-data-[level=medium]/meter:bg-warning " +
          "group-data-[level=high]/meter:bg-destructive",
        options.class
      )
    )
  );

export const MeterRing = <Msg>(
  h: Html.H<Msg>,
  meter: MeterParts,
  options: ClassOption = {}
) =>
  meter.root(
    h.div
      .class(
        cn(
          "relative grid size-28 place-content-center justify-items-center gap-0.5 rounded-full " +
            "bg-[conic-gradient(var(--brand)_calc(var(--meter-percentage)*1%),var(--secondary)_0)] " +
            "before:bg-background *:relative before:absolute before:inset-2 before:rounded-full",
          options.class
        )
      )
      .style({ "--meter-percentage": String(meter.percentage) })
  );
