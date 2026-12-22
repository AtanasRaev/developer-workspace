import { expect, it } from "vitest";
import { isAttachmentBranchName } from "@/modules/github-repositories/attachment-branch";

it.each(["Feature/Δ/🚀", "a./b", "ref@2", "x".repeat(1024), "🚀".repeat(512)])(
  "accepts the exact branch name %s",
  (name) => expect(isAttachmentBranchName(name)).toBe(true),
);

it.each([
  null,
  "",
  "/",
  "/a",
  "a/",
  "a//b",
  "-a",
  ".a",
  "a/.b",
  "a/b.lock",
  "a.lock/b",
  "a..b",
  "a.",
  "@",
  "HEAD",
  "a@{b",
  "a\ud800",
  "x".repeat(1025),
  "🚀".repeat(512) + "a",
  ...Array.from(
    " ~^:?*[\\\0\n\x7f\x85\u061c\u200e\u200f\u202a\u202e\u2066\u2069",
    (c) => "a" + c + "b",
  ),
])("rejects an invalid or unsafe branch name %j", (name) => {
  expect(isAttachmentBranchName(name)).toBe(false);
});
