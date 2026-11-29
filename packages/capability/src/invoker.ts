// @effect-diagnostics anyUnknownInErrorContext:off unsafeEffectTypeAssertion:off missingEffectContext:off -- See to-toolkit.ts: a projection over a heterogeneous list erases error and requirement types at the boundary and recovers them for callers.
import { Effect, Schema } from "effect";

import { failureSchemaOf } from "./contract.js";
import type { AnyCapability } from "./contract.js";
import { invokeFailure } from "./invoke-failure.js";
import type { RequirementsOf } from "./to-toolkit.js";
import type { ToolDiagnosticData } from "./tool-diagnostic.js";
import { toolDiagnostic } from "./tool-diagnostic.js";
import { wireFailureSchema } from "./wire-failure.js";

export type InvokeOutcome =
  | { readonly ok: true; readonly value: unknown }
  | {
      readonly ok: false;
      readonly error: unknown;
      readonly diagnostic?: ToolDiagnosticData;
    };

export type Invoke = (
  name: string,
  input: Schema.Json
) => Effect.Effect<InvokeOutcome>;

export const invokerFor = <const Caps extends readonly AnyCapability[]>(
  capabilities: Caps
): Effect.Effect<Invoke, never, RequirementsOf<Caps>> =>
  Effect.gen(function* buildInvoker() {
    const context = yield* Effect.context<RequirementsOf<Caps>>();

    const byName = new Map(
      capabilities.map(
        (capability) => [capability.contract.name, capability] as const
      )
    );

    const invoke: Invoke = (name, input) => {
      const item = byName.get(name);

      if (item === undefined) {
        return Effect.succeed(
          invokeFailure("UnknownCapability", `No capability named ${name}`)
        );
      }

      // SAFETY: `AnyCapability` erased this capability's requirements to `unknown`; they are a subset of `RequirementsOf<Caps>`, which `context` carries. The input is decoded by its schema first.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- projection boundary erases the handler type; RequirementsOf<Caps> restores it.
      const run = item.handler as (
        // oxlint-disable-next-line anti-slop/no-unknown-parameters -- the invoker decodes the input with the capability schema before this handler runs.
        input: unknown
      ) => Effect.Effect<unknown, unknown, RequirementsOf<Caps>>;

      const encodeOutput = Schema.encodeUnknownEffect(item.contract.output);

      const encodeFailure = Schema.encodeUnknownEffect(
        wireFailureSchema(failureSchemaOf(item.contract))
      );

      return Schema.decodeUnknownEffect(item.contract.input)(input).pipe(
        Effect.matchEffect({
          onFailure: () =>
            Effect.succeed(
              invokeFailure(
                "InvalidInput",
                "Capability input does not match its schema"
              )
            ),
          onSuccess: (decoded) =>
            run(decoded).pipe(
              Effect.provideContext(context),
              Effect.matchEffect({
                onFailure: (error) =>
                  encodeFailure(error).pipe(
                    Effect.map((encoded): InvokeOutcome => ({
                      diagnostic: toolDiagnostic(encoded),
                      error: encoded,
                      ok: false,
                    })),
                    Effect.orElseSucceed(() =>
                      invokeFailure(
                        "UnencodableFailure",
                        "Capability failure does not match its declared schema"
                      )
                    )
                  ),
                onSuccess: (output) =>
                  encodeOutput(output).pipe(
                    Effect.map((value): InvokeOutcome => ({
                      ok: true,
                      value,
                    })),
                    Effect.orElseSucceed(() =>
                      invokeFailure(
                        "UnencodableOutput",
                        "Capability output does not match its declared schema"
                      )
                    )
                  ),
              })
            ),
        })
      );
    };

    return invoke;
  });
