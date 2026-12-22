import { isAttachmentBranchName } from "@devws/contracts/github-repository-values";

export { isAttachmentBranchName };

// Preserve slashes as separators. Escape each component exactly once.
export function attachmentBranchPath(name: string) {
  if (!isAttachmentBranchName(name)) throw new Error("Invalid branch name");
  return name.split("/").map(encodeURIComponent).join("/");
}
