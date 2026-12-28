import { z } from "zod";

// Keep this browser entry point free of object schemas, which probe for eval at construction.
export const SUPPORTED_PROJECT_CURRENCIES = [
  "AUD",
  "BRL",
  "CAD",
  "CHF",
  "CNY",
  "CZK",
  "DKK",
  "EUR",
  "GBP",
  "HKD",
  "INR",
  "JPY",
  "KRW",
  "MXN",
  "NOK",
  "NZD",
  "PLN",
  "RON",
  "SEK",
  "SGD",
  "TRY",
  "USD",
  "ZAR",
] as const;

export const ProjectCurrency = z.enum(SUPPORTED_PROJECT_CURRENCIES);
export type ProjectCurrency = z.infer<typeof ProjectCurrency>;

// ISO 4217 minor units for the supported project currencies.
export function projectCurrencyMinorUnitDigits(currency: ProjectCurrency): 0 | 2 {
  return currency === "JPY" || currency === "KRW" ? 0 : 2;
}

export const PROJECT_NAME_MAX_LENGTH = 200;
export const ProjectName = z
  .string()
  .trim()
  .min(1)
  .max(PROJECT_NAME_MAX_LENGTH)
  .regex(/^[^\p{Cc}\p{Cs}]+$/u);
export const ProjectRateAmount = z.string().regex(/^(?:0|[1-9][0-9]{0,14})(?:\.[0-9]{1,4})?$/);
export const ProjectId = z.uuid();
export const ProjectRevision = z.int().nonnegative().max(2147483647);
