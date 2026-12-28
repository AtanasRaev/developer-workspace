import { FlatProjectDisplay } from "./project-display.ts";
import { z } from "zod";
import { HerdrId } from "./herdr-values.ts";
import { herdrTargetLabelMaxLength } from "./herdr-target-values.ts";

export function targetSchema(object: typeof z.strictObject | typeof z.object) {
  return z.discriminatedUnion("type", [
    object({ type: z.literal("project"), projectId: z.uuid() }),
    object({ type: z.literal("task"), projectId: z.uuid(), taskId: z.uuid() }),
    object({
      type: z.literal("workSession"),
      projectId: z.uuid(),
      workSessionId: z.uuid(),
    }),
  ]);
}
export const HerdrTarget = targetSchema(z.strictObject);

export const HerdrLinkOrigin = z.enum(["automatic", "manual"]);
export const HerdrTargetLabel = z.string().max(herdrTargetLabelMaxLength);
export const HerdrSessionLink = z.strictObject({
  id: HerdrId,
  origin: HerdrLinkOrigin,
  target: HerdrTarget,
  ...FlatProjectDisplay.shape,
  label: HerdrTargetLabel,
  archived: z.boolean(),
});
