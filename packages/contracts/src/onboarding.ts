import { z } from "zod";

export const OnboardingPreference = z.strictObject({ hidden: z.boolean() });
