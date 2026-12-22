import { execFileSync } from "node:child_process";

function docsOnly(base, head) {
  if (![base, head].every((sha) => /^[0-9a-f]{40}$/.test(sha))) return false;
  // Include deletions and both sides of renames. Paths can contain newlines.
  const diff = execFileSync(
    "git",
    [
      "diff",
      "--ignore-submodules=none",
      "--no-renames",
      "--name-only",
      "-z",
      `${base}...${head}`,
      "--",
    ],
    { encoding: "utf8" },
  );
  if (!diff.endsWith("\0")) return false;
  return diff
    .slice(0, -1)
    .split("\0")
    .every((path) => path.startsWith("docs/") || (!path.includes("/") && path.endsWith(".md")));
}

try {
  console.log(`docs_only=${docsOnly(process.env.PR_BASE_SHA, process.env.PR_HEAD_SHA)}`);
} catch {
  console.log("docs_only=false");
}
