import axe, { type AxeResults, type RunOptions } from "axe-core";
import { errors, type Page } from "@playwright/test";

const options: RunOptions = {
  runOnly: {
    type: "tag",
    values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"],
  },
  rules: { "target-size": { enabled: true } },
};

export async function scanAccessibility(page: Page) {
  // Next.js can show the page content before it sets the title.
  try {
    await page.waitForFunction(
      () => document.readyState === "complete" && document.title.trim() !== "",
      undefined,
      { timeout: 5_000 },
    );
  } catch (error) {
    // Let Axe report a missing title after the timeout.
    if (!(error instanceof errors.TimeoutError)) throw error;
  }

  // Playwright evaluates the installed axe script in the page without changing its CSP.
  await page.evaluate(axe.source);
  const result = await page.evaluate((config) => {
    const { axe } = globalThis as typeof globalThis & {
      axe: { run(options: RunOptions): Promise<AxeResults> };
    };
    return axe.run(config);
  }, options);
  return result.violations;
}
