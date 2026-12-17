import { CreateFeedbackInput, ListAdminFeedbackQuery, UpdateFeedbackInput } from "@devws/contracts";
import { describe, expect, it } from "vitest";
import { stripFeedbackPagePath } from "@/modules/feedback/submit";

describe("feedback contracts", () => {
  it("accepts each category and trims messages", () => {
    for (const category of ["BUG", "IDEA", "OTHER"]) {
      expect(CreateFeedbackInput.parse({ category, message: " The form is slow. " })).toEqual({
        category,
        message: "The form is slow.",
      });
    }
  });

  it.each([
    { category: "INVALID", message: "message" },
    { category: "BUG", message: "   " },
    { category: "BUG", message: "a".repeat(2001) },
    { category: "BUG", message: "🧭".repeat(2001) },
    { category: "BUG", message: "a\0b" },
    { category: "BUG", message: "message", status: "CLOSED" },
    { category: "BUG", message: "message", submissionId: "invalid" },
    { category: "BUG", message: "message", pagePath: "https://example.test/app" },
    { category: "BUG", message: "message", pagePath: "//example.test/app" },
    { category: "BUG", message: "message", pagePath: "/\\example.test" },
    { category: "BUG", message: "message", pagePath: "/app\n" },
    { category: "BUG", message: "message", pagePath: "/app\0" },
    { category: "BUG", message: "message", pagePath: "/app/\u0085" },
    { category: "BUG", message: "message", pagePath: "/" + "a".repeat(2048) },
  ])("rejects malformed or oversized submissions (%#)", (value) => {
    expect(CreateFeedbackInput.safeParse(value).success).toBe(false);
  });

  it("counts message code points after it trims outer whitespace", () => {
    const message = "🧭".repeat(2000);
    expect(CreateFeedbackInput.parse({ category: "BUG", message: ` ${message} ` }).message).toBe(
      message,
    );
  });

  it.each([
    ["/app/projects?query=private#fragment", "/app/projects"],
    ["/app/projects#fragment?query=private", "/app/projects"],
    ["/?query=private", "/"],
    ["/app/%3F%23/%C3%A9", "/app/%3F%23/%C3%A9"],
  ])("strips the query and fragment from %s", (path, expected) => {
    const input = CreateFeedbackInput.parse({
      category: "BUG",
      message: "message",
      pagePath: path,
    });
    expect(stripFeedbackPagePath(input.pagePath!)).toBe(expected);
  });

  it("checks the update and filter fields", () => {
    expect(UpdateFeedbackInput.parse({ status: "CLOSED" })).toEqual({ status: "CLOSED" });
    expect(UpdateFeedbackInput.parse({ adminNote: "  Fixed in test. " })).toEqual({
      adminNote: "  Fixed in test. ",
    });
    expect(UpdateFeedbackInput.parse({ adminNote: null })).toEqual({ adminNote: null });
    for (const input of [
      {},
      { status: "INVALID" },
      { adminNote: "a".repeat(1001) },
      { adminNote: "\0" },
      { message: "extra" },
    ]) {
      expect(UpdateFeedbackInput.safeParse(input).success).toBe(false);
    }
    expect(
      ListAdminFeedbackQuery.parse({ status: "CLOSED", category: "IDEA", limit: "100" }),
    ).toEqual({ status: "CLOSED", category: "IDEA", limit: 100 });
    expect(ListAdminFeedbackQuery.safeParse({ status: "BAD" }).success).toBe(false);
    expect(ListAdminFeedbackQuery.safeParse({ category: "BAD" }).success).toBe(false);
  });
});
