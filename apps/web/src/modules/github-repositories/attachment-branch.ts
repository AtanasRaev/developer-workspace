import { isGitHubBranchName } from "@devws/contracts/github-repository-values";

// Keep the exact ref. The shared list validator checks UTF-16 length and unpaired surrogates.
export function isAttachmentBranchName(value: unknown): value is string {
  if (!isGitHubBranchName(value)) return false;
  if (value === "HEAD" || value === "@" || value.startsWith("-") || value.endsWith("."))
    return false;
  if (
    value.includes("..") ||
    value.includes("@{") ||
    /[\p{Cc}\p{Bidi_Control} ~^:?*\[\\]/u.test(value)
  )
    return false;
  return value.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".lock"));
}
