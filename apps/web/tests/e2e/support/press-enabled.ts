import type { Locator } from "@playwright/test";
import { expect } from "./fixtures";

export async function pressEnabled(control: Locator, key = "Enter") {
  await expect(control).toBeEnabled();
  await control.press(key);
}
