import { afterEach, beforeEach, vi } from "vitest";

// These unit tests run the browser request code without mounting a layout.
beforeEach(() => {
  vi.stubGlobal("document", { getElementById: () => ({ dataset: { userId: "test-account" } }) });
});
afterEach(() => vi.unstubAllGlobals());
