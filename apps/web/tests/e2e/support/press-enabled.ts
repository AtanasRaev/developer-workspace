import type { Locator } from "@playwright/test";
import { expect } from "./fixtures";

export async function pressEnabled(control: Locator) {
  await expect(control).toBeEnabled();
  await control.press("Enter");
}
